import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AccountsPage from './AccountsPage';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
import type { CliAccount, CliLoginProgress } from '@/types/cliAuth';

const account = (over: Partial<CliAccount> = {}): CliAccount => ({ cli: 'claude', state: 'logged-in', method: 'claude.ai', detail: null, checkedAt: 1, email: 'sam@example.com', ...over });
const CLAUDE_WAITS: CliLoginProgress = { cli: 'claude', state: 'open', url: 'https://claude.ai/oauth/authorize?z', code: null, takesCode: true, problem: null };

let clis: CliAccount[];
let others: string[];
let progress: CliLoginProgress;
let codeReply: { status: number; error?: string };
let posts: { url: string; body: unknown }[];

beforeEach(() => {
  clis = [account(), account({ cli: 'codex', method: 'ChatGPT' })];
  others = [];
  progress = CLAUDE_WAITS;
  codeReply = { status: 200 };
  posts = [];
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ success: status < 400, data }), { status });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (url.includes('/accounts')) return reply({ host: 'mbp', clis, otherAccountSessions: others });
    if (url.endsWith('/code')) return new Response(JSON.stringify({ error: codeReply.error }), { status: codeReply.status });
    if (url.endsWith('/login')) return reply({ cli: 'claude', terminalId: 'term-9' }, 201);
    if (url.includes('/logins/term-9')) return reply(progress);
    return reply(null, 404);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); useSessionStore.setState({ sessions: new Map() }); });

const switchClaude = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Switch Claude Code' })); };

describe('AccountsPage', () => {
  it('names who each CLI is signed in as', async () => {
    clis = [account(), account({ cli: 'codex', email: null, state: 'logged-out', method: null })];
    render(<AccountsPage />);
    expect(await screen.findByText('sam@example.com')).toBeInTheDocument();
    expect(screen.getByText('Signed in on your Mac')).toBeInTheDocument();
    expect(screen.getByText('Signed out')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in Codex' })).toBeInTheDocument();
  });

  it('switches: opens the page here, takes its code, then shows the new account', async () => {
    render(<AccountsPage />);
    await switchClaude();
    const link = await screen.findByRole('link', { name: 'Open the sign-in page' });
    expect(link).toHaveAttribute('href', CLAUDE_WAITS.url);
    expect(link).toHaveAttribute('target', '_blank');
    fireEvent.change(screen.getByLabelText('Code from the sign-in page'), { target: { value: ' abc#def ' } });
    clis = [account({ email: 'alex@example.com' })];
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(posts).toContainEqual({ url: '/api/cli-auth/logins/term-9/code', body: { code: 'abc#def' } }));
    progress = { ...CLAUDE_WAITS, state: 'finished', url: null, takesCode: false };
    expect(await screen.findByText('alex@example.com', undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByTestId('login-claude')).toBeNull();
  });

  it('keeps the code when it is refused, and says why', async () => {
    codeReply = { status: 400, error: 'That doesn’t look like the full code. Copy all of it.' };
    render(<AccountsPage />);
    await switchClaude();
    const field = await screen.findByLabelText('Code from the sign-in page');
    fireEvent.change(field, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('full code');
    expect(field).toHaveValue('abc');
  });

  it('shows Codex’s code to enter on its page', async () => {
    progress = { cli: 'codex', state: 'open', url: 'https://auth.openai.com/codex/device', code: 'ABCD-EFGHJ', takesCode: false, problem: null };
    render(<AccountsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Switch Codex' }));
    expect(await screen.findByTestId('device-code')).toHaveTextContent('ABCD-EFGHJ');
    expect(screen.queryByLabelText('Code from the sign-in page')).toBeNull();
  });

  it('closes the login on Cancel, and offers another try when it stopped', async () => {
    progress = { ...CLAUDE_WAITS, state: 'stopped', takesCode: false };
    render(<AccountsPage />);
    await switchClaude();
    expect(await screen.findByRole('button', { name: 'Start again' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(posts.map((p) => p.url)).toContain('/api/cli-auth/logins/term-9/cancel'));
    await waitFor(() => expect(screen.queryByTestId('login-claude')).toBeNull());
  });

  it('lists the sessions of another account, and opens one’s chat', async () => {
    const push = vi.spyOn(usePhoneNavStore.getState(), 'push');
    const s = (id: string, over: Partial<Session> = {}) => [id, { sessionId: id, title: `Session ${id}`, status: 'waiting', projectName: 'p', ...over } as Session] as const;
    useSessionStore.setState({ sessions: new Map([s('a'), s('b', { terminalQuestion: { id: 'q', title: 'Which account?', options: [{ label: 'Mine' }], canClose: true, raisedAt: 1 } }), s('c')]) });
    others = ['a', 'b', 'gone'];
    render(<AccountsPage />);
    const group = await screen.findByRole('region', { name: '2 open sessions use another account' });
    expect(within(group).getByText('Asks before it sends anything')).toBeInTheDocument();
    expect(within(group).queryByText('Session c')).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Choose: Session b' }));
    expect(push).toHaveBeenCalledWith('/sessions/b/chat');
    expect(within(group).getByRole('button', { name: 'Open: Session a' })).toBeInTheDocument();
  });

  it('says so when the Mac doesn’t answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    render(<AccountsPage />);
    expect(await screen.findByText('Couldn’t read the accounts')).toBeInTheDocument();
  });
});
