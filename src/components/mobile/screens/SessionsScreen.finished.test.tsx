// The phone's Finished group (By room, Jan 2 2027): the Mac's record of finishes nobody has seen, as in the desktop rail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/sessionLaunch', () => ({ launchSession: vi.fn() }));

import SessionsScreen from './SessionsScreen';
import { resetSessionReadsForTest } from '@/lib/chat/sessionReads';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { usePhoneListViewStore } from '@/stores/phoneListViewStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useWsStore } from '@/stores/wsStore';
import type { Session } from '@/types';
import type { NotificationRecord } from '@/types/notification';

const session = (sessionId: string, title: string, status: string) => ({
  sessionId, title, status, projectName: 'p', projectPath: '/p', cliSource: 'claude', lastActivityAt: Date.now() - 1000, startedAt: 1,
  terminalId: `t-${sessionId}`, source: 'ssh', events: [], promptHistory: [], toolLog: [], responseLog: [],
}) as unknown as Session;
const finish = (sessionId: string, raisedAt: number) => ({
  id: sessionId, key: `|${sessionId}|finished`, kind: 'finished', sessionId, computerId: null, raisedAt, endedAt: null, dismissedAt: null,
}) as unknown as NotificationRecord;
const names = (el: HTMLElement) => within(el).getAllByTestId(/^session-row-/).map((r) => r.getAttribute('data-testid')!.replace('session-row-', ''));
const group = () => screen.queryByTestId('room-group-finished');

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  localStorage.clear();
  localStorage.setItem('aasc.phoneSessionsGroup', 'room');
  resetSessionReadsForTest();
  usePhoneListViewStore.setState({ look: 'card', arranging: false });
  useAgendaStore.setState({ loaded: true, loading: false });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  useUiStore.setState({ finishedRoomCollapsed: false, recentRoomCollapsed: false, selectedRoomIds: new Set(), selectedProjectKeys: new Set() });
  useSessionStore.setState({ sessions: new Map([session('a', 'Docs', 'waiting'), session('b', 'Tests', 'idle'), session('c', 'Busy', 'working')].map((s) => [s.sessionId, s])), selectedSessionId: null });
  useRoomStore.setState({ rooms: [{ id: 'r', name: 'Site', sessionIds: ['a', 'b', 'c'], collapsed: false, createdAt: 0 }] as unknown as Room[] });
  useAttentionStore.setState({ records: [finish('a', 2), finish('b', 1)] });
});
afterEach(() => { vi.unstubAllGlobals(); useAttentionStore.setState({ records: [] }); });

describe('the Finished group on the phone', () => {
  it('follows Active now, newest finish first, and each says it is ready for review, an idle one too', () => {
    render(<SessionsScreen />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Active now · 1', 'Finished · 2', 'Site · 3']);
    expect(names(group()!)).toEqual(['a', 'b']);
    expect(within(group()!).getByTestId('session-row-b').textContent).toContain('Ready for review');
  });

  it('is not a room: no grip and no menu of its own', () => {
    render(<SessionsScreen />);
    expect(within(group()!).queryByTestId(/^room-grip-/)).toBeNull();
    expect(within(group()!).queryByRole('button', { name: /^Actions for the room/ })).toBeNull();
  });

  it('folds, on this device', async () => {
    render(<SessionsScreen />);
    await userEvent.click(screen.getByRole('button', { name: /^Finished, 2 sessions/ }));
    expect(within(group()!).queryByTestId('session-row-a')).toBeNull();
    expect(useUiStore.getState().finishedRoomCollapsed).toBe(true);
  });

  it('By status files an idle finish under Finished too, not under Idle', () => {
    localStorage.setItem('aasc.phoneSessionsGroup', 'status');
    render(<SessionsScreen />);
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.some((h) => /Finished.*2/.test(h ?? ''))).toBe(true);
    expect(group()).toBeNull();
  });

  it('counts an idle finish in ✓✓ too, and that empties the group', async () => {
    render(<SessionsScreen />);
    await userEvent.click(screen.getByTestId('stop-flashing'));
    expect(group()).toBeNull();
  });

  it('goes once every finish was seen, here or elsewhere', () => {
    render(<SessionsScreen />);
    act(() => useAttentionStore.setState({ records: [] }));
    expect(group()).toBeNull();
  });
});
