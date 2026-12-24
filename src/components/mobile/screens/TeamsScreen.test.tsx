// TeamsScreen.test.tsx — the phone's More → Teams and Manage resources (Dec 24 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';

const teams = vi.hoisted(() => ({ overview: vi.fn(), get: vi.fn(), create: vi.fn(), accept: vi.fn(), leave: vi.fn() }));
vi.mock('@/lib/teamsApi', async (original) => ({ ...(await original<object>()), teamsApi: teams }));
const gate = vi.hoisted(() => ({ open: true }));
vi.mock('../FullControlCard', () => ({
  FullControlGate: ({ children }: { children: React.ReactNode }) => (gate.open ? children : <p>Locked</p>),
}));
vi.mock('@/routes/ResourcesView', () => ({ default: () => <p>The whole page</p> }));

import TeamsScreen from './TeamsScreen';
import ResourcesAllScreen from './ResourcesAllScreen';
import { TeamsApiError } from '@/lib/teamsApi';

const team = (id: string, name: string, role: 'owner' | 'member') => ({ id, name, role, memberCount: 1, machineCount: 2 });
const detail = (role: 'owner' | 'member') => ({
  id: 't2', name: 'Crew', role, you: 'me', members: [{ ownerId: 'me', email: 'you@example.com', role, joinedAt: '' }],
  invites: [], machines: [], deviceId: 'd', sharedHere: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  gate.open = true;
  teams.overview.mockResolvedValue({
    groups: [team('t1', 'Studio', 'owner'), team('t2', 'Crew', 'member')],
    invites: [{ inviteId: 'i1', groupId: 't3', groupName: 'Harbour', invitedBy: 'bo@example.com', expiresAt: '' }], deviceId: 'd',
  });
  for (const f of [teams.create, teams.accept, teams.leave]) f.mockResolvedValue(undefined);
});

describe('TeamsScreen', () => {
  it('reads nothing until Full control is open', () => {
    gate.open = false;
    render(<TeamsScreen />);
    expect(screen.getByText('Locked')).toBeInTheDocument();
    expect(teams.overview).not.toHaveBeenCalled();
  });

  it('lists teams, joins one, and creates one', async () => {
    const user = userEvent.setup();
    render(<TeamsScreen />);
    expect(await screen.findByText('member · 1 person · 2 computers')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Join Harbour' }));
    expect(teams.accept).toHaveBeenCalledWith('i1');
    await user.click(screen.getByRole('button', { name: /New team/ }));
    await user.type(screen.getByRole('textbox', { name: 'Team name' }), 'Night shift');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(teams.create).toHaveBeenCalledWith('Night shift');
  });

  it('leaves a team only after asking, and keeps the server’s words when it can’t', async () => {
    const user = userEvent.setup();
    teams.get.mockResolvedValue(detail('member'));
    teams.leave.mockRejectedValueOnce(new TeamsApiError('offline', 'AASC Cloud didn’t answer.'));
    render(<TeamsScreen />);
    await user.click(await screen.findByRole('button', { name: /Crew/ }));
    await user.click(await screen.findByRole('button', { name: 'Leave team' }));
    expect(teams.leave).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave' }));
    expect(await screen.findByText('AASC Cloud didn’t answer.')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Leave team' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(teams.overview).toHaveBeenCalledTimes(2));
  });

  it('gives an owner no Leave', async () => {
    const user = userEvent.setup();
    teams.get.mockResolvedValue(detail('owner'));
    render(<TeamsScreen />);
    await user.click(await screen.findByRole('button', { name: /Studio/ }));
    expect(await screen.findByText(/You own this team/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Leave team' })).toBeNull();
  });
});

describe('ResourcesAllScreen', () => {
  it('shows the Mac’s page inside the frame’s router, behind Full control', async () => {
    const { rerender } = render(<MemoryRouter><ResourcesAllScreen /></MemoryRouter>);
    expect(await screen.findByText('The whole page')).toBeInTheDocument();
    gate.open = false;
    rerender(<MemoryRouter key="2"><ResourcesAllScreen /></MemoryRouter>);
    expect(screen.queryByText('The whole page')).toBeNull();
  });
});
