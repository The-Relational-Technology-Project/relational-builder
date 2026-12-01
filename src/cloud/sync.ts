import { useProjectStore } from '@/store/project-store';
import { useChatStore } from '@/store/chat-store';
import { useAuthStore } from '@/store/auth-store';
import {
  useCloudStore, readCloudAttachment, trackBuilding, flushPendingRemote,
  notepadColumnKnownMissing, markNotepadColumnMissing,
  referenceDocsColumnKnownMissing, markReferenceDocsColumnMissing, isMissingReferenceDocsColumnError,
} from '@/store/cloud-store';
import { useNotepadStore } from '@/store/notepad-store';
import { useReferencesStore } from '@/store/references-store';
import { useLocalProjects } from '@/project/local-projects';
import { builderClient } from '@/cloud/builder-client';
import { initSharedCloudConnection } from '@/cloud/shared-connection';
import { initCloudSchemaWatch } from '@/cloud/schema-sync';

/**
 * Auto-save: when a cloud project is open, debounce workspace changes
 * (files, chat, mode, lineage) into a cloud save. Remote updates set
 * `applyingRemote` so they don't echo back as saves.
 *
 * Also owns resuming the attached cloud project after a reload. The
 * attachment survives in localStorage and holds even while signed out —
 * sync is merely paused, and the SAME project resumes on the next sign-in.
 * Nothing here ever hands a cloud project's workspace to the device shelf:
 * shelving and later re-uploading is exactly how duplicate cloud rows used
 * to be minted.
 */

const DEBOUNCE_MS = 1500;
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let migrated = false;

function scheduleSave() {
  const cloud = useCloudStore.getState();
  if (!cloud.currentProjectId || cloud.applyingRemote) return;
  // Don't snapshot mid-stream — save when the message finalizes
  if (useChatStore.getState().isGenerating) return;

  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    useCloudStore.getState().saveNow();
  }, DEBOUNCE_MS);
}

/** Resume the attached project once a user is present. While signed out the
 *  attachment simply waits — edits keep living in the persisted workspace,
 *  and the resume reconciles them (local-newer pushes up, remote-newer pulls
 *  down) instead of forking the project under a new id. */
function onAuthChanged() {
  const auth = useAuthStore.getState();
  if (!auth.user) return;
  if (readCloudAttachment() && !useCloudStore.getState().currentProjectId) {
    void useCloudStore.getState().resumeProject();
  }
  void migrateShelfToCloud();
}

/**
 * One-time move of device-shelf projects onto the account: signed-in
 * builders shouldn't have a second, device-bound library. Each shelf slot
 * becomes a real cloud project — except slots whose name already matches a
 * cloud project: those are almost certainly stale forks of it (the old
 * detach/sign-out flows minted them), and uploading them would create yet
 * another duplicate. They stay untouched in localStorage as a quiet backup.
 */
export async function migrateShelfToCloud(): Promise<void> {
  if (migrated || !builderClient) return;
  const user = useAuthStore.getState().user;
  if (!user) return;
  migrated = true;

  const { shelf, currentId } = useLocalProjects.getState();
  // The open workspace's slot belongs to the live promotion path, not here
  const slots = shelf.filter(m => m.id !== currentId);
  if (slots.length === 0) return;

  await useCloudStore.getState().refreshProjects();
  const cloudNames = new Set(
    useCloudStore.getState().projects.map(p => p.name.trim().toLowerCase()),
  );

  for (const meta of slots) {
    if (cloudNames.has(meta.name.trim().toLowerCase())) continue;
    let snapshot: {
      name: string; files: unknown; chat: unknown; mode: unknown; lineage: unknown;
      notepad?: unknown; referenceDocs?: unknown;
    } | null = null;
    try {
      const raw = localStorage.getItem(`rb-local-project:${meta.id}`);
      snapshot = raw ? JSON.parse(raw) : null;
    } catch {
      continue;
    }
    if (!snapshot) continue;

    const insertRow = () =>
      builderClient!.from('projects').insert({
        owner_id: user.id,
        name: meta!.name,
        files: snapshot!.files ?? [],
        chat: snapshot!.chat ?? [],
        mode: snapshot!.mode ?? 'build',
        lineage: snapshot!.lineage ?? null,
        ...(notepadColumnKnownMissing() ? {} : { notepad: snapshot!.notepad ?? null }),
        ...(referenceDocsColumnKnownMissing() ? {} : { reference_docs: snapshot!.referenceDocs ?? null }),
        updated_by: user.id,
      });
    let { error } = await insertRow();
    if (error && /notepad/i.test(error.message) && /column|schema/i.test(error.message)) {
      markNotepadColumnMissing();
      ({ error } = await insertRow());
    }
    if (error && isMissingReferenceDocsColumnError(error.message)) {
      markReferenceDocsColumnMissing();
      ({ error } = await insertRow());
    }
    if (error) {
      // Offline or rejected — leave the slot for a later session
      migrated = false;
      continue;
    }
    const { deleteLocalProject } = await import('@/project/local-projects');
    deleteLocalProject(meta.id);
  }
  await useCloudStore.getState().refreshProjects();
}

export function initCloudSync() {
  if (started) return;
  started = true;

  useAuthStore.subscribe(onAuthChanged);
  onAuthChanged();
  initSharedCloudConnection();
  initCloudSchemaWatch();

  useProjectStore.subscribe((state, prev) => {
    if (state.version !== prev.version || state.lineage !== prev.lineage) {
      scheduleSave();
    }
  });

  useChatStore.subscribe((state, prev) => {
    // The reply's final edits (finalize, refs) land while isGenerating is
    // still true, and the flip to false changes no message — so the end of
    // a generation must schedule its own save, or a chat-only reply (a
    // plan, an answer) never reaches the cloud. A collaborator opening the
    // project then saw the prompt with no reply, and their first save
    // wrote that stale chat back over the owner's.
    if (!prev.isGenerating && state.isGenerating) {
      // Tell the room: one build at a time, and this is the one
      const asked = [...state.messages].reverse().find(m => m.role === 'user' && !m.isAuto);
      trackBuilding(true, asked?.content ?? '');
      return;
    }
    if (prev.isGenerating && !state.isGenerating) {
      // A teammate's save that arrived mid-build is folded in first, so the
      // closing save carries both sides. The merge raises the echo guard for
      // a beat; the save is scheduled once it drops.
      flushPendingRemote();
      trackBuilding(false);
      setTimeout(scheduleSave, 150);
      return;
    }
    if (state.messages !== prev.messages || state.mode !== prev.mode) {
      // Skip token-by-token streaming updates; save once generation finishes
      if (state.isGenerating) return;
      scheduleSave();
    }
  });

  useNotepadStore.subscribe((state, prev) => {
    if (state.notes !== prev.notes || state.story !== prev.story) {
      scheduleSave();
    }
  });

  useReferencesStore.subscribe((state, prev) => {
    if (state.docs !== prev.docs) scheduleSave();
  });
}
