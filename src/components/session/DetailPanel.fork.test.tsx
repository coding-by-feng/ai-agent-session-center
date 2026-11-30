// DetailPanel.fork.test.tsx — the terminal toolbar's Fork button says why a fork was refused.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import DetailPanel from './DetailPanel';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/ui/ToastContainer', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/ToastContainer')>('@/components/ui/ToastContainer');
  return { ...actual, showToast: toast.showToast };
});
vi.mock('@/components/terminal/TerminalContainer', () => ({
  default: ({ onFork }: { onFork?: () => void }) => (onFork ? <button aria-label="Fork" onClick={onFork}>fork</button> : null),
}));
vi.mock('@/components/ui/ResizablePanel', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/lib/robot3DGeometry', () => ({ PALETTE: ['#00f0ff'] }));
vi.mock('@/lib/robot3DModels', () => ({ getModelLabel: (t: string) => t }));
vi.mock('@/lib/robotStateMap', () => ({ sessionStatusToRobotState: (s: string) => s }));
vi.mock('./DetailTabs', () => ({ default: ({ terminalContent }: Record<string, React.ReactNode>) => <div>{terminalContent}</div> }));
vi.mock('./ConversationView', () => ({ default: () => null }));
vi.mock('./AiPopupHistory', () => ({ default: () => null }));
vi.mock('./NotesTab', () => ({ default: () => null }));

const session: Session = {
  sessionId: 'sess-1', status: 'idle', animationState: 'Idle', emote: null,
  projectName: 'agent-manager', projectPath: '/tmp/agent-manager', title: 'Release notes',
  source: 'ssh', model: 'opus', startedAt: 1, lastActivityAt: 1, endedAt: null,
  currentPrompt: '', promptHistory: [], toolUsage: {}, totalToolCalls: 0, toolLog: [], responseLog: [],
  events: [], pendingTool: null, waitingDetail: null, subagentCount: 0, terminalId: 'term-1',
  cachedPid: null, archived: 0, queueCount: 0,
};

beforeEach(() => {
  toast.showToast.mockReset();
  useSessionStore.setState({ sessions: new Map([[session.sessionId, session]]), selectedSessionId: session.sessionId });
});
afterEach(() => vi.unstubAllGlobals());

describe('DetailPanel — Fork', () => {
  it('shows the reason when the fork is refused', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'not known yet' }) }));
    render(<DetailPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Fork' }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith('not known yet', 'error'));
  });

  it('says so when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => String(url).endsWith('/fork') ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, json: async () => ({}) })));
    render(<DetailPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Fork' }));
    await waitFor(() => expect(toast.showToast).toHaveBeenCalledWith("Network error: couldn't fork the session", 'error'));
  });

  it('stays quiet when the fork opens', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, terminalId: 'term-2' }) }));
    render(<DetailPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Fork' }));
    await waitFor(() => expect(useSessionStore.getState().selectedSessionId).toBe('term-2'));
    expect(toast.showToast).not.toHaveBeenCalled();
  });
});
