import { useEnvStore, type EnvVar } from '@/store/env-store';
import { useProjectStore } from '@/store/project-store';
import { currentAuthor } from '@/store/auth-store';
import { CLOUD_MARKER_KEYS, attachAppToProject, detachAppFromProject } from '@/cloud/community-cloud';

/**
 * One project, one Community Cloud — for everyone working on it.
 *
 * Env vars are device-local on purpose (secrets never ride in the shared
 * project row), which used to mean a collaborator's Builder had no idea the
 * project was connected: no Cloud in the Services tab, no Cloud guidance in
 * the prompt, and a publish that shipped without the backend. But the
 * Community Cloud connection is not a secret: the app id and key ship in
 * every published page. So it rides in the project's lineage, which already
 * syncs, and each device mirrors it into its own env vars.
 *
 *   this device changed the connection  →  shareCloudConnection()  →  lineage
 *   lineage arrived from the cloud      →  adoptSharedCloud()      →  env vars
 *
 * Managing the backend (data, neighbors, vaulted keys) stays with the
 * builder who owns it; a collaborator's app simply reads and writes there.
 */

export interface SharedCloudConnection {
  appId: string;
  appKey: string;
  /** Capability switches that are on (COMMUNITY_EMAIL, …) → their value */
  markers: Record<string, string>;
  /** Who connected it — the name collaborators know them by, and their id */
  by?: string;
  byId?: string;
  /** Nobody chose this for the project: it was read off one device's vars
   *  when a project connected before sharing existed was next opened. A
   *  device holding a different backend keeps its own until a person picks. */
  inferred?: boolean;
}

type Connection = Omit<SharedCloudConnection, 'by' | 'byId' | 'inferred'>;

/** Two devices, two backends, and no one has said which is the project's */
function undecided(mine: Connection | null, shared: SharedCloudConnection | null | undefined): boolean {
  return !!mine && !!shared && !!shared.inferred && mine.appId !== shared.appId;
}

/** For the Cloud tab: this device and the project disagree, a person decides */
export function cloudConnectionUndecided(vars: EnvVar[], shared: SharedCloudConnection | null | undefined): boolean {
  return undecided(connectionInEnv(vars), shared);
}

/** The connection this device's env vars describe, if any */
export function connectionInEnv(vars: EnvVar[]): Connection | null {
  const value = (key: string) => vars.find(v => v.key === key)?.value.trim() ?? '';
  const appId = value('APP_ID');
  const appKey = value('APP_KEY');
  if (!appId || !appKey) return null;
  const markers: Record<string, string> = {};
  for (const key of CLOUD_MARKER_KEYS) {
    const v = value(key);
    if (v) markers[key] = v;
  }
  return { appId, appKey, markers };
}

function sameConnection(
  a: Connection | null,
  b: Connection | null,
): boolean {
  if (!a || !b) return a === b;
  if (a.appId !== b.appId || a.appKey !== b.appKey) return false;
  const ak = Object.keys(a.markers).sort();
  const bk = Object.keys(b.markers ?? {}).sort();
  return ak.length === bk.length && ak.every((k, i) => k === bk[i] && a.markers[k] === b.markers[k]);
}

/**
 * Write this device's connection into the project so collaborators get it.
 * Detaching leaves `null` behind (not nothing), so the other devices know to
 * let go too rather than putting it back.
 */
export function shareCloudConnection(opts: { inferred?: boolean; force?: boolean } = {}): void {
  const { lineage, setLineage } = useProjectStore.getState();
  const mine = connectionInEnv(useEnvStore.getState().vars);
  const shared = lineage?.cloud;
  // An unrelated settings edit here must not quietly settle the question
  if (undecided(mine, shared) && !opts.force) return;

  if (!mine) {
    if (shared) setLineage({ ...(lineage ?? { source: null }), cloud: null });
    return;
  }
  if (shared && sameConnection(mine, shared)) {
    // Choosing "use mine" when the record already matches: make it a decision
    if (opts.force && shared.inferred) {
      setLineage({ ...(lineage ?? { source: null }), cloud: { ...shared, inferred: undefined } });
    }
    return;
  }
  // Same backend, different switches: whoever connected it stays credited
  const keepCredit = shared && shared.appId === mine.appId;
  const me = currentAuthor();
  setLineage({
    ...(lineage ?? { source: null }),
    cloud: {
      ...mine,
      by: keepCredit ? shared.by : me?.name,
      byId: keepCredit ? shared.byId : me?.id,
      ...(opts.inferred ? { inferred: true } : {}),
    },
  });
}

/**
 * Bring the project's shared connection into this device's env vars. Call
 * after a cloud snapshot has been applied (open, resume, a teammate's save).
 * Returns what happened, for callers that want to say so.
 */
export function adoptSharedCloud(opts: { force?: boolean } = {}): 'adopted' | 'released' | 'unchanged' | 'undecided' {
  const shared = useProjectStore.getState().lineage?.cloud;
  const env = useEnvStore.getState();
  const mine = connectionInEnv(env.vars);

  if (shared === undefined) {
    // Never recorded. A project connected before this existed has the
    // connection only on the device that made it — record it from there.
    if (mine) setTimeout(() => shareCloudConnection({ inferred: true }), SETTLE_MS);
    return 'unchanged';
  }
  if (shared === null) {
    if (!mine) return 'unchanged';
    detachAppFromProject();
    return 'released';
  }
  if (sameConnection(mine, shared)) return 'unchanged';
  // A live app may be running on this device's backend. Never swap it for
  // one that was only inferred from someone else's device.
  if (undecided(mine, shared) && !opts.force) return 'undecided';
  attachAppToProject(shared.appId, shared.appKey);
  for (const key of CLOUD_MARKER_KEYS) {
    const want = shared.markers?.[key];
    if (want) env.setVar(key, want, false);
    else if (env.vars.some(v => v.key === key)) env.removeVar(key);
  }
  if (shared.inferred && opts.force) {
    const { lineage, setLineage } = useProjectStore.getState();
    setLineage({ ...(lineage ?? { source: null }), cloud: { ...shared, inferred: undefined } });
  }
  return 'adopted';
}

/** Long enough for the sync echo guard to drop, so the write gets saved */
const SETTLE_MS = 300;

/** Whether the connected backend belongs to someone else on the project */
export function cloudConnectedBy(): { name: string } | null {
  const shared = useProjectStore.getState().lineage?.cloud;
  const me = currentAuthor();
  if (!shared?.byId || !shared.by || !me || shared.byId === me.id) return null;
  return { name: shared.by };
}

let started = false;

/**
 * Keep the shared record in step with what a person does on this device:
 * enabling, attaching, detaching, flipping a capability on or off. Listens
 * for edits only — vars swapped in and out around a project switch belong
 * to a different project and are none of this project's business.
 */
export function initSharedCloudConnection(): void {
  if (started) return;
  started = true;
  let queued = false;
  useEnvStore.subscribe((state, prev) => {
    if (state.editSeq === prev.editSeq || queued) return;
    // Attaching sets several vars in a row — look once they've all landed
    queued = true;
    queueMicrotask(() => {
      queued = false;
      shareCloudConnection();
    });
  });
}
