import { cloudConnectedBy } from '@/cloud/shared-connection';
import { useEnvStore } from '@/store/env-store';
import { useProjectStore } from '@/store/project-store';
import { useChatStore } from '@/store/chat-store';
import { useCloudStore } from '@/store/cloud-store';
import { builderClient } from '@/cloud/builder-client';
import {
  getCloudSchema,
  setCloudSchema,
  setCloudAccess,
  type CloudAccess,
  type CloudCollectionSpec,
} from '@/cloud/community-cloud';

/**
 * Keeps Community Cloud collection schemas in step with the project's
 * cloud-schema.json. The file is the intent (the AI edits it like any other
 * file); the server is the source of truth. Runs after each build that
 * touched the file: no-op when nothing changed, silent sync for additive
 * changes, and an explicit confirmation before destructive ones (a removed
 * collection or field, or a changed type, means the platform stops
 * validating what it used to).
 */

export const CLOUD_SCHEMA_PATH = '/cloud-schema.json';

interface Reconciled {
  /** User-facing note to append to the build message; null = say nothing */
  note: string | null;
}

function schemaFile() {
  return useProjectStore.getState().getAllFiles()
    .find(f => f.path === CLOUD_SCHEMA_PATH || f.path.endsWith('/cloud-schema.json'));
}

/** The file content last compared with the cloud, so the watch below
 *  doesn't repeat what a build just did (or re-ask what was just declined) */
let lastCompared: string | null = null;
let comparing = false;

export async function reconcileCloudSchema(opts: { quiet?: boolean } = {}): Promise<Reconciled> {
  if (comparing) return { note: null };
  comparing = true;
  try {
    return await reconcile(opts);
  } finally {
    comparing = false;
  }
}

async function reconcile(opts: { quiet?: boolean }): Promise<Reconciled> {
  const file = schemaFile();
  if (!file) return { note: null };

  const appId = useEnvStore.getState().vars.find(v => v.key === 'APP_ID')?.value;
  if (!appId || !builderClient) return { note: null };
  const { data } = await builderClient.auth.getSession();
  if (!data.session) return { note: null };
  // Only now is this a real comparison (signed in, backend connected)
  lastCompared = file.content;

  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    return { note: '⚠️ cloud-schema.json has a syntax error — collection schemas were not updated.' };
  }
  const collections = extractCollections(parsed);
  if (!collections) {
    return { note: '⚠️ cloud-schema.json should look like {"collections": {name: {fields: …}}} — schemas were not updated.' };
  }

  const wantAccess = extractAccess(parsed);
  let current: Record<string, CloudCollectionSpec>;
  let currentAccess: CloudAccess;
  try {
    const res = await getCloudSchema(appId);
    current = Object.fromEntries(res.collections.map(c => [c.name, c.spec]));
    currentAccess = res.access ?? { require_approval: false, keeper_emails: [] };
  } catch (err) {
    if (opts.quiet) return { note: null };
    // A collaborator's backend: only its owner can change the data rules
    const owner = cloudConnectedBy();
    if (owner) {
      return { note: `ℹ️ This project uses ${owner.name}'s Community Cloud, so its data rules update the next time ${owner.name} builds here.` };
    }
    return { note: `⚠️ Could not read the current cloud schema: ${err instanceof Error ? err.message : 'unknown error'}` };
  }

  // Who gets in: only touched when the file says something about it, and
  // never without the builder reading the change first
  let accessNote: string | null = null;
  if (wantAccess && !sameAccess(wantAccess, currentAccess)) {
    const ok = window.confirm(
      `This build changes who can get in to your app:\n\n${describeAccess(wantAccess)}\n\n` +
      `Right now: ${describeAccess(currentAccess)}\n\nApply?`,
    );
    if (!ok) {
      accessNote = 'ℹ️ Who gets in was not changed. Ask me to revise the "access" part of cloud-schema.json if you want something different.';
    } else {
      try {
        await setCloudAccess(appId, wantAccess);
        accessNote = wantAccess.require_approval
          ? `🔑 People now wait to be let in. Keeper${wantAccess.keeper_emails.length === 1 ? '' : 's'}: ${wantAccess.keeper_emails.join(', ')}.`
          : '🔑 Anyone who signs in is in.';
      } catch (err) {
        accessNote = `⚠️ Could not update who gets in: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    }
  }

  if (JSON.stringify(normalize(current)) === JSON.stringify(normalize(collections))) {
    return { note: accessNote };
  }

  const losses = destructiveChanges(current, collections);
  if (losses.length > 0) {
    const ok = window.confirm(
      `This build changes your app's data rules:\n\n- ${losses.join('\n- ')}\n\n` +
      'Existing documents stay put, but the platform will stop checking these. Apply the new schema?',
    );
    if (!ok) {
      return { note: join(accessNote, 'ℹ️ Schema change not applied — the cloud keeps its current data rules. Ask me to revise cloud-schema.json if you want something different.') };
    }
  }

  try {
    const { count } = await setCloudSchema(appId, collections);
    return { note: join(accessNote, `☁️ Cloud data rules synced (${count} collection${count === 1 ? '' : 's'}).`) };
  } catch (err) {
    return { note: join(accessNote, `⚠️ Could not sync cloud-schema.json: ${err instanceof Error ? err.message : 'unknown error'}`) };
  }
}

