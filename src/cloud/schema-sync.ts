import { cloudConnectedBy } from '@/cloud/shared-connection';
import { useEnvStore } from '@/store/env-store';
import { useProjectStore } from '@/store/project-store';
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

export async function reconcileCloudSchema(): Promise<Reconciled> {
  const file = useProjectStore.getState().getAllFiles()
    .find(f => f.path === CLOUD_SCHEMA_PATH || f.path.endsWith('/cloud-schema.json'));
  if (!file) return { note: null };

  const appId = useEnvStore.getState().vars.find(v => v.key === 'APP_ID')?.value;
  if (!appId || !builderClient) return { note: null };
  const { data } = await builderClient.auth.getSession();
  if (!data.session) return { note: null };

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
