// DetailPanel.makeCentral.test.tsx — "Make Global Central" from the panel: who is offered it, that it always asks, what
// it sends and what the person sees.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

import DetailPanel from './DetailPanel';
import { useSessionStore } from '@/stores/sessionStore';
import { useMcpStore } from '@/stores/mcpStore';
import type { Session } from '@/types';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/ui/ToastContainer', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/ToastContainer')>('@/components/ui/ToastContainer');
  return { ...actual, showToast: toast.showToast };
});

// The real terminal needs a PTY and xterm; the panel only hands it callbacks.
vi.mock('@/components/terminal/TerminalContainer', () => ({
  default: ({ onRestart, onMakeGlobalCentral }: { onRestart?: () => void; onMakeGlobalCentral?: () => void }) => (
    <div data-testid="terminal">
      {onRestart && <button onClick={onRestart}>Restart session</button>}
      {onMakeGlobalCentral && <button onClick={onMakeGlobalCentral}>Make Global Central</button>}
    </div>
  ),
}));

vi.mock('@/components/ui/ResizablePanel', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('./DetailTabs', () => ({
  default: ({ terminalContent }: Record<string, React.ReactNode>) => <div>{terminalContent}</div>,
}));
vi.mock('./ConversationView', () => ({ default: () => null }));
vi.mock('./AiPopupHistory', () => ({ default: () => null }));
vi.mock('./NotesTab', () => ({ default: () => null }));

function session(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 'sess-1', status: 'idle', animationState: 'Idle', emote: null,
    projectName: 'agent-manager', projectPath: '/tmp/agent-manager', title: 'Release notes',
    source: 'ssh', model: 'opus', cliSource: 'claude', startedAt: Date.now(), lastActivityAt: Date.now(), endedAt: null,
    currentPrompt: '', promptHistory: [], toolUsage: {}, totalToolCalls: 0, toolLog: [], responseLog: [],
    events: [], pendingTool: null, waitingDetail: null, subagentCount: 0, terminalId: 'term-1',
    cachedPid: null, archived: 0, queueCount: 0,
    ...overrides,
  };
}

function open(s: Session): void {
  useSessionStore.setState({ sessions: new Map([[s.sessionId, s]]), selectedSessionId: s.sessionId });
}

const button = () => screen.queryByRole('button', { name: 'Make Global Central' });
const calls = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes('make-global-central'));
const answer = (ok: boolean, body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 409, json: async () => body }));

beforeEach(() => {
  toast.showToast.mockReset();
  useMcpStore.setState({ available: true });
  answer(true, { ok: true, terminalId: 'term-2', central: { name: 'Release notes 2' } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DetailPanel — Make Global Central', () => {
  it.each([
    ['a Claude session', {}, true],
    ['a Codex session', { cliSource: 'codex' }, true],
    ['a fork: the server knows whether it has its own conversation', { isFork: true, originSessionId: 'o' }, true],
    ['a session that is a central', { central: { centralId: 'c', kind: 'global', scopeRef: null } }, false],
    ['a popup', { isFloating: true }, false],
    ['a session outside AASC', { source: 'hook' }, false],
    ['a session with no terminal', { terminalId: null }, false],
    ['an agent that cannot be one', { cliSource: 'antigravity' }, false],
    ['a remote session', { sshConfig: { host: 'build.example.com' } }, false],
  ] as const)('%s', (_name, overrides, offered) => {
    open(session(overrides as Partial<Session>));
    render(<DetailPanel />);
    expect(button() !== null).toBe(offered);
  });

  it.each([[false], [null]])('is not offered in a window that may not start a central (%s)', (available) => {
    useMcpStore.setState({ available });
    open(session());
    render(<DetailPanel />);
    expect(button()).toBeNull();
  });

  it('a fork that became a central can be restarted', () => {
    open(session({ isFork: true, central: { centralId: 'c', kind: 'global', scopeRef: null } }));
    render(<DetailPanel />);
    expect(screen.queryByRole('button', { name: 'Restart session' })).not.toBeNull();
  });

  it('always asks, saying what it will reach, and does nothing on no', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open(session());
    render(<DetailPanel />);
    fireEvent.click(button()!);
    expect(String(confirm.mock.calls[0][0])).toMatch(/Release notes[\s\S]*every session[\s\S]*same conversation/);
    expect(String(confirm.mock.calls[0][0])).not.toMatch(/current turn is stopped/);
    await act(async () => { await Promise.resolve(); });
    expect(calls()).toHaveLength(0);
  });

  it('says so when a turn would be stopped', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open(session({ status: 'working' }));
    render(<DetailPanel />);
    fireEvent.click(button()!);
    expect(String(confirm.mock.calls[0][0])).toMatch(/current turn is stopped/);
  });

  it('says that a shared session stops being shared, and only then', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open(session({ remoteVisible: true }));
    const { unmount } = render(<DetailPanel />);
    fireEvent.click(button()!);
    unmount();
    open(session());
    render(<DetailPanel />);
    fireEvent.click(button()!);
    expect(confirm.mock.calls.map((c) => /stops being shared/.test(String(c[0])))).toEqual([true, false]);
  });

  it('asks the server and names the central it became', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    open(session());
    render(<DetailPanel />);
    fireEvent.click(button()!);
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('★ Release notes 2 is now a Global central', 'success'));
    expect(calls()).toEqual([['/api/sessions/sess-1/make-global-central', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
    }]]);
  });

  it('shows the reason when the server refuses', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    answer(false, { ok: false, error: 'conversation was not found' });
    open(session());
    render(<DetailPanel />);
    fireEvent.click(button()!);
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('Release notes: conversation was not found', 'error'));
  });
});
