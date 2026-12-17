import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { VirtualFS, type FileEntry, type TreeNode } from '@/project/virtual-fs';
import { extractOperations, applyEdits, type ExtractedFile } from '@/project/code-extractor';
import { packCheckpoints, unpackCheckpoints } from '@/project/checkpoint-pack';
import { invalidLucideImports, suggestLucideIcons } from '@/preview/lucide-icons';

/** A restorable snapshot of the file system, taken after an AI change */
export interface Checkpoint {
  id: string;
  /** Chat message that produced this version (null for the pre-AI baseline) */
  msgId: string | null;
  label: string;
  timestamp: number;
  files: FileEntry[];
}

/** Keep the last N snapshots. Unchanged files are shared between them, in
 *  memory and on disk (checkpoint-pack), so the cost is what changed, and
 *  forty covers a long working session with room to spare. */
export const MAX_CHECKPOINTS = 40;

/** Provenance of this project — flows into the .reltech.yml manifest on export */
import type { ProfileData } from '@/project/builder-profile';
import type { SharedCloudConnection } from '@/cloud/shared-connection';
import type { ProjectPlace } from '@/project/place';
import type { ProjectConnect } from '@/project/connect';

export interface ProjectLineage {
  /** Where the starting point came from — 'repo-import' means the builder's
   *  own existing repo, connected for two-way sync rather than forked */
  source: 'rtp-studio-plan' | 'remix' | 'prompt' | 'repo-import' | 'dream' | 'builder-profile' | null;
  /** Title of the imported build plan, if any */
  planTitle?: string;
  /** URL of the build plan or remixed project, if known */
  sourceUrl?: string;
  /** ISO timestamp of import */
  importedAt?: string;
  /** Studio frame the project was built within, if any */
  studioSlug?: string;
  studioLabel?: string;
  /** When grown from a shared build prompt */
  promptSlug?: string;
  promptTitle?: string;
  /** When remixed from a studio library item — powers the studio remix loop */
  studioItemId?: string;
  /** Domain frames whose principles ride with this project (see knowledge/frames.ts) */
  frames?: string[];
  /** Builder pages: what RB knew at the start, carried here until the build
   *  begins and it becomes /data/profile.json (see project/builder-profile) */
  profileSeed?: ProfileData;
  /** Where this software lives and the area it serves — set by the builder
   *  in the Place dialog, never inferred. Rides here because lineage already
   *  persists locally, to the cloud, and into .reltech.yml (see project/place) */
  place?: ProjectPlace;
  /** How other builders may reach this one, when they chose to be reachable.
   *  Becomes the connect: block in .reltech.yml; a remix never inherits it
   *  (see project/connect) */
  connect?: ProjectConnect;
  /** The builder passed on "Where will this serve?" at the start of this
   *  project. The invitation stays away; the project menu still offers it. */
  placeSkipped?: boolean;
  /** The Community Cloud backend this project uses, shared with everyone
   *  who works on it (env vars themselves stay on each device). `null`
   *  means someone detached it; absent means it was never recorded. See
   *  cloud/shared-connection */
  cloud?: SharedCloudConnection | null;
  /** The Builder project this one was remixed from by someone invited to it
   *  (see project/remix-project). Written by the server alongside the copy. */
  remixOf?: { projectId: string; name: string; at: string };
}

interface ProjectState {
  /** The virtual file system instance */
  fs: VirtualFS;
  /** Currently selected file path */
  selectedFile: string | null;
  /** Trigger for re-renders when FS changes (incremented on mutation) */
  version: number;
  /** Provenance — set when a Studio build plan is imported or a commons project remixed */
  lineage: ProjectLineage | null;
  /** Restorable versions, newest last */
  checkpoints: Checkpoint[];
  /** Which checkpoint the working files currently correspond to */
  activeCheckpointId: string | null;

