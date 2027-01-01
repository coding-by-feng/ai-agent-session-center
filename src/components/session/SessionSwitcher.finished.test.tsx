// The rail's built-in Finished room (Jan 2 2027, lib/finishedRoom.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SessionSwitcher from './SessionSwitcher';
import { useAttentionStore } from '@/stores/attentionStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';
import type { NotificationRecord } from '@/types/notification';

const session = (sessionId: string, title: string, over: Partial<Session> = {}) => ({
  sessionId, title, status: 'waiting', projectName: 'p', projectPath: '/p', startedAt: 1, lastActivityAt: 1, events: [], promptHistory: [], ...over,
}) as unknown as Session;
const finish = (sessionId: string, raisedAt: number) => ({
  id: sessionId, key: `|${sessionId}|finished`, kind: 'finished', sessionId, computerId: null, raisedAt, endedAt: null, dismissedAt: null,
}) as unknown as NotificationRecord;

const sessions = [session('open', 'Open one', { status: 'idle' }), session('docs', 'Docs'), session('tests', 'Tests', { status: 'idle' }), session('busy', 'Busy', { status: 'working' })];
const rooms = [{ id: 'r', name: 'Site', sessionIds: sessions.map((s) => s.sessionId), collapsed: false, createdAt: 0 }] as unknown as Room[];
const frame = () => document.querySelector('[class*="finishedRoomGroup"]') as HTMLElement | null;
const titles = (el: HTMLElement) => [...el.querySelectorAll('[class*="sessionTabTitle"]')].map((t) => t.textContent);

function show(onSwitch = vi.fn()) {
  render(<SessionSwitcher currentSession={sessions[0]} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />);
  return onSwitch;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  useRoomStore.setState({ rooms });
  useAttentionStore.setState({ records: [finish('docs', 2), finish('tests', 1), finish('open', 3)] });
  useUiStore.setState({ sessionSortMode: 'room', navPosition: 'left', maximized: false, navRailCollapsed: false, selectedRoomIds: new Set(), finishedRoomCollapsed: false, recentRoomCollapsed: false, callFocusOpen: false });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAttentionStore.setState({ records: [] });
  useRemoteViewStore.setState({ shown: null });
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({ navPosition: 'top', finishedRoomCollapsed: false });
});

describe('the Finished room in the rail', () => {
  it('sits under Active now: what finished and was not opened since, newest first, each also in its room', () => {
    show();
    expect(titles(frame()!)).toEqual(['Docs', 'Tests']);
    const active = document.querySelector('[class*="recentRoomGroup"]')!;
    expect(active.compareDocumentPosition(frame()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('Docs')).toHaveLength(2);
  });

  it('opens a session from its card', async () => {
    const onSwitch = show();
    await userEvent.click(within(frame()!).getByText('Docs'));
    expect(onSwitch).toHaveBeenCalledWith('docs');
  });

  it('lets one go as soon as any device has seen it, and goes with the last', () => {
    show();
    act(() => useAttentionStore.setState({ records: [finish('tests', 1)] }));
    expect(titles(frame()!)).toEqual(['Tests']);
    act(() => useAttentionStore.setState({ records: [] }));
    expect(frame()).toBeNull();
  });

  it('lists the selected session too while the calls panel or another computer’s session covers it', () => {
    show();
    expect(titles(frame()!)).not.toContain('Open one');
    act(() => useUiStore.setState({ callFocusOpen: true }));
    expect(titles(frame()!)).toEqual(['Open one', 'Docs', 'Tests']);
    act(() => useUiStore.setState({ callFocusOpen: false }));
    expect(titles(frame()!)).not.toContain('Open one');
    act(() => useRemoteViewStore.setState({ shown: { computerId: 'mac-2', sessionId: 'x' } } as never));
    expect(titles(frame()!)).toContain('Open one');
  });

  it('folds to its count and remembers it', async () => {
    show();
    await userEvent.click(within(frame()!).getByRole('button', { name: 'Collapse Finished' }));
    expect(frame()!.textContent).toContain('2');
    expect(titles(frame()!)).toEqual([]);
    expect(localStorage.getItem('finished-room-collapsed')).toBe('1');
  });

  it('steps aside for a search', async () => {
    show();
    await userEvent.type(screen.getByLabelText(/^Search sessions by name/), 'docs');
    expect(frame()).toBeNull();
  });
});
