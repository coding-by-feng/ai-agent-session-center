// AgentsSection.test.tsx — Settings ▸ ADVANCED ▸ Agents on the desktop: one row for each CLI, its account and version (Dec 26 2026), and Settings → Advanced
// on a phone (Oct 25 2026). fetch is stubbed: nothing reaches a server, and no CLI ever runs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { CliVersionInfo } from '@/types/cliVersions';
import { useCliVersionsStore } from '@/stores/cliVersionsStore';
import AgentsSection from './AgentsSection';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';
import AgentClisSection from '@/components/mobile/screens/AgentClisSection';

const info = (cli: 'claude' | 'codex', over: Partial<CliVersionInfo> = {}): CliVersionInfo => ({
  cli, installed: '1.0.0', latest: '1.0.0', updateAvailable: false, checkedAt: Date.now(), update: { state: 'idle' }, ...over,
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const fetchMock = vi.fn();
beforeEach(() => {
  useCliVersionsStore.setState({ items: null, loading: false, error: null });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return json(202, { success: true, data: { cli: 'codex', state: 'updating' } });
    return json(200, { success: true, data: [info('claude'), info('codex', { installed: '0.163.0', latest: '0.164.0', updateAvailable: true })] });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('AgentsSection (desktop)', () => {
  it('lists both CLIs and enables Update only where npm has a newer one', async () => {
    render(<AgentsSection />);
    expect(await screen.findByText('0.163.0 · 0.164.0 available')).toBeTruthy();
    expect(screen.getByText('1.0.0 · up to date')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Update Claude Code' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Update Codex' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('starts the update with one click and shows it running', async () => {
    render(<AgentsSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Update Codex' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/cli-versions/codex/update', { method: 'POST' }));
    expect(await screen.findByText('Updating from 0.163.0…')).toBeTruthy();
    // One at a time: the other CLI's button says why it waits.
    expect(screen.getByRole('button', { name: 'Update Claude Code' }).getAttribute('title')).toMatch(/Codex is updating/);
  });

  it('asks npm again on Check again', async () => {
    render(<AgentsSection />);
    await screen.findByText('1.0.0 · up to date');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/api/cli-versions?refresh=1', expect.anything()));
  });
});

const CLI = { state: 'logged-in', method: 'claude.ai', detail: null, checkedAt: 1 };

describe('AgentsSection accounts', () => {
  afterEach(() => useSessionStore.setState({ sessions: new Map(), selectedSessionId: null }));

  it('shows the accounts, starts a switch, and opens a session of another account', async () => {
    const posts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') posts.push(url);
      const data = url.includes('/accounts') ? { host: 'mbp', clis: [{ ...CLI, cli: 'claude', email: 'sam@example.com' }, { ...CLI, cli: 'codex', state: 'missing', email: null }], otherAccountSessions: ['a'] }
        : url.endsWith('/login') ? { cli: 'claude', terminalId: 't9' }
          : { cli: 'claude', state: 'open', url: 'https://claude.ai/x', code: null, takesCode: true, problem: null };
      return new Response(JSON.stringify({ success: true, data }), { status: 200 });
    }));
    useSessionStore.setState({ sessions: new Map([['a', { sessionId: 'a', title: 'Rate limiter', status: 'waiting' } as Session]]) });
    useUiStore.setState({ activeModal: 'settings' });
    render(<AgentsSection />);
    expect(await screen.findByText('Signed in as sam@example.com')).toBeInTheDocument();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Codex/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Switch Claude Code' }));
    expect(await screen.findByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute('href', 'https://claude.ai/x');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(posts).toEqual(['/api/cli-auth/claude/login', '/api/cli-auth/logins/t9/cancel']));
    fireEvent.click(screen.getByRole('button', { name: 'Open Rate limiter' }));
    expect(useSessionStore.getState().selectedSessionId).toBe('a');
    expect(useUiStore.getState().activeModal).toBeNull();
  });

  it('puts a CLI’s account and version in one row, with both buttons', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes('/cli-auth/accounts')) return json(200, { success: true, data: { host: 'mbp', clis: [{ ...CLI, cli: 'claude', email: 'sam@example.com' }], otherAccountSessions: [] } });
      if (url.includes('/cli-versions')) return json(200, { success: true, data: [info('claude', { latest: '1.1.0', updateAvailable: true })] });
      return json(200, { enabled: true });
    }));
    render(<AgentsSection />);
    const row = (await screen.findByText('Signed in as sam@example.com')).closest('li')!;
    await waitFor(() => expect(row).toHaveTextContent('1.0.0 · 1.1.0 available'));
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Switch', 'Update']);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(await screen.findByRole('checkbox', { name: /Restart idle sessions after a Claude Code update/ })).toBeChecked();
  });
});

describe('AgentClisSection (phone)', () => {
  it('confirms before updating, and only offers a CLI that has an update', async () => {
    render(<AgentClisSection />);
    const codex = await screen.findByRole('button', { name: /Update Codex/ });
    expect(screen.queryByRole('button', { name: /Update Claude Code/ })).toBeNull();
    fireEvent.click(codex);
    expect(await screen.findByText('Update Codex on your Mac?')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/cli-versions/codex/update', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/cli-versions/codex/update', { method: 'POST' }));
  });
});
