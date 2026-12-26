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

/** List and Card in the left rail (Dec 27 2026), and the phone's quiet-session split, which the rail's Chips look used before. */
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
    selectedRoomIds: new Set(), cardDisplayMode: 'list',
  });
});
afterEach(() => {
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set(), cardDisplayMode: 'card' });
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

describe('SessionSwitcher — List in the rail', () => {
  const card = (frame: HTMLElement, name: string) => within(frame).getByText(name).closest('button') as HTMLElement;

  it('draws every session as a one-line row: no status words, quiet ones are not chips', () => {
    const { frame } = renderRail([cur, working, idle, done]);
    const rows = [...frame.querySelectorAll('button[data-status]')];
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.className.includes('railRow') && !r.querySelector('[class*="railSummary"]'))).toBe(true);
    expect(within(card(frame, 'Working one')).getByRole('img', { name: 'Working' })).toBeInTheDocument();
  });

  it('puts number, mark, name, queue, time on the line, in that order', () => {
    useQueueStore.setState({ queues: new Map([['i', [{ id: 'q1', text: 'next' }]]]) } as never);
    const { frame } = renderRail([cur, makeSession({ sessionId: 'i', title: 'Idle one', cliSource: 'codex', lastActivityAt: Date.now() } as Partial<Session>)]);
    const line = card(frame, 'Idle one').querySelector('[class*="railHead"]') as HTMLElement;
    const kinds = [...line.children].map((c) => ['sessionTabIndex', 'sessionTabCli', 'sessionTabTitle', 'sessionTabQueueBadge', 'railTime'].find((k) => c.className.includes(k)));
    expect(kinds).toEqual(['sessionTabIndex', 'sessionTabCli', 'sessionTabTitle', 'sessionTabQueueBadge', 'railTime']);
  });

  it('keeps the words of a usage limit and of an error, on a second line', () => {
    const limit = makeSession({ sessionId: 'l', title: 'Limited', status: 'waiting', interruption: { kind: 'usage_limit', line: 'You’ve hit your limit · resets 1:30pm', detectedAt: 1 } } as Partial<Session>);
    const fault = makeSession({ sessionId: 'f', title: 'Faulted', status: 'waiting', interruption: { kind: 'network', line: 'x', detectedAt: 1 } } as Partial<Session>);
    const { frame } = renderRail([cur, limit, fault], [room({ id: 'pay', name: 'Payments', sessionIds: ['cur', 'l', 'f'] })]);
    expect(card(frame, 'Limited').querySelector('[class*="railSummary"]')?.textContent).toBe('Limit reached · resets 1:30pm');
    expect(card(frame, 'Faulted').querySelector('[class*="railSummary"]')?.textContent).toBe('Stopped: network');
  });

  it('a row opens its session, and its Kill asks first', () => {
    const { frame, onSwitch } = renderRail([cur, idle]);
    fireEvent.click(card(frame, 'Idle one'));
    expect(onSwitch).toHaveBeenCalledWith('i');
    fireEvent.click(frame.querySelector('[data-testid="session-tab-kill"][data-session-id="i"]') as HTMLElement);
    expect(useUiStore.getState().activeModal).toBe(SESSION_KILL_MODAL_ID);
    expect(useUiStore.getState().sessionKillTargetId).toBe('i');
  });

  it('Card draws two lines: the name, then the rest', () => {
    useUiStore.setState({ cardDisplayMode: 'card' });
    const { frame } = renderRail([cur, idle]);
    const c = card(frame, 'Idle one');
    expect(c.className).toContain('railCard');
    expect(c.querySelector('[class*="railHead"]')?.textContent).toBe('Idle one');
    expect(c.querySelector('[class*="railStatus"]')?.textContent).toBe('Idle');
  });

  it('puts the sessions in no room under a "No room" heading that folds to a count', () => {
    useUiStore.setState({ frameGroupFolds: new Set() });
    const { getByRole } = renderRail([cur, makeSession({ sessionId: 'x', title: 'Stray' })]);
    const group = getByRole('group', { name: 'No room' });
    expect(within(group).getByText('Stray')).toBeInTheDocument();
    fireEvent.click(within(group).getByRole('button', { name: 'Collapse No room' }));
    expect(within(group).queryByText('Stray')).toBeNull();
    expect(group.textContent).toBe('No room1');
    useUiStore.setState({ frameGroupFolds: new Set() });
  });

  it('the top strip draws cards whatever the rail is set to, and no "No room" heading', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container, queryByRole } = renderRail([cur, idle, makeSession({ sessionId: 'x', title: 'Stray' })]);
    expect(container.querySelector('[class*="railRow"], [class*="railCard"]')).toBeNull();
    expect(queryByRole('group', { name: 'No room' })).toBeNull();
  });
});
