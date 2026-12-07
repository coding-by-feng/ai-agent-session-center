// @vitest-environment jsdom
// BulkBar.test.tsx — a Skills selection's Save to cloud and Sync now (Dec 7 2026, the v2.10.78 bulk
// bar restored). Save opens the AASC-62 review for the savable ones; Sync now moves only the
// selected ones that need no choice (`only`); one changed in both places, or a memory file, is
// listed with Choose…; without a connection the bar offers Connect.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import BulkBar from './BulkBar';
import { CloudContext, type CloudSession } from './cloud/cloudSession';
import { useCloudDialog } from './cloud/cloudActions';
import { cacheKey } from './cloud/cloudCache';
import { resetSyncStatus, useSyncStatusStore } from './cloud/syncStatusStore';
import { syncPlan } from './cloud/syncPlan';
import { cloudApi } from '@/lib/cloudApi';
import type { ResourceSummary } from '@/types/resources';
import type { SyncItem } from '@/types/cloudResources';
import type { CloudStatus } from '@/types/cloud';

const connection = { backendOrigin: 'https://api.example.test', accountId: '5bce2a9c-7f8d-4ebc-9bec-d3cebfa00001', deviceId: 'd', deviceName: 'Mac', generation: 2 };
const cloudId = (n: number) => `5bce2a9c-7f8d-4ebc-9bec-d3cebfa0${String(n).padStart(4, '0')}`;

function skill(n: number, over: Partial<ResourceSummary> = {}): ResourceSummary {
  return {
    id: `id${n}`, type: 'skill', agent: 'claude', scope: 'global', origin: 'user', format: 'markdown',
    name: `skill-${n}`, path: `~/.claude/skills/skill-${n}`, fileCount: 1, bytes: 10, mtimeMs: 0, variantIds: [], findingCodes: [],
    ...over,
  } as ResourceSummary;
}

function item(n: number, state: SyncItem['state'], over: Partial<SyncItem> = {}): SyncItem {
  return {
    resourceId: cloudId(n), catalogId: `id${n}`, name: `skill-${n}`, agent: 'claude', kind: 'skill', scope: 'global',
    state, cloudVersion: 2, syncedVersion: 1, memory: false, ...over,
  };
}

function session(state: CloudStatus['state'] = 'connected'): CloudSession {
  return {
    status: { connection, state, lastError: null } as unknown as CloudStatus,
    epoch: 1, current: () => 1, refresh: () => undefined, changed: false, apply: () => undefined, loaded: true, error: null,
  };
}

function wrap(children: ReactNode, s = session()) {
  return <CloudContext.Provider value={s}>{children}</CloudContext.Provider>;
}

function seed(items: SyncItem[]) {
  useSyncStatusStore.setState({ key: cacheKey(connection), epoch: 1, value: { items, waiting: items.length }, stale: false });
}

beforeEach(() => {
  resetSyncStatus();
  useCloudDialog.setState({ request: null });
});
afterEach(() => vi.restoreAllMocks());

describe('syncPlan', () => {
  it('moves one-sided changes, asks for both-sided ones and memory, leaves the rest', () => {
    const plan = syncPlan([
      item(1, 'local-changed'), item(2, 'cloud-newer'), item(3, 'conflict'),
      item(4, 'local-changed', { memory: true }), item(5, 'synced'), item(6, 'stopped'), item(7, 'blocked'),
    ]);
    expect(plan.moving.map((i) => i.name)).toEqual(['skill-1', 'skill-2']);
    expect(plan.asks.map((i) => i.name)).toEqual(['skill-3', 'skill-4']);
  });
});

describe('the Library bulk bar', () => {
  it('Save to cloud opens the review for the savable ones and says how many', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(wrap(<BulkBar selected={[skill(1), skill(2, { origin: 'plugin' })]} onClear={onClear} onConnect={() => undefined} />));
    await user.click(screen.getByRole('button', { name: 'Save 1 to cloud' }));
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'save', catalogIds: ['id1'], onSaved: onClear });
  });

  it('Sync now moves only the selected ones that need no choice, and lists the ones that do', async () => {
    const user = userEvent.setup();
    seed([item(1, 'local-changed'), item(2, 'conflict'), item(3, 'synced'), item(4, 'cloud-newer', { memory: true })]);
    const syncNow = vi.spyOn(cloudApi, 'syncNow').mockResolvedValue({ jobs: [], skipped: [] });
    render(wrap(<BulkBar selected={[skill(1), skill(2), skill(3), skill(4)]} onClear={() => undefined} onConnect={() => undefined} />));
    expect(screen.getByText('skill-2 changed here and in the cloud')).toBeTruthy();
    expect(screen.getByText('skill-4 is a memory file')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sync 1 now' }));
    expect(syncNow).toHaveBeenCalledWith({ only: [cloudId(1)] }, expect.objectContaining({ generation: 2 }), expect.anything());
    expect(await screen.findByText('Syncing 1 resource.')).toBeTruthy();
    const choose = screen.getAllByRole('button', { name: 'Choose…' });
    await user.click(choose[0]);
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'resolve', item: { resourceId: cloudId(2) } });
    await user.click(choose[1]);
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'sync', item: { resourceId: cloudId(4) } });
  });

  it('says why a selected one was left alone', async () => {
    const user = userEvent.setup();
    seed([item(1, 'local-changed')]);
    vi.spyOn(cloudApi, 'syncNow').mockResolvedValue({ jobs: [], skipped: [{ resourceId: cloudId(1), name: 'skill-1', reason: 'It changed again. Check again first.' }] });
    render(wrap(<BulkBar selected={[skill(1)]} onClear={() => undefined} onConnect={() => undefined} />));
    await user.click(screen.getByRole('button', { name: 'Sync 1 now' }));
    expect(await screen.findByText('skill-1: It changed again. Check again first.')).toBeTruthy();
  });

  it('nothing to sync: Sync now is off', () => {
    seed([item(1, 'synced')]);
    render(wrap(<BulkBar selected={[skill(1)]} onClear={() => undefined} onConnect={() => undefined} />));
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('without a connection it offers Connect instead', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    render(wrap(<BulkBar selected={[skill(1)]} onClear={() => undefined} onConnect={onConnect} />, session('disconnected')));
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Sync/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Connect to save to cloud' }));
    expect(onConnect).toHaveBeenCalled();
  });
});