  // Actions
  selectFile: (path: string | null) => void;
  writeFile: (path: string, content: string, language?: string) => void;
  deleteFile: (path: string) => void;
  setLineage: (lineage: ProjectLineage | null) => void;
  /** Replace the whole file system (cloud project load / remote sync) */
  hydrateFiles: (entries: FileEntry[], lineage: ProjectLineage | null) => void;
  clearProject: () => void;

  /** Snapshot the current files as a restorable checkpoint (e.g. before a GitHub pull) */
  takeCheckpoint: (label: string) => void;
  /** Extract files from a completed AI message and write them to the FS */
  applyMessageFiles: (markdown: string, msgId?: string, askLabel?: string) => ExtractedFile[];
  /** Walk back the most recent change. The single most-requested reassurance:
   *  a builder said being able to return to an earlier version "would make me
   *  feel more comfortable experimenting" — which is the real prize, since the
   *  ceiling on what people build is set by how safe they feel trying things.
   *  Returns the label of what was undone, or null when there's nothing. */
  undoLastChange: () => string | null;
  /** Human-readable warnings from the last applyMessageFiles (e.g. edits that didn't match) */
  lastApplyWarnings: string[];
  /** What the last applyMessageFiles actually did: how many writes and edit
   *  blocks the reply carried, and how many files ended up different. A reply
   *  can carry code and change nothing (see src/project/no-change.ts). */
  lastApply: { attempted: number; changed: number };
  /** Restore the file system to a checkpoint */
  restoreCheckpoint: (checkpointId: string) => void;

  // Derived (computed on each call, driven by `version`)
  getTree: () => TreeNode;
  getFile: (path: string) => FileEntry | undefined;
  getAllFiles: () => FileEntry[];
  /** Least-recently-touched first — the prompt snapshot caches on byte prefix */
  getFilesForPrompt: () => FileEntry[];
  getFileCount: () => number;
  /** Files that make up an app: everything but the /data/ records a person
   *  brought (see project/data-files). A CSV attached before the first build
   *  is not an app yet — layout, first-build and plan-prompt decisions read
   *  this, so attaching data never flips an empty project into "editing". */
  getAppFileCount: () => number;
}

