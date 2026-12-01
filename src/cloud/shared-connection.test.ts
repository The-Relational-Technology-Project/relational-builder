import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/auth-store', () => ({
  currentAuthor: () => ({ id: 'diamond-id', name: 'Diamond' }),
}));
vi.mock('@/cloud/builder-client', () => ({ builderClient: null }));

import { useEnvStore } from '@/store/env-store';
import { useProjectStore } from '@/store/project-store';
import { attachAppToProject, detachAppFromProject } from '@/cloud/community-cloud';
import {
  adoptSharedCloud, connectionInEnv, initSharedCloudConnection, shareCloudConnection,
} from '@/cloud/shared-connection';

const flush = () => new Promise<void>(resolve => queueMicrotask(resolve));

describe('shared Community Cloud connection', () => {
  beforeEach(() => {
    useEnvStore.setState({ vars: [], stash: {} });
    useProjectStore.getState().setLineage(null);
    initSharedCloudConnection();
  });

  it('records the connection on the project when a builder attaches', async () => {
    attachAppToProject('app-1', 'key-1');
    useEnvStore.getState().setVar('COMMUNITY_EMAIL', 'on', false);
    await flush();
    expect(useProjectStore.getState().lineage?.cloud).toEqual({
      appId: 'app-1', appKey: 'key-1', markers: { COMMUNITY_EMAIL: 'on' }, by: 'Diamond', byId: 'diamond-id',
    });
  });

  it('gives a collaborator the connection they never set up', () => {
    useProjectStore.getState().setLineage({
      source: null,
      cloud: { appId: 'app-1', appKey: 'key-1', markers: { COMMUNITY_AI_PLAN: 'on' }, by: 'Diamond', byId: 'diamond-id' },
    });
    expect(adoptSharedCloud()).toBe('adopted');
    const mine = connectionInEnv(useEnvStore.getState().vars);
    expect(mine).toEqual({ appId: 'app-1', appKey: 'key-1', markers: { COMMUNITY_AI_PLAN: 'on' } });
    expect(useEnvStore.getState().getValue('COMMUNITY_CLOUD_URL')).toContain('/functions/v1/app-data');
    expect(adoptSharedCloud()).toBe('unchanged');
  });

  it('the shared backend replaces a different one on this device', () => {
    attachAppToProject('mine', 'my-key');
    useEnvStore.getState().setVar('COMMUNITY_EMAIL', 'on', false);
    useProjectStore.getState().setLineage({
      source: null, cloud: { appId: 'theirs', appKey: 'their-key', markers: {} },
    });
    expect(adoptSharedCloud()).toBe('adopted');
    expect(connectionInEnv(useEnvStore.getState().vars)).toEqual({ appId: 'theirs', appKey: 'their-key', markers: {} });
  });

  it('detaching leaves a marker, and the other device lets go', async () => {
    attachAppToProject('app-1', 'key-1');
    await flush();
    detachAppFromProject();
    await flush();
    expect(useProjectStore.getState().lineage?.cloud).toBeNull();

    // The collaborator still has it locally; the project says it is gone
    attachAppToProject('app-1', 'key-1');
    useProjectStore.getState().setLineage({ source: null, cloud: null });
    expect(adoptSharedCloud()).toBe('released');
    expect(connectionInEnv(useEnvStore.getState().vars)).toBeNull();
  });

  it('a project switch (vars parked and restored) is not a detach', async () => {
    attachAppToProject('app-1', 'key-1');
    await flush();
    const before = useProjectStore.getState().lineage?.cloud;
    useEnvStore.getState().stashCurrent('project-a');
    useEnvStore.getState().clearAll();
    await flush();
    expect(useProjectStore.getState().lineage?.cloud).toBe(before);
  });

  it('a project connected before this existed gets recorded from the device that has it', () => {
    vi.useFakeTimers();
    attachAppToProject('app-1', 'key-1');
    useProjectStore.getState().setLineage({ source: 'prompt' });
    expect(adoptSharedCloud()).toBe('unchanged');
    vi.runAllTimers();
    expect(useProjectStore.getState().lineage?.cloud?.appId).toBe('app-1');
    expect(useProjectStore.getState().lineage?.cloud?.inferred).toBe(true);
    expect(useProjectStore.getState().lineage?.source).toBe('prompt');
    vi.useRealTimers();
  });

  it('never swaps a device\'s own backend for one that was only inferred', async () => {
    // Josh's device: his backend, the one the live site runs on
    attachAppToProject('josh-app', 'josh-key');
    // Diamond's device opened first, so her backend got recorded
    const inferred = { appId: 'diamond-app', appKey: 'diamond-key', markers: {}, by: 'Diamond', byId: 'diamond-id', inferred: true };
    useProjectStore.getState().setLineage({ source: null, cloud: inferred });

    expect(adoptSharedCloud()).toBe('undecided');
    expect(connectionInEnv(useEnvStore.getState().vars)?.appId).toBe('josh-app');
    // An unrelated settings edit doesn't settle it either
    useEnvStore.getState().setVar('SOMETHING_ELSE', 'x', false);
    await flush();
    expect(useProjectStore.getState().lineage?.cloud).toEqual(inferred);

    // Josh says: mine is the project's
    shareCloudConnection({ force: true });
    const decided = useProjectStore.getState().lineage?.cloud;
    expect(decided?.appId).toBe('josh-app');
    expect(decided?.inferred).toBeUndefined();
  });

  it('or the person picks the recorded one, and it stops being a question', () => {
    attachAppToProject('josh-app', 'josh-key');
    useProjectStore.getState().setLineage({
      source: null, cloud: { appId: 'diamond-app', appKey: 'diamond-key', markers: {}, inferred: true },
    });
    expect(adoptSharedCloud({ force: true })).toBe('adopted');
    expect(connectionInEnv(useEnvStore.getState().vars)?.appId).toBe('diamond-app');
    expect(useProjectStore.getState().lineage?.cloud?.inferred).toBeUndefined();
  });

  it('keeps crediting whoever connected it when only a switch changes', () => {
    useProjectStore.getState().setLineage({
      source: null, cloud: { appId: 'app-1', appKey: 'key-1', markers: {}, by: 'Josh', byId: 'josh-id' },
    });
    attachAppToProject('app-1', 'key-1');
    useEnvStore.getState().setVar('COMMUNITY_SCRAPE', 'on', false);
    shareCloudConnection();
    expect(useProjectStore.getState().lineage?.cloud).toMatchObject({ by: 'Josh', byId: 'josh-id', markers: { COMMUNITY_SCRAPE: 'on' } });
  });
});
