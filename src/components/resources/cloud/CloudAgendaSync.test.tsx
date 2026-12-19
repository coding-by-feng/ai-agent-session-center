// The Cloud account dialog's Agenda card (Dec 8 2026): the status line. Dec 19 2026: no switch, no Sync now.
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CloudAgendaSync from './CloudAgendaSync';
import { agendaSyncLine } from '@/lib/agendaSyncLine';
import { CloudContext, type CloudSession } from './cloudSession';
import { agendaSyncApi } from '@/lib/agendaSyncApi';
import type { AgendaSyncStatus } from '@/types/agendaSync';
import type { CloudStatus } from '@/types/cloud';

const OFF: AgendaSyncStatus = { state: 'off', account: null, lastSyncAt: null, pending: 0, unsendable: 0, message: null, accountChanged: false };
const NOW = 1_800_000_000_000;
const ON: AgendaSyncStatus = { ...OFF, state: 'synced', account: { backendOrigin: 'https://c.test', accountId: 'a' }, lastSyncAt: NOW - 2 * 60_000 };

const connected: CloudStatus = {
  connection: { backendOrigin: 'https://c.test', accountId: '11111111-1111-4111-8111-111111111111', deviceId: '22222222-2222-4222-8222-222222222222', deviceName: 'Mac', generation: 1 },
  state: 'connected',
  lastError: null,
};
const session = (status: CloudStatus): CloudSession => ({
  status, epoch: 0, current: () => 0, refresh: () => {}, changed: false, apply: () => {}, loaded: true, error: null,
});
const show = async (status: CloudStatus = connected) => {
  render(
    <CloudContext.Provider value={session(status)}>
      <CloudAgendaSync />
    </CloudContext.Provider>,
  );
  await act(async () => {});
};

afterEach(() => vi.restoreAllMocks());

describe('agendaSyncLine', () => {
  it('says off, waiting changes, and how long ago it synced', () => {
    expect(agendaSyncLine(OFF, NOW)).toBe('Off. The agenda stays on this Mac.');
    expect(agendaSyncLine({ ...ON, state: 'pending', pending: 3 }, NOW)).toBe('3 changes waiting');
    expect(agendaSyncLine({ ...ON, state: 'pending', pending: 1 }, NOW)).toBe('1 change waiting');
    expect(agendaSyncLine(ON, NOW)).toBe('Synced 2 min ago');
    expect(agendaSyncLine({ ...ON, lastSyncAt: NOW - 3 * 3_600_000 }, NOW)).toBe('Synced 3 h ago');
    expect(agendaSyncLine({ ...ON, state: 'offline', message: 'Can’t reach AASC Cloud. Retrying.' }, NOW)).toBe('Can’t reach AASC Cloud. Retrying.');
  });
});

describe('CloudAgendaSync', () => {
  it('shows only how sync is going: no switch, no Sync now, nothing to choose', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(ON);
    await show();
    expect(screen.getByRole('status').textContent).toBe('Synced 2 min ago');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says it is starting before its first round', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue({ ...OFF, state: 'pending' });
    await show();
    expect(screen.getByRole('status').textContent).toBe('Starting…');
  });

  it('asks to sign in while signed out', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue({ ...OFF, state: 'paused', message: 'Signed out. The agenda syncs once this Mac signs in to AASC Cloud.' });
    await show({ connection: null, state: 'disconnected', lastError: null });
    expect(screen.getByRole('status').textContent).toBe('Sign in above to sync the agenda.');
    expect(screen.queryByText(/Signed out\./)).toBeNull();
  });

  it('shows the engine\'s message under the line', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue({ ...ON, message: '1 task can’t sync (an id, tag or date AASC Cloud doesn’t take); it stays on this Mac.' });
    await show();
    expect(screen.getByText(/can’t sync/)).toBeInTheDocument();
  });
});
