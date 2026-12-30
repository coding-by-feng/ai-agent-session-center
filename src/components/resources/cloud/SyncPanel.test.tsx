// @vitest-environment jsdom
// SyncPanel.test.tsx — the RESOURCES Sync tab (Dec 17 2026): every saved resource in groups (Needs
// you, Ready, Synced folded), one Sync N now that also installs what another device saved, Choose…
// only where a choice is needed, Connect without a connection, and the tab's badge count.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import SyncPanel from './SyncPanel';
import DetailCloudControl from '../DetailCloudControl';
import { CloudContext, type CloudSession } from './cloudSession';
import { useCloudDialog } from './cloudActions';
import { cacheKey } from './cloudCache';
import { resetSyncStatus, useSyncStatusStore } from './syncStatusStore';
import { syncAllPlan, syncToDo } from './syncPlan';
import { cloudApi } from '@/lib/cloudApi';
import type { ResourceSummary } from '@/types/resources';
import type { SyncItem } from '@/types/cloudResources';
import type { CloudStatus } from '@/types/cloud';

const connection = { backendOrigin: 'https://api.example.test', accountId: '5bce2a9c-7f8d-4ebc-9bec-d3cebfa00001', deviceId: 'd', deviceName: 'Mac', generation: 2 };
const cloudId = (n: number) => `5bce2a9c-7f8d-4ebc-9bec-d3cebfa0${String(n).padStart(4, '0')}`;

function item(n: number, state: SyncItem['state'], over: Partial<SyncItem> = {}): SyncItem {
  return {
    resourceId: cloudId(n), catalogId: `id${n}`, name: `res-${n}`, agent: 'claude', kind: 'skill', scope: 'global',
    state, cloudVersion: 2, syncedVersion: 1, memory: false, ...over,
  };
}

function session(state: CloudStatus['state'] = 'connected'): CloudSession {
  return {
    status: { connection, state, lastError: null } as unknown as CloudStatus,
    epoch: 1, current: () => 1, refresh: () => undefined, changed: false, apply: () => undefined, loaded: true, error: null,
  };
}

const wrap = (children: ReactNode, s = session()) => <CloudContext.Provider value={s}>{children}</CloudContext.Provider>;

function seed(items: SyncItem[]) {
  useSyncStatusStore.setState({ key: cacheKey(connection), epoch: 1, value: { items, waiting: items.length }, stale: false });
}

beforeEach(() => {
  resetSyncStatus();
  useCloudDialog.setState({ request: null });
});
afterEach(() => vi.restoreAllMocks());

describe('syncAllPlan and the badge', () => {
  it('also moves what another device saved (cloud-only), and counts what needs a choice', () => {
    const items = [
      item(1, 'local-changed'), item(2, 'cloud-only', { catalogId: null }), item(3, 'conflict'),
      item(4, 'cloud-newer', { memory: true, kind: 'memory' }), item(5, 'synced'), item(6, 'blocked'),
    ];
    const plan = syncAllPlan(items);
    expect(plan.moving.map((i) => i.name)).toEqual(['res-1', 'res-2']);
    expect(plan.asks.map((i) => i.name)).toEqual(['res-3', 'res-4']);
    expect(syncToDo(items)).toBe(4);
  });
});

describe('the Sync tab', () => {
  it('groups saved resources, folds Synced, and Sync now moves the ones that need no choice', async () => {
    const user = userEvent.setup();
    seed([
      item(1, 'local-changed'), item(2, 'cloud-only', { catalogId: null, kind: 'memory', memory: true }),
      item(3, 'conflict'), item(4, 'cloud-newer', { agent: 'codex', kind: 'rule' }), item(5, 'synced'),
    ]);
    const syncNow = vi.spyOn(cloudApi, 'syncNow').mockResolvedValue({ jobs: [], skipped: [] });
    // The list is read again once the sync's jobs end.
    vi.spyOn(cloudApi, 'syncStatus').mockImplementation(async () => useSyncStatusStore.getState().value!);
    render(wrap(<SyncPanel onConnect={() => undefined} />));
    expect(screen.getByText('4 to sync · 1 synced')).toBeTruthy();
    // Needs you: the conflict and the memory file; Ready: the two one-sided changes.
    const needs = screen.getByRole('button', { name: /Needs you/ });
    expect(needs).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Codex rule')).toBeTruthy();
    // Synced starts folded: its row is not listed.
    expect(screen.getByRole('button', { name: /Synced/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('res-5')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sync 2 now' }));
    expect(syncNow).toHaveBeenCalledWith({ only: [cloudId(1), cloudId(4)] }, expect.objectContaining({ generation: 2 }), expect.anything());
    expect(await screen.findByText('Syncing 2 resources.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Choose how to sync res-3' }));
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'resolve', item: { resourceId: cloudId(3) } });
    await user.click(screen.getByRole('button', { name: 'Choose how to sync res-2' }));
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'sync', item: { resourceId: cloudId(2) } });
    // Unfolding Synced lists it.
    await user.click(screen.getByRole('button', { name: /Synced/ }));
    expect(screen.getByText('res-5')).toBeTruthy();
  });

  it('nothing saved yet says how to save, and everything in step turns Sync now off', () => {
    seed([]);
    const { unmount } = render(wrap(<SyncPanel onConnect={() => undefined} />));
    expect(screen.getByText('Nothing is saved to your account yet.')).toBeTruthy();
    unmount();
    seed([item(1, 'synced')]);
    render(wrap(<SyncPanel onConnect={() => undefined} />));
    expect(screen.getByText('Everything is in step · 1 synced')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('without a connection it offers Connect and reads nothing', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();
    const read = vi.spyOn(cloudApi, 'syncStatus');
    render(wrap(<SyncPanel onConnect={onConnect} />, session('disconnected')));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onConnect).toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  // Dec 30 2026: signed in with the cloud away, it asked the person to connect again.
  it('signed in but offline, it says the cloud isn’t answering and never offers Connect', async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    render(wrap(<SyncPanel onConnect={() => undefined} />, { ...session('offline'), refresh }));
    expect(screen.getByText('AASC Cloud isn’t answering.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /connect/i })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledWith(true);
  });
});

describe('the detail pane cloud control', () => {
  const summary = (over: Partial<ResourceSummary> = {}) =>
    ({ id: 'id1', type: 'memory', agent: 'claude', scope: 'global', origin: 'user', name: 'notes.md', ...over }) as ResourceSummary;

  it('offers Save to cloud for any type the cloud carries, and shows the state once saved', async () => {
    const user = userEvent.setup();
    seed([]);
    const { unmount } = render(wrap(<DetailCloudControl summary={summary()} />));
    await user.click(screen.getByRole('button', { name: 'Save to cloud' }));
    expect(useCloudDialog.getState().request).toMatchObject({ kind: 'save', catalogIds: ['id1'] });
    unmount();
    seed([item(1, 'synced', { kind: 'memory' })]);
    const { container } = render(wrap(<DetailCloudControl summary={summary()} />));
    expect(within(container).getByText('☁ Synced')).toBeTruthy();
  });

  it('shows nothing for a plugin resource, a hook, or without a connection', () => {
    seed([]);
    const { container } = render(
      wrap(
        <>
          <DetailCloudControl summary={summary({ origin: 'plugin' })} />
          <DetailCloudControl summary={summary({ type: 'hook' })} />
        </>,
      ),
    );
    expect(container.textContent).toBe('');
    const off = render(wrap(<DetailCloudControl summary={summary()} />, session('disconnected')));
    expect(off.container.textContent).toBe('');
  });
});
