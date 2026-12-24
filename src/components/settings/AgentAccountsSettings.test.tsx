import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AgentAccountsSettings from './AgentAccountsSettings';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';

const CLI = { state: 'logged-in', method: 'claude.ai', detail: null, checkedAt: 1 };
afterEach(() => { vi.unstubAllGlobals(); useSessionStore.setState({ sessions: new Map(), selectedSessionId: null }); });

describe('AgentAccountsSettings', () => {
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
    render(<AgentAccountsSettings />);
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
});
