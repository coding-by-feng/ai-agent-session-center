import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, within } from '@testing-library/react';

import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore, SESSION_KILL_MODAL_ID } from '@/stores/uiStore';
import { useQueueStore } from '@/stores/queueStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { splitQuiet, isQuietSession } from '@/lib/centralChips';

// As SessionSwitcher.test.tsx: no fetches from the disk chip or the known-projects menu.
const { KNOWN_PROJECTS } = vi.hoisted(() => ({ KNOWN_PROJECTS: [] as string[] }));
vi.mock('./DiskChip', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => KNOWN_PROJECTS }));

/** Chips mode (Dec 23 2026): in the left rail a frame's quiet sessions sit after its cards as one row of chips. */
const makeSession = (over: Partial<Session> = {}): Session => ({
  sessionId: over.sessionId ?? 's1',
  title: over.title ?? 'Session',
  projectName: 'agent-manager',
  projectPath: '/Users/me/agent-manager',
  status: over.status ?? 'idle',
  startedAt: Date.now(),
  lastActivityAt: 0,
  ...over,
} as Session);

const room = (over: Partial<Room>): Room => ({
  id: over.id ?? 'room-a', name: over.name ?? 'Room', sessionIds: over.sessionIds ?? [], collapsed: false, createdAt: 0, ...over,
});

const cur = makeSession({ sessionId: 'cur', title: 'Current' });
const working = makeSession({ sessionId: 'w', title: 'Working one', status: 'working' });
const idle = makeSession({ sessionId: 'i', title: 'Idle one' });
const done = makeSession({ sessionId: 'd', title: 'Done one', status: 'waiting' });
const pay = room({ id: 'pay', name: 'Payments', sessionIds: ['cur', 'w', 'i', 'd'] });

function renderRail(sessions: Session[], rooms: Room[] = [pay]) {
  useRoomStore.setState({ rooms });
  const onSwitch = vi.fn();
  const utils = render(
    <SessionSwitcher currentSession={sessions[0]} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />,
  );
  const frame = utils.container.querySelector('[class*="sessionTabRoomGroup"][title="Payments"]') as HTMLElement;
  return { ...utils, onSwitch, frame };
}

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: new Map() } as never);
  useQueueStore.setState({ queues: new Map() } as never);
  useUiStore.setState({
    activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false, navRailCollapsed: false,
    selectedRoomIds: new Set(), cardDisplayMode: 'chips',
  });
});
afterEach(() => {
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set(), cardDisplayMode: 'compact' });
});

describe('isQuietSession / splitQuiet', () => {
  const ctx = { currentId: 'cur', attentionIds: new Set<string>() };

  it('a chip is idle or done, seen, not open, with nothing running, owed or queued', () => {
    expect(isQuietSession(idle, ctx)).toBe(true);
    expect(isQuietSession(done, ctx)).toBe(true);
    expect(isQuietSession(cur, ctx)).toBe(false);
    expect(isQuietSession(working, ctx)).toBe(false);
    expect(isQuietSession(makeSession({ status: 'approval' }), ctx)).toBe(false);
    expect(isQuietSession(done, { ...ctx, attentionIds: new Set(['d']) })).toBe(false);
    expect(isQuietSession(idle, { ...ctx, queuedIds: new Set(['i']) })).toBe(false);
    expect(isQuietSession(makeSession({ status: 'waiting', backgroundTaskCount: 2, backgroundTasks: { at: Date.now() } } as Partial<Session>), ctx)).toBe(false);
    expect(isQuietSession(makeSession({ interruption: { kind: 'network' } } as Partial<Session>), ctx)).toBe(false);
  });

  it('keeps the frame order on both sides: cards first, then chips', () => {
    const split = splitQuiet([idle, cur, done, working], ctx);
    expect(split.cards.map((s) => s.sessionId)).toEqual(['cur', 'w']);
    expect(split.chips.map((s) => s.sessionId)).toEqual(['i', 'd']);
  });
});

describe('SessionSwitcher — Chips mode in the rail', () => {
  it('shows the open and working sessions as cards and the quiet ones as one chip row after them', () => {
    const { frame } = renderRail([cur, working, idle, done]);
    const row = within(frame).getByTestId('session-chip-row');
    expect(within(row).getByRole('button', { name: /Idle one/ })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /Done one/ })).toBeInTheDocument();
    expect(within(row).queryByText('Working one')).toBeNull();
    expect(within(row).queryByText('Current')).toBeNull();
    // The chip row comes after the frame's cards.
    const working1 = within(frame).getByText('Working one');
    expect(working1.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a click on a chip opens its session', () => {
    const { frame, onSwitch } = renderRail([cur, idle]);
    fireEvent.click(within(within(frame).getByTestId('session-chip-row')).getByRole('button', { name: /Idle one/ }));
    expect(onSwitch).toHaveBeenCalledWith('i');
  });

  it('a chip drags into another room like a card', () => {
    const { frame } = renderRail([cur, idle]);
    const chip = within(within(frame).getByTestId('session-chip-row')).getByRole('button', { name: /Idle one/ });
    expect(chip).toHaveAttribute('draggable', 'true');
    const setData = vi.fn();
    fireEvent.dragStart(chip, { dataTransfer: { setData, effectAllowed: 'none' } });
    expect(setData).toHaveBeenCalled();
  });

  it('Kill on a chip opens the same confirm as a card\'s', () => {
    const { frame } = renderRail([cur, idle]);
    fireEvent.click(within(frame).getByTestId('session-chip-kill'));
    expect(useUiStore.getState().activeModal).toBe(SESSION_KILL_MODAL_ID);
    expect(useUiStore.getState().sessionKillTargetId).toBe('i');
  });

  it('a session with queued prompts stays a card', () => {
    useQueueStore.setState({ queues: new Map([['i', [{ id: 'q1', text: 'next' }]]]) } as never);
    const { frame } = renderRail([cur, idle]);
    expect(within(frame).queryByTestId('session-chip-row')).toBeNull();
    expect(within(frame).getByText('Idle one')).toBeInTheDocument();
  });

  it('Compact and Detailed keep every session a card', () => {
    useUiStore.setState({ cardDisplayMode: 'compact' });
    const { frame, unmount } = renderRail([cur, idle, done]);
    expect(within(frame).queryByTestId('session-chip-row')).toBeNull();
    unmount();
    useUiStore.setState({ cardDisplayMode: 'detailed' });
    expect(within(renderRail([cur, idle, done]).frame).queryByTestId('session-chip-row')).toBeNull();
  });

  it('the top strip never shows chips', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderRail([cur, idle, done]);
    expect(container.querySelector('[data-testid="session-chip-row"]')).toBeNull();
  });

  it('the View menu has a Chips choice beside Compact and Detailed', () => {
    useUiStore.setState({ cardDisplayMode: 'compact' });
    const { getByRole, getAllByRole } = renderRail([cur, idle]);
    fireEvent.click(getAllByRole('button', { name: /^View/ })[0]);
    const chips = getByRole('menuitemradio', { name: 'Chips' });
    fireEvent.click(chips);
    expect(useUiStore.getState().cardDisplayMode).toBe('chips');
  });
});
