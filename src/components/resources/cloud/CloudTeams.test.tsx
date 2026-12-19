// The Cloud account dialog's Teams card (Dec 19 2026, device-parity plan Part E): invitations, teams, one team's
// people, the share of this computer, its grants and Private sessions, and Leave only with the backend's own id.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CloudTeams from './CloudTeams';
import { CloudContext, type CloudSession } from './cloudSession';
import { TeamsApiError, teamsApi, type TeamDetail } from '@/lib/teamsApi';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { CloudStatus } from '@/types/cloud';
import type { Session } from '@/types';

const ME = '22222222-2222-4222-8222-222222222222';
const T = '33333333-3333-4333-8333-333333333333';
const BO = '44444444-4444-4444-8444-444444444444';
const connected: CloudStatus = {
  connection: { backendOrigin: 'https://c.test', accountId: '11111111-1111-4111-8111-111111111111', deviceId: ME, deviceName: 'Mac', generation: 1 },
  state: 'connected',
  lastError: null,
};
const session = (status: CloudStatus): CloudSession => ({
  status, epoch: 0, current: () => 0, refresh: () => {}, changed: false, apply: () => {}, loaded: true, error: null,
});
const show = async (status: CloudStatus = connected) => {
  render(<CloudContext.Provider value={session(status)}><CloudTeams /></CloudContext.Provider>);
  await act(async () => {});
};
const detail = (over: Partial<TeamDetail> = {}): TeamDetail => ({
  id: T, name: 'Studio', role: 'owner', you: ME,
  members: [
    { ownerId: ME, email: 'me@example.com', role: 'owner', joinedAt: '2026-12-19' },
    { ownerId: BO, email: 'bo@example.com', role: 'member', joinedAt: '2026-12-19' },
  ],
  invites: [], machines: [], deviceId: ME, sharedHere: true, ...over,
});

beforeEach(() => {
  useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Design room', sessionIds: [], collapsed: false, createdAt: 1 }] } as never);
  useSessionStore.setState({ sessions: new Map([['s1', { sessionId: 's1', title: 'Ship the site', status: 'idle', groupPrivate: true } as unknown as Session]]) });
  vi.spyOn(teamsApi, 'overview').mockResolvedValue({
    groups: [{ id: T, name: 'Studio', role: 'owner', memberCount: 2, machineCount: 1 }],
    invites: [{ inviteId: '55555555-5555-4555-8555-555555555555', groupId: T, groupName: 'Night shift', invitedBy: 'cy@example.com', expiresAt: '2026-12-26T00:00:00.000Z' }],
    deviceId: ME,
  });
  vi.spyOn(teamsApi, 'grants').mockResolvedValue([{ groupId: T, scope: { kind: 'room', roomId: 'r1' }, level: 'operate', files: 'none', canStart: false }]);
});
afterEach(() => vi.restoreAllMocks());

describe('CloudTeams', () => {
  it('asks for sign-in when signed out, and stays hidden on a backend without teams', async () => {
    await show({ connection: null, state: 'disconnected', lastError: null });
    expect(screen.getByText('Sign in above to share this computer with a team.')).toBeTruthy();
    expect(teamsApi.overview).not.toHaveBeenCalled();
  });

  it('hides itself when the backend has no teams yet', async () => {
    vi.mocked(teamsApi.overview).mockRejectedValue(new TeamsApiError('unsupported', 'x'));
    await show();
    expect(screen.queryByText('Teams')).toBeNull();
  });

  it('lists invitations and teams, and joins one', async () => {
    const accept = vi.spyOn(teamsApi, 'accept').mockResolvedValue(undefined);
    await show();
    expect(screen.getByText('Night shift')).toBeTruthy();
    expect(screen.getByText(/owner · 2 people · 1 computer/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join' })); });
    expect(accept).toHaveBeenCalledWith('55555555-5555-4555-8555-555555555555');
  });

  it('opens a team: people, the share, grants by room name, a new grant, and Private sessions', async () => {
    vi.spyOn(teamsApi, 'get').mockResolvedValue(detail());
    const put = vi.spyOn(teamsApi, 'putGrant').mockResolvedValue([]);
    const share = vi.spyOn(teamsApi, 'share').mockResolvedValue(undefined);
    await show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })); });
    expect(screen.getByText('bo@example.com')).toBeTruthy();
    const reach = screen.getByRole('list', { name: 'What the team may reach here' });
    expect(within(reach).getByText('Room · Design room')).toBeTruthy();
    expect(within(reach).getByText(/Operate/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('What they may do'), { target: { value: 'manage' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })); });
    expect(put).toHaveBeenCalledWith({ groupId: T, scope: { kind: 'computer' }, level: 'manage', files: 'none', canStart: false });
    // Files and starting sessions are their own switches; a room grant never carries "Can start" (it names no folder).
    fireEvent.change(screen.getByLabelText('Their project files'), { target: { value: 'write' } });
    fireEvent.click(screen.getByLabelText('Can start sessions'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow' })); });
    expect(put).toHaveBeenLastCalledWith({ groupId: T, scope: { kind: 'computer' }, level: 'manage', files: 'write', canStart: true });
    fireEvent.change(screen.getByLabelText('What to share'), { target: { value: 'room' } });
    expect(screen.queryByLabelText('Can start sessions')).toBeNull();
    fireEvent.change(screen.getByLabelText('What to share'), { target: { value: 'computer' } });
    expect(screen.getByText('Private sessions (1)')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText(/Shared with Studio/)); });
    expect(share).toHaveBeenCalledWith(T, false);
    // The owner deletes; never offered Leave, and never Remove on their own row.
    expect(screen.getByRole('button', { name: 'Delete team' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2); // Bo's row + the grant
  });

  it('a member leaves with the backend’s own id; with no id from an older backend, no Leave is offered', async () => {
    const get = vi.spyOn(teamsApi, 'get').mockResolvedValue(detail({ role: 'member', you: BO, sharedHere: false }));
    const remove = vi.spyOn(teamsApi, 'removeMember').mockResolvedValue(undefined);
    await show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })); });
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Leave team' })); });
    expect(remove).toHaveBeenCalledWith(T, BO);
    get.mockResolvedValue(detail({ role: 'member', you: undefined, sharedHere: false }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })); });
    expect(screen.queryByRole('button', { name: 'Leave team' })).toBeNull();
  });

  it('connects to another member’s team computer through the desktop app, and offers nothing for your own', async () => {
    const teamConnect = vi.fn().mockResolvedValue({ ok: true, data: {} });
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { teamConnect } };
    try {
      vi.spyOn(teamsApi, 'get').mockResolvedValue(detail({
        machines: [
          { deviceId: 'm-cy', name: 'Cy’s Mac mini', platform: 'macos', ownerEmail: 'cy@example.com', connectable: true, mine: false },
          { deviceId: 'm-me', name: 'My Mac', platform: 'macos', ownerEmail: null, connectable: true, mine: true },
        ],
      }));
      await show();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })); });
      expect(screen.getAllByRole('button', { name: 'Connect' })).toHaveLength(1);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
      expect(teamConnect).toHaveBeenCalledWith(T, 'm-cy');
      expect(screen.getByRole('status').textContent).toContain('Cy’s Mac mini’s shared sessions now show');
      teamConnect.mockResolvedValue({ ok: false, error: 'Cy’s Mac mini isn’t open to its teams right now.' });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
      expect(screen.getByRole('alert').textContent).toBe('Cy’s Mac mini isn’t open to its teams right now.');
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });
});
