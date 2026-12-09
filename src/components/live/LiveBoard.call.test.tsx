// The LIVE card's 📞 (Dec 9 2026): the terminal toolbar's call, on the card, for sessions that can be called; the ☠
// stays beside it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Session } from '@/types';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/voice/desktopCall', async (orig) => ({
  ...(await orig<typeof import('@/lib/voice/desktopCall')>()),
  pageCanCall: vi.fn(() => true),
}));

import LiveBoard from './LiveBoard';
import { boardSessions } from '@/lib/liveBoard';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore } from '@/stores/roomStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useVoiceCallStore } from '@/stores/voiceCallStore';

const s = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, projectName: 'p', status: 'idle', lastActivityAt: 1, events: [], promptHistory: [], ...over }) as unknown as Session;

const start = vi.fn(async () => {});
const end = vi.fn();

function renderBoard(list: Session[]) {
  useSessionStore.setState({ sessions: new Map(list.map((x) => [x.sessionId, x])), selectedSessionId: null });
  return render(<LiveBoard sessions={boardSessions(list)} />);
}

beforeEach(() => {
  start.mockClear();
  end.mockClear();
  useUiStore.setState({ detailPanelMinimized: false, liveHintDismissed: true, activeModal: null, liveBoardSort: 'status' });
  useSettingsStore.setState({ scene3dEnabled: false } as never);
  useWsStore.setState({ snapshotReceived: true });
  useRoomStore.setState({ rooms: [] });
  useFirstRunGuideStore.setState({ closed: true, done: new Set() });
  useVoiceCallStore.setState({ phase: 'idle', target: null, start, end });
});
afterEach(() => useVoiceCallStore.setState({ phase: 'idle', target: null }));

describe('LiveBoard — the card 📞', () => {
  it('a running Claude or Codex session gets a 📞 before its ☠; one with no terminal gets none', () => {
    renderBoard([
      s('kts', { terminalId: 'term-1', cliSource: 'claude' } as Partial<Session>),
      s('gone', { terminalId: null } as Partial<Session>),
    ]);
    const callable = screen.getByRole('button', { name: 'Call this session kts' });
    const kill = screen.getByRole('button', { name: /Kill.* kts$/ });
    expect(callable.compareDocumentPosition(kill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Call this session gone' })).toBeNull();
    expect(callable.closest('li')).toHaveAttribute('data-callable');
  });

  it('starts a call with that session, without opening its card; pressed while live, and ends it', () => {
    const { rerender } = renderBoard([s('kts', { terminalId: 'term-1', cliSource: 'claude' } as Partial<Session>)]);
    fireEvent.click(screen.getByRole('button', { name: 'Call this session kts' }));
    expect(start).toHaveBeenCalledWith({ sessionId: 'kts', title: 'kts' });
    expect(useSessionStore.getState().selectedSessionId).toBeNull();
    useVoiceCallStore.setState({ phase: 'live', target: { sessionId: 'kts', title: 'kts' } });
    rerender(<LiveBoard sessions={boardSessions([...useSessionStore.getState().sessions.values()])} />);
    const live = screen.getByRole('button', { name: 'End call kts' });
    expect(live).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(live);
    expect(end).toHaveBeenCalled();
  });
});
