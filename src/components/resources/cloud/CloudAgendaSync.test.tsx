// The Cloud account dialog's Agenda card (Dec 8 2026): the switch, the first-time choice and the status line.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CloudAgendaSync from './CloudAgendaSync';
import { agendaSyncLine } from '@/lib/agendaSyncLine';
import { CloudContext, type CloudSession } from './cloudSession';
import { agendaSyncApi, AgendaSyncApiError } from '@/lib/agendaSyncApi';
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
  it('is off by default, and asks how to start before turning on', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(OFF);
    const enable = vi.spyOn(agendaSyncApi, 'enable').mockResolvedValue(ON);
    await show();
    const box = screen.getByRole('checkbox', { name: 'Sync the agenda with this account' });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(enable).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'How this Mac starts syncing' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Merge' })); });
    expect(enable).toHaveBeenCalledWith('merge');
    expect(screen.getByRole('checkbox', { name: 'Sync the agenda with this account' })).toBeChecked();
    expect(screen.queryByRole('group', { name: 'How this Mac starts syncing' })).toBeNull();
  });

  it('Cancel leaves it off', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(OFF);
    const enable = vi.spyOn(agendaSyncApi, 'enable');
    await show();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(enable).not.toHaveBeenCalled();
  });

  it('turns off straight away and offers Sync now while on', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(ON);
    const disable = vi.spyOn(agendaSyncApi, 'disable').mockResolvedValue(OFF);
    const syncNow = vi.spyOn(agendaSyncApi, 'syncNow').mockResolvedValue(ON);
    await show();
    expect(screen.getByRole('status').textContent).toMatch(/^Synced \d+ (min|h|d) ago|^Synced just now/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sync now' })); });
    expect(syncNow).toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('checkbox')); });
    expect(disable).toHaveBeenCalled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('can\'t be turned on while signed out', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(OFF);
    await show({ connection: null, state: 'disconnected', lastError: null });
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByText('Sign in above to sync the agenda.')).toBeInTheDocument();
  });

  it('shows a refusal as an alert', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue(OFF);
    vi.spyOn(agendaSyncApi, 'enable').mockRejectedValue(new AgendaSyncApiError('disconnected', 'Sign in to AASC Cloud first.'));
    await show();
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use the account’s tasks' })); });
    expect(screen.getByRole('alert').textContent).toBe('Sign in to AASC Cloud first.');
  });

  it('shows why sync stopped after an account switch', async () => {
    vi.spyOn(agendaSyncApi, 'status').mockResolvedValue({ ...OFF, accountChanged: true, message: 'This Mac signed in to a different account, so agenda sync stopped. Turn it on again to choose how.' });
    await show();
    expect(screen.getByText(/signed in to a different account/)).toBeInTheDocument();
  });
});