export const useProjectStore = create<ProjectState>()(persist((set, get) => ({
  fs: new VirtualFS(),
  selectedFile: null,
  version: 0,
  lineage: null,
  checkpoints: [],
  activeCheckpointId: null,
  lastApplyWarnings: [],
  lastApply: { attempted: 0, changed: 0 },

  selectFile: (path) => set({ selectedFile: path }),

  setLineage: (lineage) => set({ lineage }),

  hydrateFiles: (entries, lineage) => {
    const fs = VirtualFS.fromJSON(entries);
    const paths = fs.getPaths();
    const selected = get().selectedFile;
    set(s => ({
      fs,
      version: s.version + 1,
      lineage,
      selectedFile: selected && paths.includes(selected) ? selected : (paths[0] ?? null),
    }));
  },

  writeFile: (path, content, language) => {
    get().fs.writeFile(path, content, language);
    set(s => ({ version: s.version + 1 }));
  },

  deleteFile: (path) => {
    const { fs, selectedFile } = get();
    fs.deleteFile(path);
    set(s => ({
      version: s.version + 1,
      selectedFile: selectedFile === path ? null : selectedFile,
    }));
  },

  clearProject: () => {
    get().fs.clear();
    set({ version: 0, selectedFile: null, fs: new VirtualFS(), lineage: null, checkpoints: [], activeCheckpointId: null });
    // A model choice is pinned per project — a fresh project gets fresh defaults
    import('@/store/provider-store').then(m => m.useProviderStore.getState().clearModelPin());
    // The build log tells one project's story — a fresh project starts blank
    import('@/report/build-log').then(m => m.useBuildLogStore.getState().reset());
    // So does the notepad — its notes and story belong to the project they were written in
    import('@/store/notepad-store').then(m => m.useNotepadStore.getState().clearNotepad());
    // And the reference documents — read for this project, never carried into the next
    import('@/store/references-store').then(m => m.useReferencesStore.getState().clearReferences());
  },

  takeCheckpoint: (label) => {
    const { fs, checkpoints } = get();
    if (fs.getPaths().length === 0) return;
    const checkpoint: Checkpoint = {
      id: `ckpt-${Date.now()}-manual`,
      msgId: null,
      label,
      timestamp: Date.now(),
      files: fs.toJSON(),
    };
    set({ checkpoints: [...checkpoints, checkpoint].slice(-MAX_CHECKPOINTS) });
  },

  applyMessageFiles: (markdown, msgId, askLabel) => {
    const { fs, checkpoints } = get();
    const main = fs.getFile('/src/main.tsx') ?? fs.getFile('/src/main.jsx');
    const { writes, edits, truncatedPath } = extractOperations(markdown, main ? { '/src/main.tsx': main.content } : undefined);
    const warnings: string[] = [];
    if (truncatedPath) {
      warnings.push(
        `${truncatedPath} was cut off mid-stream and wasn't applied — an incomplete file would break the preview.`,
      );
    }

    // Resolve targeted edits against current file contents
    const editResults: ExtractedFile[] = [];
    for (const edit of edits) {
      const existing = fs.getFile(edit.path);
      if (!existing) {
        warnings.push(`Edit to ${edit.path} skipped — that file doesn't exist.`);
        continue;
      }
      const { content, failed } = applyEdits(existing.content, edit.edits);
      if (failed === edit.edits.length) {
        warnings.push(`Edits to ${edit.path} didn't match the current file — ask the AI to re-output the whole file.`);
        continue;
      }
      if (failed > 0) {
        warnings.push(`${failed} of ${edit.edits.length} edits to ${edit.path} didn't match and were skipped.`);
      }
      editResults.push({ path: edit.path, content, language: existing.language });
    }

    const files: ExtractedFile[] = [...writes, ...editResults];

    // Hallucinated lucide icons die at module link time with a blob-URL
    // stack; the import list is checkable right now, with a "did you mean"
    for (const file of files) {
      if (!/lucide-react/.test(file.content)) continue;
      for (const name of invalidLucideImports(file.content)) {
        const close = suggestLucideIcons(name);
        warnings.push(
          `${file.path} imports \`${name}\`, which doesn't exist in lucide-react${
            close.length ? ` — closest real icons: ${close.join(', ')}` : ''
          }.`,
        );
      }
    }

    // A reply can write files and still change nothing: every one of them
    // byte-for-byte what was already there. That is not a version, and
    // recording one would fill History with entries that look identical.
    const attempted = writes.length + edits.length;
    const changed = files.filter(f => fs.getFile(f.path)?.content !== f.content).length;
    if (changed === 0) {
      set({ lastApplyWarnings: warnings, lastApply: { attempted, changed: 0 } });
      return files;
    }

    const nextCheckpoints = [...checkpoints];

    // First AI change to a workspace that already has files (imported, pulled
    // from GitHub, opened from the cloud): keep a pre-AI baseline to return to.
    if (nextCheckpoints.length === 0 && fs.getPaths().length > 0) {
      nextCheckpoints.push({
        id: `ckpt-${Date.now()}-base`,
        msgId: null,
        label: 'Before AI changes',
        timestamp: Date.now(),
        files: fs.toJSON(),
      });
    }

    for (const file of files) {
      fs.writeFile(file.path, file.content, file.language);
    }

    const newCheckpointId = `ckpt-${Date.now()}`;
    nextCheckpoints.push({
      id: newCheckpointId,
      msgId: msgId ?? null,
      // Named after what the PERSON asked for, not a version number. They
      // remember "the coastal colours", never "Version 4" — and a restore
      // list you can't read is a restore list nobody uses.
      label: askLabel?.trim()
        ? `“${askLabel.trim().replace(/\s+/g, ' ').slice(0, 48)}${askLabel.trim().length > 48 ? '…' : ''}”`
        : `Version ${nextCheckpoints.filter(c => c.msgId !== null).length + 1}`,
      timestamp: Date.now(),
      files: fs.toJSON(),
    });

    set(s => ({
      version: s.version + 1,
      checkpoints: nextCheckpoints.slice(-MAX_CHECKPOINTS),
      activeCheckpointId: newCheckpointId,
      lastApplyWarnings: warnings,
      lastApply: { attempted, changed },
    }));
    // Auto-select the first file if nothing is selected
    if (!get().selectedFile) {
      set({ selectedFile: files[0].path });
    }
    return files;
  },

  undoLastChange: () => {
    const { checkpoints, activeCheckpointId } = get();
    // Same stale-id guard as ProjectStageStrip: an activeCheckpointId that no
    // longer matches a kept checkpoint must not silently disable undo.
    const foundIdx = activeCheckpointId
      ? checkpoints.findIndex(c => c.id === activeCheckpointId)
      : -1;
    const currentIdx = foundIdx >= 0 ? foundIdx : checkpoints.length - 1;
    if (currentIdx <= 0) return null;
    const target = checkpoints[currentIdx - 1];
    const undone = checkpoints[currentIdx];
    get().restoreCheckpoint(target.id);
    return undone.label;
  },

  restoreCheckpoint: (checkpointId) => {
    const { checkpoints, lineage, selectedFile } = get();
    const checkpoint = checkpoints.find(c => c.id === checkpointId);
    if (!checkpoint) return;
    const fs = VirtualFS.fromJSON(checkpoint.files);
    const paths = fs.getPaths();
    set(s => ({
      fs,
      version: s.version + 1,
      lineage,
      activeCheckpointId: checkpoint.id,
      selectedFile: selectedFile && paths.includes(selectedFile) ? selectedFile : (paths[0] ?? null),
    }));
  },

  getTree: () => get().fs.getTree(),
  getFile: (path) => get().fs.getFile(path),
  getAllFiles: () => get().fs.getAllFiles(),

  getFilesForPrompt: () => get().fs.getFilesForPrompt(),
  getFileCount: () => get().fs.getPaths().length,
  getAppFileCount: () => get().fs.getPaths().filter(p => !p.startsWith('/data/')).length,
}), {
  name: 'relational-builder-project',
  storage: {
    getItem: (name) => {
      const raw = localStorage.getItem(name);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      // Rehydrate VirtualFS from serialized file entries
      if (parsed?.state?.fs) {
        parsed.state.fs = VirtualFS.fromJSON(parsed.state.fs);
      }
      // Versions are stored packed; a store written before packing still
      // carries its plain `checkpoints` array and is read as it is
      if (parsed?.state?.checkpointPack) {
        parsed.state.checkpoints = unpackCheckpoints(parsed.state.checkpointPack);
        delete parsed.state.checkpointPack;
      }
      return parsed;
    },
    setItem: (name, value) => {
      // Serialize VirtualFS to plain array before storing
      const { checkpoints: all = [], ...rest } = value.state;
      const write = (checkpoints: ProjectState['checkpoints']) =>
        localStorage.setItem(
          name,
          JSON.stringify({
            ...value,
            state: { ...rest, fs: value.state.fs.toJSON(), checkpointPack: packCheckpoints(checkpoints) },
          }),
        );
      // Quota. Shed the oldest versions, half at a time, rather than let the
      // write throw out of writeFile mid-generation. The live store keeps
      // the full set for this session either way.
      for (let keep = all.length; ; keep = Math.floor(keep / 2)) {
        try {
          write(keep > 0 ? all.slice(-keep) : []);
          return;
        } catch (err) {
          if (keep === 0) {
            console.warn('Persisting project failed (storage quota?) — work stays in memory', err);
            return;
          }
        }
      }
    },
    removeItem: (name) => localStorage.removeItem(name),
  },
  partialize: (state) => ({
    fs: state.fs,
    selectedFile: state.selectedFile,
    version: state.version,
    lineage: state.lineage,
    checkpoints: state.checkpoints,
    activeCheckpointId: state.activeCheckpointId,
  } as unknown as ProjectState),
}));