function join(a: string | null, b: string): string {
  return a ? `${a}\n${b}` : b;
}

/** The file's "access" block: {"approval": true, "keepers": ["a@b.org"]} */
export function extractAccess(parsed: unknown): CloudAccess | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const access = (parsed as Record<string, unknown>).access;
  if (!access || typeof access !== 'object' || Array.isArray(access)) return null;
  const a = access as Record<string, unknown>;
  const keepers = (Array.isArray(a.keepers) ? a.keepers : [])
    .map(e => String(e).trim().toLowerCase())
    .filter(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  return { require_approval: a.approval === true, keeper_emails: [...new Set(keepers)].sort() };
}

function sameAccess(a: CloudAccess, b: CloudAccess): boolean {
  return a.require_approval === b.require_approval
    && [...a.keeper_emails].sort().join(',') === [...b.keeper_emails].map(e => e.toLowerCase()).sort().join(',');
}

function describeAccess(a: CloudAccess): string {
  const keepers = a.keeper_emails.length ? a.keeper_emails.join(', ') : 'no one';
  return a.require_approval
    ? `People who sign in wait until a keeper lets them in. Keepers: ${keepers}.`
    : `Anyone who signs in is in.${a.keeper_emails.length ? ` Keepers (can take posts down): ${keepers}.` : ''}`;
}

/** Accept {"collections": {...}} (documented) or a bare collections map */
function extractCollections(parsed: unknown): Record<string, CloudCollectionSpec> | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const candidate = (obj.collections && typeof obj.collections === 'object' && !Array.isArray(obj.collections))
    ? obj.collections as Record<string, unknown>
    : obj;
  const entries = Object.entries(candidate).filter(([name]) => name !== 'access');
  if (entries.length === 0) return {};
  for (const [, spec] of entries) {
    const fields = (spec as CloudCollectionSpec)?.fields;
    if (!fields || typeof fields !== 'object') return null;
  }
  return Object.fromEntries(entries) as Record<string, CloudCollectionSpec>;
}

/** Plain-language list of what the new schema stops enforcing */
function destructiveChanges(
  current: Record<string, CloudCollectionSpec>,
  next: Record<string, CloudCollectionSpec>,
): string[] {
  const losses: string[] = [];
  for (const [name, spec] of Object.entries(current)) {
    const replacement = next[name];
    if (!replacement) {
      losses.push(`"${name}" loses its schema (its documents keep working, unvalidated)`);
      continue;
    }
    for (const [fname, f] of Object.entries(spec.fields ?? {})) {
      const nf = replacement.fields?.[fname];
      if (!nf) losses.push(`"${name}.${fname}" is no longer declared`);
      else if (nf.type !== f.type) losses.push(`"${name}.${fname}" changes type: ${f.type} → ${nf.type}`);
    }
  }
  return losses;
}

/** Stable key order so semantically-equal specs compare equal */
function normalize(schema: Record<string, CloudCollectionSpec>): unknown {
  return Object.fromEntries(
    Object.keys(schema).sort().map(name => [
      name,
      {
        fields: Object.fromEntries(
          Object.keys(schema[name].fields ?? {}).sort().map(f => {
            const spec = schema[name].fields[f];
            // Drop undefined/false optionals so {"required":false} ≡ omitted
            const out: Record<string, unknown> = { type: spec.type };
            if (spec.required) out.required = true;
            if (spec.unique) out.unique = true;
            if (spec.maxLength) out.maxLength = spec.maxLength;
            return [f, out];
          }),
        ),
      },
    ]),
  );
}

let watching = false;

/**
 * The file doesn't only change in a build: a commit pulled from the repo or
 * a teammate's save can change it too, and whoever owns the backend may not
 * be the one whose device received it. So the owner's Builder also compares
 * whenever the file it holds differs from the one it last compared: on
 * opening the project and when a change arrives. Same confirmations as after
 * a build; says nothing when there is nothing to do.
 */
export function initCloudSchemaWatch(): void {
  if (watching) return;
  watching = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let project = useCloudStore.getState().currentProjectId;

  const look = () => {
    timer = null;
    if (useChatStore.getState().isGenerating) return; // the build's own sync follows
    const file = schemaFile();
    if (!file || file.content === lastCompared) return;
    if (cloudConnectedBy()) return; // theirs to change
    void reconcileCloudSchema({ quiet: true }).then(({ note }) => {
      if (note) useChatStore.getState().addSyncMessage(note);
    });
  };
  const soon = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(look, 2500);
  };

  useProjectStore.subscribe((state, prev) => {
    if (state.version !== prev.version) soon();
  });
  useCloudStore.subscribe(state => {
    if (state.currentProjectId === project) return;
    project = state.currentProjectId;
    lastCompared = null; // a different project: compare its file afresh
    soon();
  });
  soon();
}
