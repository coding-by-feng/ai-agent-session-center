import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { MemoryRouter } from 'react-router';
import SessionSwitcher from './SessionSwitcher';
import type { PlanUsage, Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore, ROOM_KILL_MODAL_ID, SESSION_KILL_MODAL_ID } from '@/stores/uiStore';
import { KILL_MODAL_ID } from './KillConfirmModal';
import { useQueueStore } from '@/stores/queueStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useMcpStore } from '@/stores/mcpStore';
import { projectColorIndex } from '@/lib/projectGroups';
import { getClientId } from '@/lib/deviceIdentity';
import type { DevicePresence } from '@/types/websocket';
import { readFileSync } from 'node:fs';
import { useCentralFeatureStore, __resetCentralFeatureForTest } from '@/stores/centralFeatureStore';
import { resolve } from 'node:path';
import { useQuickCreateStore } from '@/stores/quickCreateStore';

// The feature switch's answer is known up front, so no test sees its one GET /api/config among the calls it counts.
beforeEach(() => useCentralFeatureStore.setState({ on: true }));
// These suites are about cards: Chips mode (the default since Dec 23 2026) has its own suite, SessionSwitcher.chips.test.tsx.
beforeEach(() => useUiStore.setState({ cardDisplayMode: 'compact' }));

// The strip hosts the panel's recent-directories menu, whose known-projects
// fetch would otherwise resolve outside act() after every test here. One stable
// array: a fresh literal per call re-runs the menu's effect forever.
const { KNOWN_PROJECTS } = vi.hoisted(() => ({ KNOWN_PROJECTS: [] as string[] }));
// The disk chip reads its own route (DiskChip.test.tsx); here it would add fetches the call counts below don't expect.
vi.mock('./DiskChip', () => ({ default: () => null }));
// The rail tag cloud (Dec 24 2026) repeats every room's name as a chip; these tests read room frames by their names.
// Its own tests: RailTagCloud.test.tsx and SessionSwitcher.railTags.test.tsx.
vi.mock('./RailTagCloud', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => KNOWN_PROJECTS }));
const sendProceed = vi.fn<(id: string) => Promise<boolean>>(async () => true);
vi.mock('@/lib/chat/sendProceed', () => ({ sendProceed: (id: string) => sendProceed(id) }));

/**
 * Progress remark — the row below the title exists only once there is something
 * to show, and a click on it edits it. The note icon that opened an empty one left
 * the title row on Dec 15 2026. See SessionHeading.tsx "Progress remark" block.
 */
describe('SessionSwitcher — progress remark', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'AASC Promotion',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'approval',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const renderSwitcher = (session: Session) =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
      />,
    );

  // The real store action, captured before any test swaps it out.
  const realSetSessionRemark = useSessionStore.getState().setSessionRemark;
  let setSessionRemark: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // Swap a fresh mock in per test rather than vi.spyOn(getState(), ...):
    // Zustand's set() copies the action onto a NEW state object, so a spy
    // survives restoreAllMocks() on the old one and leaks calls between tests.
    setSessionRemark = vi.fn();
    useSessionStore.setState({ setSessionRemark } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(() => {
    useSessionStore.setState({ sessions: new Map(), setSessionRemark: realSetSessionRemark } as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders no remark row until there is a remark (bar stays one line)', () => {
    renderSwitcher(makeSession({ remark: undefined }));
    // No placeholder row, and since Dec 15 2026 no note icon either.
    expect(screen.queryByLabelText('Add a session remark')).not.toBeInTheDocument();
    expect(screen.queryByText('+ add remark')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Remark:/)).not.toBeInTheDocument();
  });

  it('opens a focused editor when the note icon is clicked', () => {
    renderSwitcher(makeSession({ remark: 'old' }));
    fireEvent.click(screen.getByLabelText(/^Remark:/));

    const input = screen.getByLabelText('Session remark') as HTMLInputElement;
    expect(input).toBeInTheDocument();
    expect(document.activeElement).toBe(input);
  });

  it('saves the remark on Enter', () => {
    renderSwitcher(makeSession({ remark: 'old' }));

    fireEvent.click(screen.getByLabelText(/^Remark:/));
    const input = screen.getByLabelText('Session remark');
    fireEvent.change(input, { target: { value: 'waiting on design review' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(setSessionRemark).toHaveBeenCalledWith('s1', 'waiting on design review');
    expect(screen.queryByLabelText('Session remark')).not.toBeInTheDocument();
  });

  it('saves the remark on blur (click-away)', () => {
    renderSwitcher(makeSession({ remark: 'old' }));

    fireEvent.click(screen.getByLabelText(/^Remark:/));
    const input = screen.getByLabelText('Session remark');
    fireEvent.change(input, { target: { value: 'blurred note' } });
    fireEvent.blur(input);

    expect(setSessionRemark).toHaveBeenCalledWith('s1', 'blurred note');
  });

  it('discards the draft on Escape', () => {
    renderSwitcher(makeSession({ remark: 'old' }));

    fireEvent.click(screen.getByLabelText(/^Remark:/));
    const input = screen.getByLabelText('Session remark');
    fireEvent.change(input, { target: { value: 'never mind' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(setSessionRemark).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Session remark')).not.toBeInTheDocument();
  });

  it('renders an existing remark as a clickable row below the title', () => {
    renderSwitcher(makeSession({ remark: 'blocked on review' }));
    expect(screen.getByText('blocked on review')).toBeInTheDocument();
  });

  it('seeds the editor with the existing remark when the row is clicked', () => {
    renderSwitcher(makeSession({ remark: 'blocked on review' }));
    fireEvent.click(screen.getByText('blocked on review'));

    expect((screen.getByLabelText('Session remark') as HTMLInputElement).value)
      .toBe('blocked on review');
  });

  it('clears the remark when the editor is emptied and committed', () => {
    renderSwitcher(makeSession({ remark: 'blocked on review' }));

    fireEvent.click(screen.getByText('blocked on review'));
    const input = screen.getByLabelText('Session remark');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // Clearing is a legitimate edit — it must reach the store, not be swallowed
    // by a truthiness guard.
    expect(setSessionRemark).toHaveBeenCalledWith('s1', '');
  });

  it('caps the remark at 200 chars to match the server schema', () => {
    renderSwitcher(makeSession({ remark: 'old' }));
    fireEvent.click(screen.getByLabelText(/^Remark:/));

    expect(screen.getByLabelText('Session remark')).toHaveAttribute('maxlength', '200');
  });

  it('abandons an open editor when the session changes', () => {
    const a = makeSession({ sessionId: 'a', title: 'A', remark: 'old' });
    const b = makeSession({ sessionId: 'b', title: 'B' });
    const { rerender } = render(
      <SessionSwitcher currentSession={a} sessions={new Map([['a', a]])} onSwitch={vi.fn()} />,
    );

    fireEvent.click(screen.getByLabelText(/^Remark:/));
    fireEvent.change(screen.getByLabelText('Session remark'), { target: { value: 'draft for A' } });

    rerender(
      <SessionSwitcher currentSession={b} sessions={new Map([['b', b]])} onSwitch={vi.fn()} />,
    );

    // A's draft must not be sitting in an editor pointed at B.
    expect(screen.queryByLabelText('Session remark')).not.toBeInTheDocument();
  });

});

/**
 * Queue-hint badge — the session tab card shows a cyan list-glyph + count when
 * that session has queued prompts (source: client queueStore). See the
 * `.sessionTabQueueBadge` block in SessionTabCard.tsx.
 */
describe('SessionSwitcher — queue hint badge', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'AASC Promotion',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    // Not mid-turn: a running turn also lists the card in the RECENT frame,
    // and these tests look for one badge on one card.
    status: 'idle',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  // The tab strip shows the *other* sessions (the current one lives in the detail
  // view), so the badge is exercised on a non-current session's card.
  const renderWithCard = (carded: Session) => {
    const current = makeSession({ sessionId: 'cur', title: 'Current' });
    return render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])}
        onSwitch={vi.fn()}
      />,
    );
  };

  const queue = (sessionId: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      sessionId,
      text: `prompt ${i + 1}`,
      position: i,
      createdAt: i + 1,
      type: 'once' as const,
    }));

  beforeEach(() => {
    useUiStore.setState({ navPosition: 'top', maximized: false });
    useQueueStore.setState({ queues: new Map() } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useQueueStore.setState({ queues: new Map() } as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('the CLI mark', () => {
    const cardOf = (title: string) => screen.getAllByText(title)[0].closest('button') as HTMLElement;

    it.each([
      ['claude', 'Claude'],
      ['codex', 'Codex'],
    ])('marks a %s session with its brand icon, named for screen readers', (cliSource, name) => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Same Name', cliSource } as Partial<Session>));
      const mark = within(cardOf('Same Name')).getByRole('img', { name });
      expect(mark.querySelector('svg')).not.toBeNull();
      expect(mark.getAttribute('title')).toBe(name);
    });

    it('knows a session by its model when no hook named the CLI', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Same Name', model: 'gpt-5.5-codex' }));
      expect(within(cardOf('Same Name')).getByRole('img', { name: 'Codex' })).toBeInTheDocument();
    });

    it('comes first in the title row, before the star and the queue chip', () => {
      useQueueStore.getState().setQueue('s2', queue('s2', 2) as never);
      renderWithCard(makeSession({ sessionId: 's2', title: 'Same Name', cliSource: 'claude' } as Partial<Session>));
      const mark = within(cardOf('Same Name')).getByRole('img', { name: 'Claude' });
      expect(mark.parentElement?.firstElementChild).toBe(mark);
    });

    it('draws nothing when the CLI is unknown', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Same Name' }));
      const card = cardOf('Same Name');
      expect(within(card).queryByRole('img', { name: 'Claude' })).toBeNull();
      expect(within(card).queryByRole('img', { name: 'Codex' })).toBeNull();
    });

    it('shows on a detailed card too, where the word badge misses a session known only by its hooks', () => {
      const mode = useUiStore.getState().cardDisplayMode;
      useUiStore.setState({ cardDisplayMode: 'detailed' });
      renderWithCard(makeSession({ sessionId: 's2', title: 'Same Name', cliSource: 'codex' } as Partial<Session>));
      expect(within(cardOf('Same Name')).getByRole('img', { name: 'Codex' })).toBeInTheDocument();
      useUiStore.setState({ cardDisplayMode: mode });
    });

    it('appears when the CLI is identified after the card first drew, with nothing else changing', () => {
      const current = makeSession({ sessionId: 'cur', title: 'Current' });
      const view = (carded: Session) => (
        <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])} onSwitch={vi.fn()} />
      );
      const base = { sessionId: 's2', title: 'Same Name' };
      const { rerender } = render(view(makeSession(base)));
      expect(within(cardOf('Same Name')).queryByRole('img', { name: 'Claude' })).toBeNull();
      rerender(view(makeSession({ ...base, cliSource: 'claude' } as Partial<Session>)));
      expect(within(cardOf('Same Name')).getByRole('img', { name: 'Claude' })).toBeInTheDocument();
    });
  });

  // Dec 2 2026: "Reply proceed…" with "1 shell still running" showed the ↻, and the P was lost.
  describe('while background shells still run', () => {
    const shells = { backgroundTaskCount: 1, backgroundTasks: { items: [], agents: 0, shells: 1, activeShells: 1, at: Date.now() } } as Partial<Session>;
    const cardOf = (title: string) => screen.getAllByText(title)[0].closest('button') as HTMLElement;

    it('the proceed reminder outranks them, and its name says the shells are still running', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'waiting', pendingProceedAt: Date.now(), ...shells }));
      const p = within(cardOf('Busy Agent')).getByTestId('session-tab-proceed');
      expect(p.getAttribute('aria-label')).toMatch(/^Asks you to proceed.* · background shells still running\. Click/);
      expect(within(cardOf('Busy Agent')).queryByRole('img', { name: 'Working in the background' })).toBeNull();
    });

    it('show the background mark when no reply is owed', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'waiting', ...shells }));
      expect(within(cardOf('Busy Agent')).queryByTestId('session-tab-proceed')).toBeNull();
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: 'Working in the background' })).toBeInTheDocument();
    });
  });

  describe('while compacting', () => {
    const compacting = { since: Date.now() - 5_000, trigger: 'auto' as const };
    const cardOf = (title: string) => screen.getAllByText(title)[0].closest('button') as HTMLElement;

    it('the card shows the working spinner in its colour, not an idle card', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'idle', compacting }));
      const card = cardOf('Busy Agent');
      const badge = within(card).getByRole('img', { name: 'Compacting' });
      expect(badge.querySelector('path')).not.toBeNull();
      expect(card.style.getPropertyValue('--robot-color')).toBe('var(--accent-orange)');
    });

    it('outranks the proceed reminder on the card', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'idle', pendingProceedAt: 1, compacting }));
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: 'Compacting' })).toBeInTheDocument();
    });

    it('outranks the completed tick, which comes back when the compaction ends', () => {
      const current = makeSession({ sessionId: 'cur', title: 'Current' });
      const view = (carded: Session) => (
        <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])} onSwitch={vi.fn()} />
      );
      const busy = { sessionId: 's2', title: 'Busy Agent' };
      const { rerender } = render(view(makeSession({ ...busy, status: 'working' })));
      rerender(view(makeSession({ ...busy, status: 'waiting' })));
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: /^Completed/ })).toBeInTheDocument();

      rerender(view(makeSession({ ...busy, status: 'waiting', compacting })));
      expect(within(cardOf('Busy Agent')).queryByRole('img', { name: /^Completed/ })).toBeNull();
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: 'Compacting' })).toBeInTheDocument();

      rerender(view(makeSession({ ...busy, status: 'waiting', compacting: null })));
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: /^Completed/ })).toBeInTheDocument();
    });

    it('leaves a card that needs an approval alone', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'approval', compacting }));
      const card = cardOf('Busy Agent');
      expect(within(card).queryByRole('img', { name: 'Compacting' })).toBeNull();
      expect(within(card).getByRole('img', { name: 'Approval needed' })).toBeInTheDocument();
    });

    it('goes back to the status once the compaction is over', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Busy Agent', status: 'idle', compacting: null }));
      expect(within(cardOf('Busy Agent')).getByRole('img', { name: 'Idle' })).toBeInTheDocument();
    });

    it('the panel header says so too', () => {
      const current = makeSession({ sessionId: 'cur', title: 'Current', status: 'idle', compacting });
      const { container } = render(
        <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current]])} onSwitch={vi.fn()} statusLabel="IDLE" />,
      );
      expect(container.querySelector('[data-status="compacting"]')).toHaveTextContent('Compacting');
    });
  });

  // Nov 17 2026: a turn that ended with background shells still running reads as work.
  describe('while background shells still run', () => {
    const shells = { backgroundTaskCount: 2, backgroundTasks: { items: [], agents: 0, shells: 2, activeShells: 2, at: Date.now() } };
    const cardOf = (title: string) => screen.getAllByText(title)[0].closest('button') as HTMLElement;

    it('the card shows the working spinner in its colour, not the completed tick', () => {
      const current = makeSession({ sessionId: 'cur', title: 'Current' });
      const view = (carded: Session) => (
        <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])} onSwitch={vi.fn()} />
      );
      const bake = { sessionId: 's2', title: 'Playroom' };
      const { rerender } = render(view(makeSession({ ...bake, status: 'working' })));
      rerender(view(makeSession({ ...bake, status: 'waiting', ...shells })));
      const card = cardOf('Playroom');
      expect(within(card).queryByRole('img', { name: /^Completed/ })).toBeNull();
      expect(within(card).getByRole('img', { name: 'Working in the background' }).querySelector('path')).not.toBeNull();
      expect(card.style.getPropertyValue('--robot-color')).toBe('var(--accent-orange)');

      // The shells ended: the next Stop lists none, and the tick comes back.
      rerender(view(makeSession({ ...bake, status: 'waiting', backgroundTaskCount: 0 })));
      expect(within(cardOf('Playroom')).getByRole('img', { name: /^Completed/ })).toBeInTheDocument();
    });

    it('leaves a card that needs an approval alone', () => {
      renderWithCard(makeSession({ sessionId: 's2', title: 'Playroom', status: 'approval', ...shells }));
      expect(within(cardOf('Playroom')).getByRole('img', { name: 'Approval needed' })).toBeInTheDocument();
    });

    it('the panel header says so too', () => {
      const current = makeSession({ sessionId: 'cur', title: 'Current', status: 'waiting', ...shells });
      const { container } = render(
        <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current]])} onSwitch={vi.fn()} statusLabel="WAITING" />,
      );
      expect(container.querySelector('[data-status="background"]')).toHaveTextContent('Working in the background');
    });
  });

  it('shows the badge with the count when the session has queued prompts', () => {
    useQueueStore.getState().setQueue('s2', queue('s2', 2) as never);
    renderWithCard(makeSession({ sessionId: 's2', title: 'Queued Agent' }));
    expect(screen.getByLabelText('2 queued prompts')).toBeInTheDocument();
  });

  it('singularizes the label for a single queued prompt', () => {
    useQueueStore.getState().setQueue('s2', queue('s2', 1) as never);
    renderWithCard(makeSession({ sessionId: 's2', title: 'Queued Agent' }));
    expect(screen.getByLabelText('1 queued prompt')).toBeInTheDocument();
  });

  it('shows no badge when the queue is empty (no "0")', () => {
    renderWithCard(makeSession({ sessionId: 's2', title: 'Idle Agent' }));
    expect(screen.queryByLabelText(/queued prompt/)).not.toBeInTheDocument();
  });
});

/**
 * Pin toggle — the header icon row's own pin button (distinct from the
 * other-session tab cards' 📌 emoji .sessionTabPin further down), but the
 * same togglePin store action. See SessionTabCard.tsx's PinIcon block.
 */
describe('SessionSwitcher — pin toggle', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'AASC Promotion',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'approval',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const renderSwitcher = (session: Session) =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
      />,
    );

  // Same rationale as the remark block above: swap a fresh mock in per test
  // rather than vi.spyOn(getState(), ...), which a Zustand set() would outlive.
  const realTogglePin = useSessionStore.getState().togglePin;
  let togglePin: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    togglePin = vi.fn();
    useSessionStore.setState({ togglePin } as never);
  });

  afterEach(() => {
    useSessionStore.setState({ sessions: new Map(), togglePin: realTogglePin } as never);
    vi.restoreAllMocks();
  });

  // Dec 15 2026 the header's pin left with the title's icon row; Dec 19 2026 it came back beside Rename (asked for).
  it("pins the open session from the header, beside Rename", () => {
    renderSwitcher(makeSession({ pinned: false }));
    const header = screen.getByRole('button', { name: 'Rename session' }).closest('[class*="_switcherName_"]') as HTMLElement;
    const pin = header.querySelector('button[aria-label="Pin session"]') as HTMLButtonElement;
    expect(pin).not.toBeNull();
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    expect(togglePin).toHaveBeenCalledWith('s1');
  });

  it('shows the header pin pressed, as Unpin, on a pinned session', () => {
    renderSwitcher(makeSession({ pinned: true }));
    const header = screen.getByRole('button', { name: 'Rename session' }).closest('[class*="_switcherName_"]') as HTMLElement;
    const pin = header.querySelector('button[aria-label="Unpin session"]');
    expect(pin?.getAttribute('aria-pressed')).toBe('true');
  });

  it("pins from the current session's own card", () => {
    renderSwitcher(makeSession({ pinned: false }));
    fireEvent.click(screen.getAllByLabelText('Pin session')[0]);
    expect(togglePin).toHaveBeenCalledWith('s1');
  });

  it('labels a pinned card Unpin', () => {
    renderSwitcher(makeSession({ pinned: true }));
    expect(screen.getAllByLabelText('Unpin session').length).toBeGreaterThan(0);
  });
});

/**
 * Room reorder — the three new icons (drag handle, ▲, ▼) write ONLY
 * Room.listOrder, never Room.roomIndex (the 3D scene's world-space room
 * slot — see roomStore.ts). This is the composition these tests exist to
 * prove: useRoomDragReorder / roomDragReorder.ts are already fully covered
 * in isolation, so what's actually at risk here is the WIRING — did
 * SessionSwitcher.tsx connect them to the real room list and the real store
 * correctly, and does the pre-existing kill-room skull still work once three
 * more icons share its row.
 */
describe('SessionSwitcher — room reorder', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: over.sessionId ?? 's1',
    title: over.title ?? 'Session',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: over.status ?? 'idle',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const makeRoom = (over: Partial<Room>): Room => ({
    id: over.id ?? 'room-a',
    name: over.name ?? 'Room',
    sessionIds: over.sessionIds ?? [],
    collapsed: false,
    createdAt: 0,
    ...over,
  });

  function renderWithRooms(rooms: Room[], sessions: Session[]) {
    const current = sessions[0];
    const sessionMap = new Map(sessions.map((s) => [s.sessionId, s]));
    useRoomStore.setState({ rooms });
    return render(
      <SessionSwitcher currentSession={current} sessions={sessionMap} onSwitch={vi.fn()} />,
    );
  }

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    // The docked-left rail — the only layout that renders the drag grip. Set
    // explicitly: earlier describe blocks leave navPosition behind ('top' from
    // the queue-hint block), and these tests must not depend on file order.
    useUiStore.setState({
      activeModal: null, roomKillTargetId: null, sessionSortMode: 'room',
      navPosition: 'left', maximized: false, navRailCollapsed: false,
    });
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(() => {
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({ activeModal: null, roomKillTargetId: null, navPosition: 'top' });
  });

  /** Two stacked room frames with real (synthetic) boxes, plus the strip. */
  function renderTwoRoomsWithBoxes() {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 1 });
    const { container } = renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);
    const frames = [
      screen.getByText('Alpha').closest('[title="Alpha"]') as HTMLElement,
      screen.getByText('Beta').closest('[title="Beta"]') as HTMLElement,
    ];
    frames.forEach((el, i) => {
      el.getBoundingClientRect = () =>
        ({ top: i * 100, bottom: i * 100 + 80, left: 0, right: 200, width: 200, height: 80, x: 0, y: i * 100, toJSON() { return this; } }) as DOMRect;
    });
    const strip = container.querySelector('[class*="sessionTabStrip"]') as HTMLElement;
    return { container, frames, strip };
  }

  function dispatchPointer(type: 'pointermove' | 'pointerup', clientY: number) {
    window.dispatchEvent(new (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent(
      type, { clientX: 10, clientY, bubbles: true, cancelable: true },
    ));
  }

  it('while a room is carried, the strip enters drag mode and the passed room slides — no caret is painted', () => {
    const { container, frames, strip } = renderTwoRoomsWithBoxes();
    const handle = frames[0].querySelector('[class*="roomDragHandle"]') as HTMLElement;

    act(() => {
      fireEvent.pointerDown(handle, { clientX: 10, clientY: 40, button: 0, pointerType: 'mouse' });
    });
    act(() => { dispatchPointer('pointermove', 150); }); // bottom half of Beta → after it

    expect(strip.className).toMatch(/roomDragActive/);
    expect(frames[0].className).toMatch(/roomGroupDragging/);
    // Beta slides up by Alpha's pitch (80 tall + 20 gap) to open the slot.
    expect(frames[1].style.getPropertyValue('--room-shift')).toBe('-100px');
    expect(frames[0].style.getPropertyValue('--room-shift')).toBe('');
    // The old inset caret is gone — the opened slot IS the drop indicator.
    expect(container.querySelector('[class*="roomGroupDrop"]')).toBeNull();
    // Alpha rides the pointer through the hook's getFrameEl wiring: 110px of
    // travel, clamped to the 100px it can sink before its bottom meets Beta's.
    expect(frames[0].style.getPropertyValue('--room-drag-dy')).toBe('100px');

    act(() => { dispatchPointer('pointerup', 150); });

    expect(strip.className).not.toMatch(/roomDragActive/);
    expect(frames[1].style.getPropertyValue('--room-shift')).toBe('');
    expect(frames[0].style.getPropertyValue('--room-drag-dy')).toBe('');
    expect(useRoomStore.getState().rooms.find((r) => r.id === 'room-a')!.listOrder).toBe(1);
  });

  // ---- Carry-preview CSS guards ----
  // Vitest's CSS-module stub returns a class name for ANY key, so no rendered
  // assertion can tell whether these rules exist. They are read from the
  // stylesheet instead, like the LIFT_SCALE guard in useRoomDragReorder.test.

  /** Every `selector { body }` pair in DetailPanel.module.css (rules nested
   *  in @media blocks included, as their own pairs). */
  function cssRules(): { selector: string; body: string }[] {
    const css = readFileSync(resolve(__dirname, '../../styles/modules/DetailPanel.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
  }
  const transitionOf = (body: string) => /transition\s*:\s*([^;]+);/.exec(body)?.[1] ?? '';

  it('a resting room frame never transitions its position — or every drop would bounce', () => {
    // On drop, the new order commits in the same render that removes the
    // drag state. If a resting frame transitioned translate/transform, each
    // slid room would jump back one pitch and visibly slide into place.
    const resting = cssRules().filter((r) => r.selector === '.sessionTabRoomGroup');
    expect(resting.length).toBeGreaterThan(0);
    for (const r of resting) {
      expect(transitionOf(r.body)).not.toMatch(/\b(translate|transform|all)\b/);
    }
  });

  // Dec 16 2026: the card's kill sat at its bottom-right corner, which on a one-line rail card is the pin's
  // (right 14px, 11px wide) and the status badge's (right -4px, 15px wide) corner: it drew over both. It now sits on
  // the card's top icon line, clear of them, and one more slot left where RECENT's Put down already is.
  it('the card kill sits on the top icon line, clear of the pin, the status badge and Put down', () => {
    const px = (body: string, prop: string) => Number(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(-?[\\d.]+)px`).exec(body)?.[1]);
    const slot = cssRules().find((r) => r.selector === '.sessionTabKillSlot')!;
    expect(slot.body).not.toMatch(/bottom\s*:/);
    expect(px(slot.body, 'top')).toBeLessThanOrEqual(0);
    const pinEdge = 14 + 11;
    expect(px(slot.body, 'right')).toBeGreaterThan(pinEdge);
    const putDown = cssRules().find((r) => r.selector === '.sessionTabPutDownSlot')!;
    const withPutDown = cssRules().find((r) => r.selector === '.sessionTabHostPutDown .sessionTabKillSlot')!;
    expect(px(withPutDown.body, 'right')).toBeGreaterThanOrEqual(px(putDown.body, 'right') + 14 + 2);
  });

  it('the slide transition exists only while a room is being dragged', () => {
    const sliding = cssRules().filter((r) => /\btranslate\b/.test(transitionOf(r.body)));
    expect(sliding.length).toBeGreaterThan(0);
    for (const r of sliding) expect(r.selector).toContain('.roomDragActive');
  });

  it('the grip is rail-only: the top bar renders no drag handle, and ▲▼ still reorder there', () => {
    // Rooms sit side by side in the top bar, but the drop math compares Y
    // only — a drag there could never land where it was released.
    useUiStore.setState({ navPosition: 'top' });
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 1 });
    const { container } = renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    expect(container.querySelector('[class*="roomDragHandle"]')).toBeNull();

    fireEvent.click(screen.getByLabelText('Move room Alpha down'));
    expect(screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent)).toEqual(['Beta', 'Alpha']);
  });

  it('falls back to roomIndex when neither room has an explicit listOrder', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a', title: 'Session A' });
    const sB = makeSession({ sessionId: 'b', title: 'Session B' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 1 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 0 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    const labels = screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent);
    expect(labels).toEqual(['Beta', 'Alpha']); // roomIndex 0 (Beta) before 1 (Alpha)
  });

  it('listOrder overrides roomIndex once a room has been explicitly reordered', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a', title: 'Session A' });
    const sB = makeSession({ sessionId: 'b', title: 'Session B' });
    // Beta has the lower roomIndex but a HIGHER listOrder -> listOrder wins.
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 1, listOrder: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 0, listOrder: 1 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    const labels = screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent);
    expect(labels).toEqual(['Alpha', 'Beta']);
  });

  // ---- Icon legibility ----
  // The reported bug: the collapse chevron and the "move down" chevron were
  // the same glyph, two slots apart in the same 10px-tall, 60%-opacity row.
  // These assert the two INDEPENDENT signals that now separate them, so
  // restyling either one back toward the other turns a test red rather than
  // silently recreating the confusion.

  it('collapse and move-down are different glyph FAMILIES, not just different coordinates', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 1 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    const collapse = screen.getByLabelText('Collapse room Alpha').querySelector('svg')!;
    const down = screen.getByLabelText('Move room Alpha down').querySelector('svg')!;
    const up = screen.getByLabelText('Move room Alpha up').querySelector('svg')!;

    // Collapse: a FILLED disclosure triangle — solid mass, no stroked head.
    expect(collapse.getAttribute('fill')).toBe('currentColor');
    expect(collapse.querySelector('polyline')).toBeNull();

    // Move: STROKED arrows that each carry a shaft (<path>) as well as a
    // head (<polyline>). The shaft is what a bare chevron lacks.
    for (const arrow of [up, down]) {
      expect(arrow.getAttribute('fill')).toBe('none');
      expect(arrow.querySelector('polyline')).toBeTruthy();
      expect(arrow.querySelector('path')).toBeTruthy();
    }

    expect(collapse.innerHTML).not.toBe(down.innerHTML);
  });

  it('groups the header controls with hairline dividers so collapse never abuts the reorder pair', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a', status: 'idle' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const { container } = renderWithRooms([roomA], [sCurrent, sA]);

    const row = container.querySelector('[class*="roomHeaderRow"]')!;
    const dividers = row.querySelectorAll('[class*="roomHeaderDivider"]');
    // One between [grip collapse] and [up down]; one before the room Alert bell and one before the kill skull,
    // both of which only render while the room has live sessions.
    expect(dividers.length).toBe(3);

    // In document order: the controls after the name sit in their own group (.roomHeaderActions).
    const kids = [...row.querySelectorAll('*')];
    const collapseIdx = kids.indexOf(screen.getByLabelText('Collapse room Alpha'));
    const upIdx = kids.indexOf(screen.getByLabelText('Move room Alpha up'));
    const dividerIdx = kids.indexOf(dividers[0]);
    expect(collapseIdx).toBeLessThan(dividerIdx);
    expect(dividerIdx).toBeLessThan(upIdx);
  });

  it('the drag handle no longer tells desktop users to press and hold', () => {
    // A native title tooltip is hover-only, so it is read by pointing devices
    // — exactly the path that no longer requires a hold.
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const { container } = renderWithRooms([roomA], [sCurrent, sA]);

    const handle = container.querySelector('[class*="roomDragHandle"]')!;
    expect(handle.getAttribute('title')).toBe('Drag to reorder this room');
  });

  it('▲ is disabled on the first room, ▼ is disabled on the last room', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 1 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    expect(screen.getByLabelText('Move room Alpha up')).toBeDisabled();
    expect(screen.getByLabelText('Move room Alpha down')).not.toBeDisabled();
    expect(screen.getByLabelText('Move room Beta up')).not.toBeDisabled();
    expect(screen.getByLabelText('Move room Beta down')).toBeDisabled();
  });

  it('▼ swaps adjacent rooms via listOrder — and leaves BOTH rooms\' roomIndex byte-identical', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 5 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 9 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    expect(screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent)).toEqual(['Alpha', 'Beta']);

    fireEvent.click(screen.getByLabelText('Move room Alpha down'));

    // Order flipped in the actual rendered DOM, not just in the store.
    expect(screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent)).toEqual(['Beta', 'Alpha']);

    // THE regression this feature must never cause: roomIndex (the 3D scene's
    // world-space room slot) is completely untouched by a sidebar reorder.
    const after = useRoomStore.getState().rooms;
    expect(after.find((r) => r.id === 'room-a')!.roomIndex).toBe(5);
    expect(after.find((r) => r.id === 'room-b')!.roomIndex).toBe(9);
    // listOrder is what actually moved.
    expect(after.find((r) => r.id === 'room-b')!.listOrder).toBe(0);
    expect(after.find((r) => r.id === 'room-a')!.listOrder).toBe(1);
  });

  it('▲ on the second room has the same effect as ▼ on the first (symmetric swap)', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 0 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 1 });
    renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

    fireEvent.click(screen.getByLabelText('Move room Beta up'));

    expect(screen.getAllByText(/^(Alpha|Beta)$/).map((el) => el.textContent)).toEqual(['Beta', 'Alpha']);
    const after = useRoomStore.getState().rooms;
    expect(after.find((r) => r.id === 'room-a')!.roomIndex).toBe(0);
    expect(after.find((r) => r.id === 'room-b')!.roomIndex).toBe(1);
  });

  it('REGRESSION: the kill-all-sessions-in-room skull still opens the confirm modal with the three new icons present', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a', status: 'idle' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'] });
    renderWithRooms([roomA], [sCurrent, sA]);

    fireEvent.click(screen.getByLabelText(/^Kill all \d+ sessions? in room Alpha$/));

    expect(useUiStore.getState().activeModal).toBe(ROOM_KILL_MODAL_ID);
    expect(useUiStore.getState().roomKillTargetId).toBe('room-a');
  });

  // Full has the room's alert level here (RoomAlertLevelPicker.test.tsx covers what it does); Lite keeps the
  // one-shot room Alert (RoomAlertToggle.test.tsx).
  describe('the room alert level', () => {
    const levelButton = () => screen.queryByRole('button', { name: /^Alert level for Alpha:/ });

    it('sits before the skull, each behind its own divider', () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
      const sessions = [
        makeSession({ sessionId: 'cur' }),
        makeSession({ sessionId: 'a' }),
        makeSession({ sessionId: 'b', status: 'working' }),
        makeSession({ sessionId: 'c', status: 'ended' }),
      ];
      useSessionStore.setState({ sessions: new Map(sessions.map((s) => [s.sessionId, s])) } as never);
      renderWithRooms([makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a', 'b', 'c'] })], sessions);
      const bell = levelButton()!;
      const skull = screen.getByLabelText(/^Kill all 2 sessions in room Alpha$/);

      expect(bell).toHaveAccessibleName('Alert level for Alpha: Normal');
      expect(bell.compareDocumentPosition(skull) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The picker sits in a click-stopping wrapper; the dividers are the wrapper's neighbours.
      const slot = bell.closest('[class*="roomAlertWrap"]')!;
      expect(slot.previousElementSibling?.className).toMatch(/roomHeaderDivider/);
      expect(slot.nextElementSibling?.className).toMatch(/roomHeaderDivider/);
      vi.unstubAllGlobals();
    });

    it('is absent, like the skull, when the room has no live session', () => {
      const sessions = [makeSession({ sessionId: 'cur' }), makeSession({ sessionId: 'x', status: 'ended' })];
      renderWithRooms([makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['x'] })], sessions);
      expect(levelButton()).toBeNull();
      expect(screen.queryByLabelText(/^Kill all/)).toBeNull();
    });
  });

  // NOTE: this test logs a benign "not wrapped in act()" warning despite every
  // dispatch below being act()-wrapped. commitRoomOrder issues two sequential
  // Zustand set() calls (one per room); each notifies subscribers and
  // re-renders synchronously, and the second appears to fall outside the
  // outer act() boundary in this RTL/React combination. All assertions below
  // pass deterministically regardless — the warning is about render-batching
  // hygiene, not about the result being wrong. Not worth adding a batched
  // multi-room store setter solely to silence it.
  it('drag end-to-end through the real rendered component reorders and writes listOrder only', () => {
    const sCurrent = makeSession({ sessionId: 'cur' });
    const sA = makeSession({ sessionId: 'a' });
    const sB = makeSession({ sessionId: 'b' });
    const roomA = makeRoom({ id: 'room-a', name: 'Alpha', sessionIds: ['a'], roomIndex: 3 });
    const roomB = makeRoom({ id: 'room-b', name: 'Beta', sessionIds: ['b'], roomIndex: 7 });

    // Fake timers must be active BEFORE the press fires — the hook's hold
    // setTimeout is scheduled at pointerdown time, so switching to fake
    // timers afterward creates a second, unrelated timer context that has no
    // knowledge of the real one already pending.
    vi.useFakeTimers();
    try {
      renderWithRooms([roomA, roomB], [sCurrent, sA, sB]);

      // Real DOM measurement: stub getBoundingClientRect per room frame based
      // on its CURRENT position in the document, so the hook's one-time
      // measure-at-lift-off reads real (if synthetic) boxes rather than
      // jsdom's default all-zero rect.
      const frames = [
        screen.getByText('Alpha').closest('[title="Alpha"]') as HTMLElement,
        screen.getByText('Beta').closest('[title="Beta"]') as HTMLElement,
      ];
      frames.forEach((el, i) => {
        el.getBoundingClientRect = () =>
          ({ top: i * 100, bottom: i * 100 + 80, left: 0, right: 200, width: 200, height: 80, x: 0, y: i * 100, toJSON() { return this; } }) as DOMRect;
      });

      const handle = frames[0].querySelector('[aria-hidden="true"]') as HTMLElement;
      expect(handle).toBeTruthy();

      act(() => {
        fireEvent.pointerDown(handle, { clientX: 10, clientY: 40, button: 0, pointerType: 'touch' });
        vi.advanceTimersByTime(400);
      });
      // Raw window.dispatchEvent (unlike fireEvent) isn't auto-wrapped in
      // act() — both resulting setStates (insertIndex, then the drop commit)
      // need it.
      act(() => {
        window.dispatchEvent(new (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent(
          'pointermove', { clientX: 10, clientY: 150, bubbles: true, cancelable: true },
        ));
      });
      act(() => {
        window.dispatchEvent(new Event('pointerup', { bubbles: true }));
      });

      const after = useRoomStore.getState().rooms;
      expect(after.find((r) => r.id === 'room-a')!.roomIndex).toBe(3);
      expect(after.find((r) => r.id === 'room-b')!.roomIndex).toBe(7);
      expect(after.find((r) => r.id === 'room-a')!.listOrder).toBe(1);
      expect(after.find((r) => r.id === 'room-b')!.listOrder).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The session you are in is listed too. The strip used to drop it (it was a
 * "switch to another session" list), which also removed any room whose only
 * session was the current one — the reported "SMS OPS is missing" case.
 */
describe('SessionSwitcher — the current session is listed too', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: over.sessionId ?? 's1',
    title: over.title ?? 'Session',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: over.status ?? 'idle',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const makeRoom = (over: Partial<Room>): Room => ({
    id: over.id ?? 'room-a',
    name: over.name ?? 'Room',
    sessionIds: over.sessionIds ?? [],
    collapsed: false,
    createdAt: 0,
    ...over,
  });

  const cur = makeSession({ sessionId: 'cur', title: 'SMS Fixing' });
  const other = makeSession({ sessionId: 'x', title: 'Exmouth' });
  const sms = makeRoom({ id: 'room-sms', name: 'SMS OPS', sessionIds: ['cur'], roomIndex: 0 });
  const exm = makeRoom({ id: 'room-exm', name: 'EXMOUTH', sessionIds: ['x'], roomIndex: 1 });

  function renderSwitcher(rooms: Room[], sessions: Session[]) {
    useRoomStore.setState({ rooms });
    const onSwitch = vi.fn();
    const utils = render(
      <SessionSwitcher
        currentSession={sessions[0]}
        sessions={new Map(sessions.map((s) => [s.sessionId, s]))}
        onSwitch={onSwitch}
      />,
    );
    return { ...utils, onSwitch };
  }
  const frameOf = (container: HTMLElement, name: string) =>
    container.querySelector(`[class*="sessionTabRoomGroup"][title="${name}"]`) as HTMLElement | null;

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, roomKillTargetId: null, sessionSortMode: 'room',
      navPosition: 'left', maximized: false, navRailCollapsed: false, selectedRoomIds: new Set(),
    });
  });

  afterEach(() => {
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set() });
  });

  it('the rail\'s Sessions header carries a copy of the header bell before VIEW (Dec 23 2026); the top strip does not', () => {
    useRoomStore.setState({ rooms: [sms, exm] });
    const tree = () => (
      <MemoryRouter>
        <SessionSwitcher currentSession={cur} sessions={new Map([[cur.sessionId, cur], [other.sessionId, other]])} onSwitch={vi.fn()} />
      </MemoryRouter>
    );
    const { unmount } = render(tree());
    const bell = screen.getByTestId('rail-attention-bell');
    const view = screen.getByRole('button', { name: /view/i });
    expect(bell.compareDocumentPosition(view) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Beside it ＋ New is the + alone (one line at the rail's 230px), still named for screen readers.
    expect(screen.getByRole('button', { name: 'New session or room' }).textContent).toBe('');
    unmount();
    useUiStore.setState({ navPosition: 'top' });
    render(tree());
    expect(screen.queryByTestId('rail-attention-bell')).toBeNull();
    expect(screen.getByRole('button', { name: 'New session or room' }).textContent).toContain('New');
  });

  it('shows the current session inside its room frame, even as that room\'s only session', () => {
    const { container } = renderSwitcher([sms, exm], [cur, other]);
    const frame = frameOf(container, 'SMS OPS');
    expect(frame).toBeTruthy();
    expect(within(frame!).getByText('SMS Fixing')).toBeInTheDocument();
  });

  it('marks the current card as current, and only that card', () => {
    const { container } = renderSwitcher([sms, exm], [cur, other]);
    const marked = container.querySelectorAll('[aria-current="true"]');
    expect(marked).toHaveLength(1);
    expect(frameOf(container, 'SMS OPS')!.contains(marked[0])).toBe(true);
    expect(marked[0].className).toMatch(/sessionTabCardCurrent/);
  });

  it('numbers the current card the same as the header', () => {
    const { container } = renderSwitcher([sms, exm], [cur, other]);
    // The header badge also says "Session number" to a screen reader (AASC-11); the digits match.
    const header = container.querySelector('[class*="switcherIndex"]')!.textContent;
    const card = container.querySelector('[aria-current="true"] [class*="sessionTabIndex"]')!.textContent;
    expect(header).toMatch(/^Session number \d+$/);
    expect(card).toBe(header!.replace(/\D/g, ''));
  });

  it('clicking the current card keeps you where you are — it never re-selects it', () => {
    // Re-selecting the current session would overwrite previousSessionId
    // with itself and silently break the switch-to-previous shortcut.
    const { container, onSwitch } = renderSwitcher([sms, exm], [cur, other]);
    fireEvent.click(container.querySelector('[aria-current="true"]')!);
    expect(onSwitch).not.toHaveBeenCalled();
    fireEvent.click(within(frameOf(container, 'EXMOUTH')!).getByText('Exmouth'));
    expect(onSwitch).toHaveBeenCalledWith('x');
  });

  it('the room filter treats the current card like any other — the header still shows it', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['room-exm']) });
    const { container } = renderSwitcher([sms, exm], [cur, other]);
    expect(frameOf(container, 'SMS OPS')).toBeNull();
    expect(container.querySelector('[aria-current="true"]')).toBeNull();
    expect(frameOf(container, 'EXMOUTH')).toBeTruthy();
    expect(screen.getAllByText('SMS Fixing').length).toBeGreaterThan(0); // header
  });

  it('a workspace with only the current session shows a one-card list', () => {
    const { container } = renderSwitcher([], [cur]);
    expect(container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
  });

  // ---- Review fixes: what listing the current card newly exposed ----

  /** Re-render the switcher as DetailPanel does after a switch. */
  function switchTo(rerender: (ui: React.ReactElement) => void, sessions: Session[], currentId: string, onSwitch = vi.fn()) {
    rerender(
      <SessionSwitcher
        currentSession={sessions.find((s) => s.sessionId === currentId)!}
        sessions={new Map(sessions.map((s) => [s.sessionId, s]))}
        onSwitch={onSwitch}
      />,
    );
  }
  const cardOf = (container: HTMLElement, title: string) =>
    [...container.querySelectorAll('button[class*="sessionTabCard"]')]
      .find((b) => b.querySelector('[class*="sessionTabTitle"]')?.textContent?.includes(title)) as HTMLElement;

  it('a completed ✓ never shows on the current card, and viewing a session clears it', () => {
    // B finishes while you are on A, then you reach B some way other than the
    // strip (sidebar, Cmd+N, Cmd+E) — its card is now the current one.
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'working' });
    const { container, rerender } = renderSwitcher([sms, exm], [cur, b]);
    const bDone = { ...b, status: 'waiting' } as Session;
    switchTo(rerender, [cur, bDone], 'cur');
    expect(cardOf(container, 'Exmouth').querySelector('[class*="sessionTabAttentionBadge"]')).toBeTruthy();

    switchTo(rerender, [cur, bDone], 'x');
    expect(cardOf(container, 'Exmouth').querySelector('[class*="sessionTabAttentionBadge"]')).toBeNull();

    switchTo(rerender, [cur, bDone], 'cur'); // leave it: it has been seen
    expect(cardOf(container, 'Exmouth').querySelector('[class*="sessionTabAttentionBadge"]')).toBeNull();
  });

  // ---- The completed ✓ must not outlive the completion ----
  // Raised when a card finishes while you are elsewhere, cleared by viewing it. Nothing else cleared
  // it, and it outranks the status glyph — so a card that had moved on (a queued prompt fired, a tool
  // needed approval, the session was resumed) kept saying "completed" until it was clicked.
  const attentionOf = (container: HTMLElement) =>
    cardOf(container, 'Exmouth').querySelector('[class*="sessionTabAttentionBadge"]');
  const statusBadgeOf = (container: HTMLElement) =>
    cardOf(container, 'Exmouth').querySelector('[class*="sessionTabStatusBadge"]');

  /** B finishes while you are on `cur`; hands back the render so a test can move B on. */
  function finishedWhileAway() {
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'working' });
    const utils = renderSwitcher([sms, exm], [cur, b]);
    switchTo(utils.rerender, [cur, { ...b, status: 'waiting' } as Session], 'cur');
    expect(attentionOf(utils.container)).toBeTruthy();
    return { ...utils, b };
  }

  it.each([
    ['working', 'Working'],
    ['prompting', 'Prompting'],
    ['approval', 'Approval needed'],
    ['input', 'Waiting for input'],
    ['connecting', 'Connecting'],
  ])('a completed ✓ gives way to the live status when the session becomes %s — no click needed', (status, label) => {
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur, { ...b, status } as Session], 'cur');
    expect(attentionOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe(label);
  });

  it('a turn stopped on the usage limit shows the hourglass and the reset, not the ✓', () => {
    const { container, rerender, b } = finishedWhileAway();
    const limited = {
      ...b,
      status: 'waiting',
      interruption: { kind: 'usage_limit', line: "You've hit your weekly limit · resets Nov 21 at 7pm (Pacific/Auckland)", detectedAt: 9 },
    } as Session;
    switchTo(rerender, [cur, limited], 'cur');
    expect(attentionOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Limit reached · resets Nov 21 at 7pm');
  });

  it('…but it survives auto-idle: a finished session nobody has looked at is still ready for review', () => {
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur, { ...b, status: 'idle' } as Session], 'cur');
    expect(attentionOf(container)).toBeTruthy();
  });

  // Oct 23 2026: an answer that ends "Reply proceed…" leaves the session idle-looking; a P says a reply is owed.
  const proceedOf = (container: HTMLElement, title = 'Exmouth') =>
    cardOf(container, title).querySelector('[class*="sessionTabProceedBadge"]');

  it('a finished session whose answer asks you to proceed shows P instead of the ✓ — until someone replies', () => {
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur, { ...b, status: 'waiting', pendingProceedAt: 1_800_000_000_000 } as Session], 'cur');
    expect(proceedOf(container)?.getAttribute('aria-label')).toMatch(/^Asks you to proceed/);
    expect(attentionOf(container)).toBeNull();
    switchTo(rerender, [cur, { ...b, status: 'idle', pendingProceedAt: 1_800_000_000_000 } as Session], 'cur');
    expect(proceedOf(container)).toBeTruthy(); // auto-idle keeps it
    switchTo(rerender, [cur, { ...b, status: 'prompting', pendingProceedAt: null } as Session], 'cur');
    expect(proceedOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Prompting');
  });

  it('the current card shows P too: looking at it is not the reply', () => {
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'idle', pendingProceedAt: 1_800_000_000_000 });
    const { container } = renderSwitcher([sms, exm], [b, cur]); // the first session is the current one
    expect(cardOf(container, 'Exmouth').getAttribute('aria-current')).toBe('true');
    expect(proceedOf(container)).toBeTruthy();
  });

  it('clicking the P sends "proceed" to that session, without switching to it', async () => {
    sendProceed.mockClear();
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'waiting', pendingProceedAt: 1_800_000_000_000 });
    const { container, onSwitch } = renderSwitcher([sms, exm], [cur, b]);
    const p = proceedOf(container)!;
    expect(p.getAttribute('aria-label')).toMatch(/Click to send “proceed”$/);
    fireEvent.click(p);
    await vi.waitFor(() => expect(sendProceed).toHaveBeenCalledWith('x'));
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('an approval outranks P', () => {
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'approval', pendingProceedAt: 1_800_000_000_000 });
    const { container } = renderSwitcher([sms, exm], [cur, b]);
    expect(proceedOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Approval needed');
  });

  it('a second completion raises the ✓ again', () => {
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur, { ...b, status: 'working' } as Session], 'cur');
    expect(attentionOf(container)).toBeNull();
    switchTo(rerender, [cur, { ...b, status: 'waiting' } as Session], 'cur');
    expect(attentionOf(container)).toBeTruthy();
  });

  it('a session that ends and is resumed does not come back wearing the old ✓', () => {
    // An ended session has no card, so the stale flag is invisible until the same id returns.
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur, { ...b, status: 'ended' } as Session], 'cur');
    switchTo(rerender, [cur, { ...b, status: 'connecting' } as Session], 'cur');
    expect(attentionOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Connecting');
  });

  it('a session that leaves and returns finished is a first sighting, not a completion', () => {
    // Its remembered status goes with it: a returning card has nothing to compare against, so it is
    // not raised as "just completed" (a restore would otherwise flag every finished session).
    const b = makeSession({ sessionId: 'x', title: 'Exmouth', status: 'working' });
    const { container, rerender } = renderSwitcher([sms, exm], [cur, b]);
    switchTo(rerender, [cur], 'cur'); // B leaves while it is still working
    switchTo(rerender, [cur, { ...b, status: 'waiting' } as Session], 'cur'); // …and returns finished
    expect(attentionOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Waiting');
  });

  it('a card that disappears takes its ✓ with it, so it cannot come back stale', () => {
    const { container, rerender, b } = finishedWhileAway();
    switchTo(rerender, [cur], 'cur'); // B is gone from the store
    switchTo(rerender, [cur, { ...b, status: 'idle' } as Session], 'cur'); // …and returns, idle
    expect(attentionOf(container)).toBeNull();
    expect(statusBadgeOf(container)?.getAttribute('aria-label')).toBe('Idle');
  });

  it('after switching to a card, clicking it again does nothing', () => {
    const onSwitch = vi.fn();
    useRoomStore.setState({ rooms: [sms, exm] });
    const sessions = [cur, other];
    const { container, rerender } = render(
      <SessionSwitcher currentSession={cur} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />,
    );
    fireEvent.click(cardOf(container, 'Exmouth'));
    expect(onSwitch).toHaveBeenCalledTimes(1);
    switchTo(rerender, sessions, 'x', onSwitch);
    fireEvent.click(cardOf(container, 'Exmouth'));
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  it('a double-click that OPENS a session never starts renaming it', () => {
    // Click 1 switches to the card; the card now stays (as the current one),
    // so click 2's dblclick lands on it. That is "open", not "rename".
    const onSwitch = vi.fn();
    useRoomStore.setState({ rooms: [sms, exm] });
    const untitled = makeSession({ sessionId: 'x', title: '', projectName: 'beta-proj' } as Partial<Session>);
    const sessions = [cur, untitled];
    const { container, rerender } = render(
      <SessionSwitcher currentSession={cur} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />,
    );
    const card = cardOf(container, 'beta-proj');
    fireEvent.mouseDown(card, { detail: 1 });
    fireEvent.click(card, { detail: 1 });
    switchTo(rerender, sessions, 'x', onSwitch);
    const same = cardOf(container, 'beta-proj');
    fireEvent.mouseDown(same, { detail: 2 });
    fireEvent.click(same, { detail: 2 });
    fireEvent.doubleClick(same.querySelector('[class*="sessionTabTitle"]')!);
    expect(within(same).queryByLabelText('Session title')).toBeNull();
  });

  it('double-clicking the current card renames it — and an untouched pre-fill is never saved', () => {
    const setSessionTitle = vi.fn();
    const real = useSessionStore.getState().setSessionTitle;
    useSessionStore.setState({ setSessionTitle } as never);
    try {
      const untitled = makeSession({ sessionId: 'cur', title: '', projectName: 'sms-ops' } as Partial<Session>);
      const { container } = renderSwitcher([sms, exm], [untitled, other]);
      const card = container.querySelector('[aria-current="true"]') as HTMLElement;
      fireEvent.mouseDown(card, { detail: 1 });
      fireEvent.doubleClick(card.querySelector('[class*="sessionTabTitle"]')!);
      const input = within(card).getByLabelText('Session title') as HTMLInputElement;
      expect(input.value).toBe('sms-ops');
      fireEvent.blur(input); // clicked away without typing
      // Saving the pre-filled project name would be a manual rename, which
      // permanently suppresses the automatic title from the first prompt.
      expect(setSessionTitle).not.toHaveBeenCalled();

      fireEvent.mouseDown(card, { detail: 1 });
      fireEvent.doubleClick(card.querySelector('[class*="sessionTabTitle"]')!);
      const again = within(card).getByLabelText('Session title');
      fireEvent.change(again, { target: { value: 'SMS Fixing' } });
      fireEvent.keyDown(again, { key: 'Enter' });
      expect(setSessionTitle).toHaveBeenCalledWith('cur', 'SMS Fixing');
    } finally {
      useSessionStore.setState({ setSessionTitle: real } as never);
    }
  });

  it('the header rename never saves an untouched pre-fill either', () => {
    const setSessionTitle = vi.fn();
    const real = useSessionStore.getState().setSessionTitle;
    useSessionStore.setState({ setSessionTitle } as never);
    try {
      const untitled = makeSession({ sessionId: 'cur', title: '', projectName: 'sms-ops' } as Partial<Session>);
      const { container } = renderSwitcher([sms, exm], [untitled, other]);
      fireEvent.doubleClick(container.querySelector('[class*="switcherNameText"]')!);
      const input = container.querySelector('input[class*="switcherNameInput"]') as HTMLInputElement;
      expect(input.value).toBe('sms-ops');
      fireEvent.blur(input);
      expect(setSessionTitle).not.toHaveBeenCalled();
    } finally {
      useSessionStore.setState({ setSessionTitle: real } as never);
    }
  });

  it('the current card\'s pin still toggles pinning, without switching', () => {
    const togglePin = vi.fn();
    const real = useSessionStore.getState().togglePin;
    useSessionStore.setState({ togglePin } as never);
    try {
      const { container, onSwitch } = renderSwitcher([sms, exm], [cur, other]);
      const host = container.querySelector('[aria-current="true"]')!.closest('[class*="sessionTabPutDownHost"]') as HTMLElement;
      const pin = within(host).getByRole('button', { name: 'Pin session' });
      expect(pin.closest('[aria-current]')).toBeNull();
      fireEvent.click(pin);
      expect(togglePin).toHaveBeenCalledWith('cur');
      expect(onSwitch).not.toHaveBeenCalled();
    } finally {
      useSessionStore.setState({ togglePin: real } as never);
    }
  });

  it('lists the current session in the top-bar layout too', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderSwitcher([sms, exm], [cur, other]);
    expect(frameOf(container, 'SMS OPS')).toBeTruthy();
    expect(container.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
  });
});


/**
 * The built-in RECENT frame: pinned above the user's rooms, listing sessions
 * with recent work. Each is listed there AND in its own room. The rule itself
 * (what counts as recent, the order) is covered in src/lib/recentSessions.test.ts.
 */
describe('SessionSwitcher — built-in RECENT frame', () => {
  const NOW = 1_800_000_000_000;
  const MIN = 60_000;

  /** Recent work: a prompt `promptMin` ago, its turn ended `stopMin` ago. */
  const worked = (promptMin: number, stopMin = promptMin) => ({
    promptHistory: [{ text: 'go', timestamp: NOW - promptMin * MIN }],
    events: [
      { type: 'UserPromptSubmit', timestamp: NOW - promptMin * MIN, detail: '' },
      { type: 'Stop', timestamp: NOW - stopMin * MIN, detail: '' },
    ],
  });

  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: over.sessionId ?? 's1',
    title: over.title ?? 'Session',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: over.status ?? 'idle',
    startedAt: NOW - 120 * MIN,
    // Fresh on every session, as after a workspace restore. RECENT must not
    // read it, or every session below would be "recent".
    lastActivityAt: NOW,
    events: [{ type: 'SessionStart', timestamp: NOW, detail: '' }],
    promptHistory: [],
    ...over,
  } as Session);

  const makeRoom = (over: Partial<Room>): Room => ({
    id: over.id ?? 'room-a',
    name: over.name ?? 'Room',
    sessionIds: over.sessionIds ?? [],
    collapsed: false,
    createdAt: 0,
    ...over,
  });

  const qa = makeSession({ sessionId: 'qa', title: 'AASC Q & A', ...worked(2, 1) });
  const builder = makeSession({ sessionId: 'b', title: 'AASC Codex Builder', ...worked(9, 4) });
  const sms = makeSession({ sessionId: 'sms', title: 'SMS Fixing', ...worked(20, 15) });
  const exm = makeSession({ sessionId: 'x', title: 'Exmouth' }); // restored, never worked since
  const roomSms = makeRoom({ id: 'room-sms', name: 'SMS OPS', sessionIds: ['sms'], roomIndex: 0 });
  const roomExm = makeRoom({ id: 'room-exm', name: 'EXMOUTH', sessionIds: ['x'], roomIndex: 1 });
  const roomAasc = makeRoom({ id: 'room-aasc', name: 'AASC', sessionIds: ['qa', 'b'], roomIndex: 2 });
  const allRooms = [roomSms, roomExm, roomAasc];

  function renderSwitcher(sessions: Session[], rooms: Room[] = allRooms, onSwitch = vi.fn()) {
    useRoomStore.setState({ rooms });
    return render(
      <SessionSwitcher
        currentSession={sessions[0]}
        sessions={new Map(sessions.map((s) => [s.sessionId, s]))}
        onSwitch={onSwitch}
      />,
    );
  }

  /** The strip's frames in render order (label spans are grandchildren). */
  const framesOf = (container: HTMLElement) =>
    [...container.querySelectorAll(':scope [class*="sessionTabStrip"] > [class*="sessionTabRoomGroup"]')] as HTMLElement[];
  const recentOf = (container: HTMLElement) =>
    container.querySelector('[class*="recentRoomGroup"]') as HTMLElement | null;
  const titlesIn = (frame: HTMLElement) =>
    [...frame.querySelectorAll('[class*="sessionTabTitle"]')].map((el) => el.textContent);
  const roomFrame = (container: HTMLElement, name: string) =>
    framesOf(container).find((f) => f.getAttribute('title') === name) as HTMLElement;
  /** A RECENT card's Put down: a sibling of the card's own button, in the card's host. */
  const putDownOf = (frame: HTMLElement, title: string) => {
    const host = within(frame).getByText(title).closest('[class*="sessionTabPutDownHost"]') as HTMLElement;
    return within(host).getByRole('button', { name: 'Put down from Recent for today' });
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, roomKillTargetId: null, sessionSortMode: 'room',
      navPosition: 'left', maximized: false, navRailCollapsed: false,
      selectedRoomIds: new Set(), recentRoomCollapsed: false, recentRoomExpanded: false, recentRoomOrder: 'active',
      recentRoomFlat: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set(), recentRoomCollapsed: false, recentRoomExpanded: false, sessionSortMode: 'room', frameGroupFolds: new Set(), recentRoomFlat: false });
    localStorage.removeItem('recent-room-flat');
  });

  it('sits above every room and lists recent sessions, newest prompt first', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const frames = framesOf(container);
    expect(frames[0]).toBe(recentOf(container));
    expect(within(frames[0]).getByText('Recent')).toBeInTheDocument();
    expect(titlesIn(frames[0])).toEqual(['AASC Q & A', 'AASC Codex Builder', 'SMS Fixing']);
  });

  it('keeps each recent session in its own room too, under the same number', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const recent = recentOf(container)!;
    const aasc = roomFrame(container, 'AASC');
    // The room keeps its own order (status, then title); RECENT has its own.
    expect([...titlesIn(aasc)].sort()).toEqual(['AASC Codex Builder', 'AASC Q & A']);
    const numberIn = (frame: HTMLElement, title: string) =>
      within(frame).getByText(title).closest('button')!.querySelector('[class*="sessionTabIndex"]')!.textContent;
    expect(numberIn(recent, 'AASC Codex Builder')).toBe(numberIn(aasc, 'AASC Codex Builder'));
  });

  // Dec 16 2026: a RECENT copy said which room (and parent room) the session sits in. Dec 19 2026: in the rail the
  // copies sit under their room's row instead (sub-rooms nested, Ungrouped last) and carry no path line.
  it("puts each copy under its room, a sub-room under its parent, and a session in no room under Ungrouped", () => {
    const sub = makeRoom({ id: 'room-sub', name: 'Codex', sessionIds: ['b'], parentId: 'room-aasc', roomIndex: 3 });
    const aasc = { ...roomAasc, sessionIds: ['qa'] };
    const loose = makeSession({ sessionId: 'loose', title: 'Loose work', ...worked(3, 2) });
    const { container } = renderSwitcher([qa, builder, sms, exm, loose], [roomSms, roomExm, aasc, sub]);
    const recent = recentOf(container)!;
    const pathOf = (title: string) => {
      const card = within(recent).getByText(title).closest('button') as HTMLElement;
      return card.querySelector('[data-testid="session-room-path"]')?.textContent ?? null;
    };
    for (const t of ['AASC Q & A', 'AASC Codex Builder', 'SMS Fixing', 'Loose work']) expect(pathOf(t), t).toBeNull();
    const groupOf = (title: string) => within(recent).getByText(title).closest('[role="group"]')?.getAttribute('aria-label');
    expect(groupOf('AASC Q & A')).toBe('Recent: AASC');
    expect(groupOf('AASC Codex Builder')).toBe('Recent: Codex');
    expect(groupOf('SMS Fixing')).toBe('Recent: SMS OPS');
    expect(groupOf('Loose work')).toBe('Recent: Ungrouped');
    const labels = [...recent.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'));
    expect(labels[labels.length - 1]).toBe('Recent: Ungrouped');
    expect(labels.indexOf('Recent: Codex')).toBe(labels.indexOf('Recent: AASC') + 1);
    // The card in its own room shows none: it already sits there.
    expect(roomFrame(container, 'AASC').querySelector('[data-testid="session-room-path"]')).toBeNull();
  });

  // Dec 19 2026: each room / sub-room row folds; a folded room hides its sub-rooms; RECENT folds apart from the room frame.
  it('folds a room row and its sub-rooms, shows the count, and remembers it', () => {
    const sub = makeRoom({ id: 'room-sub', name: 'Codex', sessionIds: ['b'], parentId: 'room-aasc', roomIndex: 3 });
    const aasc = { ...roomAasc, sessionIds: ['qa'] };
    const { container, unmount } = renderSwitcher([qa, builder, sms, exm], [roomSms, roomExm, aasc, sub]);
    const recent = () => recentOf(container)!;
    const row = (name: string) => within(recent()).getByRole('button', { name: new RegExp(`^${name}`) });
    expect(row('AASC').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(row('AASC'));
    expect(row('AASC').getAttribute('aria-expanded')).toBe('false');
    expect(row('AASC').textContent).toMatch(/AASC2$/);
    expect(within(recent()).queryByText('AASC Q & A')).toBeNull();
    expect(within(recent()).queryByText('AASC Codex Builder')).toBeNull();
    expect(recent().querySelector('[aria-label="Recent: Codex"]')).toBeNull();
    expect(within(recent()).getByText('SMS Fixing')).toBeInTheDocument();
    // The room's own frame stays open.
    expect(within(roomFrame(container, 'AASC')).getByText('AASC Q & A')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('frame-group-folds') ?? '[]')).toEqual(['recent:room-aasc']);
    unmount();
    const again = renderSwitcher([qa, builder, sms, exm], [roomSms, roomExm, aasc, sub]);
    expect(within(recentOf(again.container)!).queryByText('AASC Q & A')).toBeNull();
    fireEvent.click(within(recentOf(again.container)!).getByRole('button', { name: /^AASC/ }));
    expect(within(recentOf(again.container)!).getByText('AASC Q & A')).toBeInTheDocument();
  });

  it('folds a sub-room alone, leaving its parent room open', () => {
    const sub = makeRoom({ id: 'room-sub', name: 'Codex', sessionIds: ['b'], parentId: 'room-aasc', roomIndex: 3 });
    const aasc = { ...roomAasc, sessionIds: ['qa'] };
    const { container } = renderSwitcher([qa, builder, sms, exm], [roomSms, roomExm, aasc, sub]);
    const recent = recentOf(container)!;
    fireEvent.click(within(recent).getByRole('button', { name: /^Codex/ }));
    expect(within(recent).queryByText('AASC Codex Builder')).toBeNull();
    expect(within(recent).getByText('AASC Q & A')).toBeInTheDocument();
    expect(useUiStore.getState().frameGroupFolds.has('recent:room-sub')).toBe(true);
  });

  // Dec 22 2026: the header icon switches the rail's RECENT to one flat list, each copy naming its room again.
  it('switches to one flat list with the header icon, and back, remembering the choice', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const recent = () => recentOf(container)!;
    const toggle = () => within(recent()).getByRole('button', { name: /flat list|group by room/ });
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(recent().querySelector('[aria-label^="Recent: "]')).not.toBeNull();
    fireEvent.click(toggle());
    expect(useUiStore.getState().recentRoomCollapsed).toBe(false);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(recent().querySelector('[aria-label^="Recent: "]')).toBeNull();
    expect(titlesIn(recent())).toEqual(['AASC Q & A', 'AASC Codex Builder', 'SMS Fixing']);
    const card = within(recent()).getByText('SMS Fixing').closest('button') as HTMLElement;
    expect(card.querySelector('[data-testid="session-room-path"]')?.textContent).toBe('SMS OPS');
    expect(localStorage.getItem('recent-room-flat')).toBe('1');
    fireEvent.click(toggle());
    expect(recent().querySelector('[aria-label^="Recent: "]')).not.toBeNull();
    expect(localStorage.getItem('recent-room-flat')).toBe('0');
  });

  it('keeps the top bar flat: no room rows, each copy keeps its path line', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const recent = recentOf(container)!;
    expect(recent.querySelector('[aria-label^="Recent: "]')).toBeNull();
    expect(within(recent).queryByRole('button', { name: /flat list|group by room/ })).toBeNull();
    const card = within(recent).getByText('SMS Fixing').closest('button') as HTMLElement;
    expect(card.querySelector('[data-testid="session-room-path"]')?.textContent).toBe('SMS OPS');
  });

  it('leaves out a session that only restarted (fresh lastActivityAt, no work)', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    expect(titlesIn(recentOf(container)!)).not.toContain('Exmouth');
    expect(titlesIn(roomFrame(container, 'EXMOUTH'))).toEqual(['Exmouth']);
  });

  it('is absent when nothing is recent', () => {
    const { container } = renderSwitcher([exm]);
    expect(recentOf(container)).toBeNull();
  });

  it('has a collapse toggle and nothing else — no grip, no ▲▼, no kill-all', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const recent = recentOf(container)!;
    expect(within(recent).getByRole('button', { name: 'Collapse Recent' })).toBeInTheDocument();
    expect(recent.querySelector('[class*="roomDragHandle"]')).toBeNull();
    expect(recent.querySelector('[class*="roomMoveToggle"]')).toBeNull();
    expect(recent.querySelector('[class*="roomKillToggle"]')).toBeNull();
  });

  it('Put down hides a RECENT card for today and keeps it in its room; Put back returns it (Nov 23 2026)', () => {
    act(() => { useRecentPutDownStore.getState().putBackAll(); });
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const recent = () => recentOf(container)!;
    // The put-down control is only on RECENT's copies, never on the room cards.
    expect(within(roomFrame(container, 'AASC')).queryAllByLabelText('Put down from Recent for today')).toHaveLength(0);
    fireEvent.click(putDownOf(recent(), 'AASC Codex Builder'));
    expect(titlesIn(recent())).toEqual(['AASC Q & A', 'SMS Fixing']);
    expect(titlesIn(roomFrame(container, 'AASC'))).toContain('AASC Codex Builder');
    // The header counts it and puts it back.
    fireEvent.click(within(recent()).getByRole('button', { name: '1 put down from Recent today' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'AASC Codex Builder' }));
    expect(titlesIn(recent())).toEqual(['AASC Q & A', 'AASC Codex Builder', 'SMS Fixing']);
    expect(within(recent()).queryByRole('button', { name: /put down from Recent/ })).toBeNull();
  });

  it('Put down is its own keyboard button beside the card, not inside it, and does not open the card (Nov 24 2026)', () => {
    act(() => { useRecentPutDownStore.getState().putBackAll(); });
    const onSwitch = vi.fn();
    const { container } = renderSwitcher([qa, builder, sms, exm], allRooms, onSwitch);
    const control = putDownOf(recentOf(container)!, 'AASC Codex Builder');
    // A real button, reachable by Tab, never nested in the card's own <button>.
    expect(control.tagName).toBe('BUTTON');
    expect(control).toHaveAttribute('type', 'button');
    expect(control.parentElement!.closest('button')).toBeNull();
    // The hint comes from the shared Tooltip on focus too, not a native title.
    expect(control).not.toHaveAttribute('title');
    act(() => { control.focus(); });
    expect(document.activeElement).toBe(control);
    fireEvent.click(control);
    expect(onSwitch).not.toHaveBeenCalled();
    expect(titlesIn(recentOf(container)!)).toEqual(['AASC Q & A', 'SMS Fixing']);
    act(() => { useRecentPutDownStore.getState().putBackAll(); });
  });

  it('Alert on: a card that needs you rings; not the open card, not one without Alert (Nov 23 2026)', () => {
    const asking = { ...builder, status: 'approval' as const, alerted: true };
    const quiet = { ...sms, status: 'approval' as const };
    const openOne = { ...qa, status: 'approval' as const, alerted: true };
    const { container } = renderSwitcher([openOne, asking, quiet, exm]);
    const ringOf = (title: string) => within(roomFrame(container, title === 'SMS Fixing' ? 'SMS OPS' : 'AASC')).getByText(title).closest('button')!.getAttribute('data-alerting');
    expect(ringOf('AASC Codex Builder')).toBe('true');
    expect(ringOf('SMS Fixing')).toBeNull();
    expect(ringOf('AASC Q & A')).toBeNull();
  });

  it('keeps RECENT (empty) while every recent session is put down, so they can be put back', () => {
    act(() => { useRecentPutDownStore.getState().putBackAll(); });
    const { container } = renderSwitcher([qa, exm]);
    fireEvent.click(within(recentOf(container)!).getByLabelText('Put down from Recent for today'));
    expect(titlesIn(recentOf(container)!)).toEqual([]);
    expect(within(recentOf(container)!).getByRole('button', { name: '1 put down from Recent today' })).toBeInTheDocument();
    act(() => { useRecentPutDownStore.getState().putBackAll(); });
  });

  it('is not part of room reordering: ▲ on the first real room stays disabled', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    expect(screen.getByRole('button', { name: 'Move room SMS OPS up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move room AASC down' })).toBeDisabled();
    expect(framesOf(container)).toHaveLength(4);
  });

  it('collapses to a count, and remembers it through the ui store', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    fireEvent.click(within(recentOf(container)!).getByRole('button', { name: 'Collapse Recent' }));
    expect(useUiStore.getState().recentRoomCollapsed).toBe(true);
    const recent = recentOf(container)!;
    expect(titlesIn(recent)).toEqual([]);
    expect(recent.querySelector('[class*="roomCollapsedCount"]')!.textContent).toBe('3');
    expect(within(recent).getByRole('button', { name: 'Expand Recent' })).toHaveAttribute('aria-expanded', 'false');
  });

  describe('10 or 20', () => {
    /** `n` sessions that all worked, newest first (one minute apart), in one room. */
    const many = (n: number) => Array.from({ length: n }, (_, i) =>
      makeSession({ sessionId: `m${i}`, title: `Worked ${i}`, ...worked(i + 1) }));
    const roomOf = (sessions: Session[]) => [makeRoom({ id: 'room-m', name: 'MANY', sessionIds: sessions.map((s) => s.sessionId), roomIndex: 0 })];
    const showMore = (frame: HTMLElement) => within(frame).queryByRole('button', { name: 'Show the 20 most recent' });

    it('shows 10, and extends to 20 with the header toggle, remembered in the ui store', () => {
      const sessions = many(25);
      const { container } = renderSwitcher(sessions, roomOf(sessions));
      expect(titlesIn(recentOf(container)!)).toHaveLength(10);
      expect(recentOf(container)!.getAttribute('title')).toMatch(/^Recent: the 10 most recently active sessions\./);

      fireEvent.click(showMore(recentOf(container)!)!);
      expect(useUiStore.getState().recentRoomExpanded).toBe(true);
      const recent = recentOf(container)!;
      expect(titlesIn(recent)).toHaveLength(20);
      expect(titlesIn(recent)).toContain('Worked 19');
      expect(recent.getAttribute('title')).toMatch(/^Recent: the 20 most recently active sessions\./);

      const fold = within(recent).getByRole('button', { name: 'Show only the 10 most recent' });
      expect(fold).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(fold);
      expect(titlesIn(recentOf(container)!)).toHaveLength(10);
      expect(useUiStore.getState().recentRoomExpanded).toBe(false);
    });

    it('offers no toggle when 10 or fewer sessions qualify: there is nothing more to show', () => {
      const sessions = many(10);
      const { container } = renderSwitcher(sessions, roomOf(sessions));
      expect(showMore(recentOf(container)!)).toBeNull();
      expect(within(recentOf(container)!).queryByRole('button', { name: 'Show only the 10 most recent' })).toBeNull();
    });

    it('hides the toggle while the frame is folded', () => {
      const sessions = many(15);
      const { container } = renderSwitcher(sessions, roomOf(sessions));
      fireEvent.click(within(recentOf(container)!).getByRole('button', { name: 'Collapse Recent' }));
      expect(showMore(recentOf(container)!)).toBeNull();
    });
  });

  describe('sort: active or created (Dec 18 2026)', () => {
    // Worked order: Busy (1 min) → Mid (5) → Fresh (9). Created order: Fresh → Mid → Busy.
    const busy = makeSession({ sessionId: 'o1', title: 'Busy old', startedAt: NOW - 600 * MIN, ...worked(1) });
    const mid = makeSession({ sessionId: 'o2', title: 'Mid', startedAt: NOW - 300 * MIN, ...worked(5) });
    const fresh = makeSession({ sessionId: 'o3', title: 'Fresh', startedAt: NOW - 20 * MIN, ...worked(9) });
    const room = [makeRoom({ id: 'room-o', name: 'ORDER', sessionIds: ['o1', 'o2', 'o3'], roomIndex: 0 })];
    const toActivity = (frame: HTMLElement) => within(frame).queryByRole('button', { name: /Click to sort by recent activity/ });
    const toCreated = (frame: HTMLElement) => within(frame).queryByRole('button', { name: /Click to sort by created/ });

    it('re-orders the same sessions newest created first, and back, remembered in the ui store', () => {
      const { container } = renderSwitcher([busy, mid, fresh], room);
      expect(titlesIn(recentOf(container)!)).toEqual(['Busy old', 'Mid', 'Fresh']);
      fireEvent.click(toCreated(recentOf(container)!)!);
      expect(useUiStore.getState().recentRoomOrder).toBe('created');
      expect(localStorage.getItem('recent-room-order')).toBe('created');
      const recent = recentOf(container)!;
      expect(titlesIn(recent)).toEqual(['Fresh', 'Mid', 'Busy old']);
      expect(toActivity(recent)).toHaveAttribute('aria-pressed', 'true');
      expect(recent.getAttribute('title')).toMatch(/newest created first/);
      fireEvent.click(toActivity(recent)!);
      expect(titlesIn(recentOf(container)!)).toEqual(['Busy old', 'Mid', 'Fresh']);
    });

    it('offers no sort with a single card', () => {
      const { container } = renderSwitcher([busy], [makeRoom({ id: 'room-o', name: 'ORDER', sessionIds: ['o1'], roomIndex: 0 })]);
      expect(toCreated(recentOf(container)!)).toBeNull();
    });
  });

  it('marks only the real-room copy of the current session as aria-current', () => {
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    const marked = container.querySelectorAll('[aria-current="true"]');
    expect(marked).toHaveLength(1);
    expect(roomFrame(container, 'AASC').contains(marked[0])).toBe(true);
    // The RECENT copy still looks current.
    const copy = within(recentOf(container)!).getByText('AASC Q & A').closest('button')!;
    expect(copy.className).toMatch(/sessionTabCardCurrent/);
  });

  it('follows the room filter like the rest of the list', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['room-sms']) });
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    expect(titlesIn(recentOf(container)!)).toEqual(['SMS Fixing']);
  });

  it('is not shown in the flat recent-activity sort', () => {
    useUiStore.setState({ sessionSortMode: 'activity' });
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    expect(recentOf(container)).toBeNull();
  });

  it('keeps a session that went quiet, however much time passes (RECENT_LIMIT, Nov 2)', () => {
    const quiet = makeSession({ sessionId: 'n', title: 'Long quiet', ...worked(40, 29) });
    const { container } = renderSwitcher([qa, quiet], [makeRoom({ id: 'r', name: 'R', sessionIds: ['qa', 'n'] })]);
    expect(titlesIn(recentOf(container)!)).toEqual(['AASC Q & A', 'Long quiet']);
    act(() => { vi.advanceTimersByTime(120 * MIN); });
    expect(titlesIn(recentOf(container)!)).toEqual(['AASC Q & A', 'Long quiet']);
  });

  it('shows in the top-bar layout too, first', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderSwitcher([qa, builder, sms, exm]);
    expect(framesOf(container)[0]).toBe(recentOf(container));
  });

  it('a card in RECENT switches to its session like any other card', () => {
    useRoomStore.setState({ rooms: allRooms });
    const onSwitch = vi.fn();
    const sessions = [qa, builder, sms, exm];
    const { container } = render(
      <SessionSwitcher currentSession={qa} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />,
    );
    fireEvent.click(within(recentOf(container)!).getByText('SMS Fixing').closest('button')!);
    expect(onSwitch).toHaveBeenCalledWith('sms');
  });
});

/**
 * The built-in PINNED frame: every pinned session in one frame above RECENT, each
 * also in its own room. It folds from its header (no hide toggle since Dec 16 2026); its
 * header folds it. The rules are sessionStrip.test.ts's; this block covers the render.
 */
describe('SessionSwitcher — built-in PINNED frame', () => {
  const makeSession = (over: Partial<Session> & { sessionId: string }): Session => ({
    title: over.sessionId,
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'idle',
    startedAt: 0,
    lastActivityAt: 0,
    events: [],
    promptHistory: [],
    ...over,
  } as Session);

  const exm3d = makeSession({ sessionId: 'x3', title: 'Exmouth 3D', pinned: true });
  const krt = makeSession({ sessionId: 'krt', title: 'Exmouth KRT', pinned: true });
  const sms = makeSession({ sessionId: 'sms', title: 'SMS', pinned: true });
  const phone = makeSession({ sessionId: 'ph', title: 'AASC Phone APP' });
  const roomExm = { id: 'room-exm', name: 'EXMOUTH', sessionIds: ['x3', 'krt'], collapsed: false, createdAt: 0, listOrder: 0 } as Room;
  const roomOps = { id: 'room-ops', name: 'SMS OPS', sessionIds: ['sms'], collapsed: false, createdAt: 0, listOrder: 1 } as Room;
  const roomAasc = { id: 'room-aasc', name: 'AASC', sessionIds: ['ph'], collapsed: false, createdAt: 0, listOrder: 2 } as Room;
  const allRooms = [roomExm, roomOps, roomAasc];
  const everyone = [phone, exm3d, krt, sms];

  function renderSwitcher(sessions: Session[] = everyone, current: Session = sessions[0]) {
    useRoomStore.setState({ rooms: allRooms });
    return render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map(sessions.map((s) => [s.sessionId, s]))}
        onSwitch={vi.fn()}
      />,
    );
  }

  const framesOf = (container: HTMLElement) =>
    [...container.querySelectorAll(':scope [class*="sessionTabStrip"] > [class*="sessionTabRoomGroup"]')] as HTMLElement[];
  const pinnedOf = (container: HTMLElement) =>
    container.querySelector('[class*="pinnedRoomGroup"]') as HTMLElement | null;
  const titlesIn = (frame: HTMLElement) =>
    [...frame.querySelectorAll('[class*="sessionTabTitle"]')].map((el) => el.textContent);
  const roomFrame = (container: HTMLElement, name: string) =>
    framesOf(container).find((f) => f.getAttribute('title') === name) as HTMLElement;

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(), recentRoomCollapsed: false,
      pinnedRoomCollapsed: false, pinnedRoomFlat: false,
    });
  });

  afterEach(() => {
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({
      navPosition: 'top', selectedRoomIds: new Set(), sessionSortMode: 'room',
      pinnedRoomCollapsed: false, pinnedRoomFlat: false,
    });
    localStorage.removeItem('pinned-room-flat');
  });

  it('sits above every other frame and lists every pinned session', () => {
    const { container } = renderSwitcher();
    const frames = framesOf(container);
    expect(frames[0]).toBe(pinnedOf(container));
    expect(within(frames[0]).getByText('Pinned')).toBeInTheDocument();
    expect([...titlesIn(frames[0])].sort()).toEqual(['Exmouth 3D', 'Exmouth KRT', 'SMS']);
  });

  it('sits above RECENT', () => {
    const now = Date.now();
    const working = { ...phone, status: 'working' as const, events: [{ type: 'UserPromptSubmit', timestamp: now, detail: '' }], promptHistory: [{ text: 'go', timestamp: now }] } as Session;
    const { container } = renderSwitcher([working, exm3d, krt, sms]);
    const frames = framesOf(container);
    expect(frames[0]).toBe(pinnedOf(container));
    expect(frames[1].className).toMatch(/recentRoomGroup/);
  });

  it('keeps each pinned session in its own room too, under the same number', () => {
    const { container } = renderSwitcher();
    const pinned = pinnedOf(container)!;
    const exm = roomFrame(container, 'EXMOUTH');
    expect([...titlesIn(exm)].sort()).toEqual(['Exmouth 3D', 'Exmouth KRT']);
    const numberIn = (frame: HTMLElement, title: string) =>
      within(frame).getByText(title).closest('button')!.querySelector('[class*="sessionTabIndex"]')!.textContent;
    expect(numberIn(pinned, 'Exmouth KRT')).toBe(numberIn(exm, 'Exmouth KRT'));
  });

  it('has a collapse toggle and nothing else: no grip, no ▲▼, no kill-all', () => {
    const { container } = renderSwitcher();
    const pinned = pinnedOf(container)!;
    expect(within(pinned).getByRole('button', { name: 'Collapse Pinned' })).toBeInTheDocument();
    expect(pinned.querySelector('[class*="roomDragHandle"]')).toBeNull();
    expect(pinned.querySelector('[class*="roomMoveToggle"]')).toBeNull();
    expect(pinned.querySelector('[class*="roomKillToggle"]')).toBeNull();
  });

  it('is not part of room reordering: ▲ on the first real room stays disabled', () => {
    renderSwitcher();
    expect(screen.getByRole('button', { name: 'Move room EXMOUTH up' })).toBeDisabled();
  });

  it('folds to a count, and remembers it through the ui store', () => {
    const { container } = renderSwitcher();
    fireEvent.click(within(pinnedOf(container)!).getByRole('button', { name: 'Collapse Pinned' }));
    expect(useUiStore.getState().pinnedRoomCollapsed).toBe(true);
    const pinned = pinnedOf(container)!;
    expect(titlesIn(pinned)).toEqual([]);
    expect(pinned.querySelector('[class*="roomCollapsedCount"]')!.textContent).toBe('3');
    expect(within(pinned).getByRole('button', { name: 'Expand Pinned' })).toHaveAttribute('aria-expanded', 'false');
  });

  // Dec 16 2026: the toolbar's "Pinned room" hide toggle is gone. A frame hidden by one click looked lost; PINNED
  // now folds like RECENT and CENTRAL and is always drawn while a listed session is pinned.
  it('has no hide toggle: the frame is there whenever a listed session is pinned', () => {
    const { container } = renderSwitcher();
    expect(screen.queryByRole('button', { name: 'Pinned room' })).toBeNull();
    expect(pinnedOf(container)).not.toBeNull();
  });

  it('the hide toggle stays removed: no store flag, no saved key, no tooltip', () => {
    expect('pinnedRoomHidden' in useUiStore.getState()).toBe(false);
    expect('togglePinnedRoomHidden' in useUiStore.getState()).toBe(false);
    const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8');
    for (const rel of ['../../stores/uiStore.ts', '../../hooks/useSessionStrip.ts', './SessionSwitcher.tsx', './RailFrames.tsx', './useRailDrag.ts', '../../lib/tooltips.ts']) {
      expect(read(rel), rel).not.toMatch(/pinned-room-hidden|pinnedRoomHidden|pinnedRoomShown|pinnedRoomEmpty/);
    }
  });

  it('with nothing pinned there is no frame', () => {
    const unpinned = everyone.map((s) => ({ ...s, pinned: false }));
    const { container } = renderSwitcher(unpinned);
    expect(pinnedOf(container)).toBeNull();
  });

  it('drops a session that is unpinned', () => {
    const { container, rerender } = renderSwitcher();
    const next = everyone.map((s) => (s.sessionId === 'sms' ? { ...s, pinned: false } : s));
    rerender(
      <SessionSwitcher currentSession={next[0]} sessions={new Map(next.map((s) => [s.sessionId, s]))} onSwitch={vi.fn()} />,
    );
    expect(titlesIn(pinnedOf(container)!)).not.toContain('SMS');
  });

  it('marks only the real-room copy of the current session as aria-current', () => {
    const { container } = renderSwitcher(everyone, krt);
    const marked = container.querySelectorAll('[aria-current="true"]');
    expect(marked).toHaveLength(1);
    expect(roomFrame(container, 'EXMOUTH').contains(marked[0])).toBe(true);
    const copy = within(pinnedOf(container)!).getByText('Exmouth KRT').closest('button')!;
    expect(copy.className).toMatch(/sessionTabCardCurrent/);
  });

  it('follows the room filter like the rest of the list', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['room-ops']) });
    const { container } = renderSwitcher();
    expect(titlesIn(pinnedOf(container)!)).toEqual(['SMS']);
  });

  it('is not in the activity view', () => {
    useUiStore.setState({ sessionSortMode: 'activity' });
    const { container } = renderSwitcher();
    expect(pinnedOf(container)).toBeNull();
  });

  describe('in the Projects view', () => {
    beforeEach(() => useUiStore.setState({ sessionSortMode: 'project' }));
    afterEach(() => useUiStore.setState({ sessionSortMode: 'room' }));

    it('goes first, above the project frames, and says its cards are also in their projects', () => {
      const { container } = renderSwitcher();
      expect(framesOf(container)[0]).toBe(pinnedOf(container));
      expect(titlesIn(pinnedOf(container)!)).toEqual(['Exmouth 3D', 'Exmouth KRT', 'SMS']);
      expect(pinnedOf(container)!.getAttribute('title')).toContain('also listed in its own project');
    });

  });

  it('shows in the top-bar layout too, first', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderSwitcher();
    expect(framesOf(container)[0]).toBe(pinnedOf(container));
  });

  // The rail heading `Sessions 📞N 🔔 VIEW +` (Dec 24 2026): in a narrow rail (a container query on the heading,
  // below ~300px) the View trigger is its icon alone, so "Sessions" shows whole at the default 230px; wider, it is the
  // word and its chevron. Both parts are in the DOM and CSS picks one (SessionSwitcher.railHeading.css.test.ts); the
  // name (aria-label) and the description (title) are the same either way. The top bar keeps icon, word and chevron.
  it('the rail View trigger carries an icon-only form for a narrow rail, and keeps its name and description', () => {
    const trigger = () => screen.getByRole('button', { name: /^View:/ });
    const { unmount } = renderSwitcher();
    const icon = trigger().querySelector('[class*="railViewIcon"]');
    const word = trigger().querySelector('[class*="railViewWord"]');
    expect(icon?.querySelector('svg')).toBeTruthy();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(word?.textContent).toBe('View');
    expect(trigger().getAttribute('title')).toMatch(/Grouping/);
    unmount();
    useUiStore.setState({ navPosition: 'top' });
    renderSwitcher();
    expect(trigger().querySelector('[class*="railViewIcon"]')).toBeNull();
    expect(trigger().querySelectorAll('svg').length).toBe(2); // the leading icon and the chevron
  });

  // The strip renders in a popped-out session window too, and so does PINNED,
  // although the + / recent-directories pair stays in the main window.
  it('keeps PINNED in a popped-out session window', () => {
    const before = window.location.href;
    window.history.replaceState({}, '', '/?popout=session&sessionId=ph');
    try {
      const { container } = renderSwitcher();
      expect(pinnedOf(container)).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'New session or room' })).toBeNull();
    } finally {
      window.history.replaceState({}, '', before);
    }
  });

  // Drag to reorder PINNED (Nov 18 2026): the cards come in pinOrder, a drag sends the new order.
  describe('drag to reorder', () => {
    const placed = [
      { ...exm3d, pinOrder: 3 },
      { ...krt, pinOrder: 1 },
      { ...sms, pinOrder: 2 },
      phone,
    ] as Session[];
    const slotsOf = (frame: HTMLElement) => [...frame.querySelectorAll('[data-pinned-slot]')] as HTMLElement[];

    it('lists the pinned cards in their pinOrder, each in a draggable slot', () => {
      const { container } = renderSwitcher(placed, phone);
      const frame = pinnedOf(container)!;
      // Dec 19 2026: under their rooms; pinOrder holds inside each room.
      expect(titlesIn(frame)).toEqual(['Exmouth KRT', 'Exmouth 3D', 'SMS']);
      expect(slotsOf(frame).map((el) => el.dataset.pinnedSlot)).toEqual(['krt', 'x3', 'sms']);
    });

    it('a mouse drag from a card down past another sends the new order', () => {
      const setPinnedOrder = vi.fn();
      useSessionStore.setState({ setPinnedOrder } as never);
      const { container } = renderSwitcher(placed, phone);
      const slots = slotsOf(pinnedOf(container)!);
      slots.forEach((el, i) => {
        el.getBoundingClientRect = () => ({ top: i * 50, bottom: i * 50 + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: i * 50, toJSON: () => ({}) }) as DOMRect;
      });
      const card = within(slots[0]).getByRole('button', { name: /Exmouth KRT/ });
      fireEvent.pointerDown(card, { clientX: 20, clientY: 20, button: 0, pointerType: 'mouse' });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 40, bubbles: true, cancelable: true })); });
      expect(slots[0].className).toMatch(/pinnedCardDragging/);
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 85, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new Event('pointerup', { bubbles: true })); });
      expect(setPinnedOrder).toHaveBeenCalledWith(['x3', 'krt', 'sms']);
    });

    // Dec 19 2026: a card moves within its own room's group; dragged past it, it stops at the group's end.
    it('keeps a dragged card inside its room group', () => {
      const setPinnedOrder = vi.fn();
      useSessionStore.setState({ setPinnedOrder } as never);
      const { container } = renderSwitcher(placed, phone);
      const slots = slotsOf(pinnedOf(container)!);
      slots.forEach((el, i) => {
        el.getBoundingClientRect = () => ({ top: i * 50, bottom: i * 50 + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: i * 50, toJSON: () => ({}) }) as DOMRect;
      });
      const card = within(slots[0]).getByRole('button', { name: /Exmouth KRT/ });
      fireEvent.pointerDown(card, { clientX: 20, clientY: 20, button: 0, pointerType: 'mouse' });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 40, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 400, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new Event('pointerup', { bubbles: true })); });
      expect(setPinnedOrder).toHaveBeenCalledWith(['x3', 'krt', 'sms']);
    });

    // Dec 22 2026: flat, the cards make one list in pinOrder, each naming its room, and a drag crosses rooms.
    it('the header icon makes one flat list that a drag reorders across rooms', () => {
      const setPinnedOrder = vi.fn();
      useSessionStore.setState({ setPinnedOrder } as never);
      const { container } = renderSwitcher(placed, phone);
      const frame = pinnedOf(container)!;
      fireEvent.click(within(frame).getByRole('button', { name: 'Grouped by room. Click for one flat list' }));
      expect(useUiStore.getState().pinnedRoomFlat).toBe(true);
      expect(frame.querySelector('[aria-label^="Pinned: "]')).toBeNull();
      expect(titlesIn(frame)).toEqual(['Exmouth KRT', 'SMS', 'Exmouth 3D']);
      const card = within(frame).getByText('SMS').closest('button') as HTMLElement;
      expect(card.querySelector('[data-testid="session-room-path"]')?.textContent).toBe('SMS OPS');
      const slots = slotsOf(frame);
      slots.forEach((el, i) => {
        el.getBoundingClientRect = () => ({ top: i * 50, bottom: i * 50 + 40, left: 0, right: 200, width: 200, height: 40, x: 0, y: i * 50, toJSON: () => ({}) }) as DOMRect;
      });
      const krtCard = within(slots[0]).getByRole('button', { name: /Exmouth KRT/ });
      fireEvent.pointerDown(krtCard, { clientX: 20, clientY: 20, button: 0, pointerType: 'mouse' });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 40, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 400, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new Event('pointerup', { bubbles: true })); });
      expect(setPinnedOrder).toHaveBeenCalledWith(['sms', 'x3', 'krt']);
    });

    it('offers no drag while a room filter hides some pinned cards', () => {
      useUiStore.setState({ selectedRoomIds: new Set(['room-exm']) });
      const setPinnedOrder = vi.fn();
      useSessionStore.setState({ setPinnedOrder } as never);
      const { container } = renderSwitcher(placed, phone);
      const slots = slotsOf(pinnedOf(container)!);
      const card = within(slots[0]).getByRole('button', { name: /Exmouth KRT/ });
      fireEvent.pointerDown(card, { clientX: 20, clientY: 20, button: 0, pointerType: 'mouse' });
      act(() => { fireEvent(window, new MouseEvent('pointermove', { clientX: 20, clientY: 85, bubbles: true, cancelable: true })); });
      act(() => { fireEvent(window, new Event('pointerup', { bubbles: true })); });
      expect(setPinnedOrder).not.toHaveBeenCalled();
    });
  });
});

/**
 * The PROJECT view: one frame per project directory instead of per room, each with buttons that start
 * a new Claude / Codex session there. The grouping rules themselves are projectGroups.test.ts's; the
 * header's launch behaviour is ProjectFrameHeader.test.tsx's. This block covers how the strip puts
 * them together.
 */
describe('SessionSwitcher — project view', () => {
  const mk = (over: Partial<Session> & { sessionId: string }): Session =>
    ({
      title: over.sessionId,
      projectName: '',
      projectPath: '',
      status: 'idle',
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      ...over,
    }) as Session;

  const queueFloat = mk({ sessionId: 'a1', title: 'Queue float', projectName: 'agent-manager', projectPath: '/w/agent-manager' });
  // A trailing slash, and mid-turn so it sorts ahead of the idle one in the strip's status order.
  const pinnedKill = mk({ sessionId: 'a2', title: 'Pinned kill', projectName: 'agent-manager', projectPath: '/w/agent-manager/', status: 'working' });
  const kts = mk({ sessionId: 'k1', title: 'KTS Agent', projectName: 'kts', projectPath: '/w/kts' });
  const loose = mk({ sessionId: 'x1', title: 'Loose end', projectName: '', projectPath: '' });
  const deploy = mk({ sessionId: 'r1', title: 'Deploy', projectName: 'api', projectPath: '/srv/api', sshHost: 'build-box' });

  const makeRoom = (over: Partial<Room>): Room => ({
    id: 'room-a', name: 'Room', sessionIds: [], collapsed: false, createdAt: 0, ...over,
  });

  const realSelectSession = useSessionStore.getState().selectSession;
  let selectSession: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  function renderProjects(sessions: Session[], rooms: Room[] = []) {
    useRoomStore.setState({ rooms });
    const view = render(
      <SessionSwitcher currentSession={sessions[0]} sessions={new Map(sessions.map((s) => [s.sessionId, s]))} onSwitch={vi.fn()} />,
    );
    return {
      ...view,
      /** Same strip, a fresh sessions Map: what the store hands the switcher on every update. */
      update: (next: Session[]) =>
        view.rerender(
          <SessionSwitcher currentSession={next[0]} sessions={new Map(next.map((s) => [s.sessionId, s]))} onSwitch={vi.fn()} />,
        ),
    };
  }

  const projectFrames = (container: HTMLElement) =>
    [...container.querySelectorAll('[class*="projectGroup"]')] as HTMLElement[];
  const labelOf = (frame: HTMLElement) => frame.querySelector('[class*="sessionTabRoomGroupLabel"]')?.textContent;
  const frameLabeled = (container: HTMLElement, label: string) =>
    projectFrames(container).find((f) => labelOf(f) === label)!;
  const titlesIn = (frame: HTMLElement) =>
    [...frame.querySelectorAll('[class*="sessionTabTitle"]')].map((el) => el.textContent);
  const terminalRequests = () => fetchMock.mock.calls.filter(([url]) => url === '/api/terminals');
  /** This device as the server's presence list reports it (the chips are offered only on the host machine). */
  const thisDevice = (isLocal: boolean): DevicePresence => ({
    clientId: getClientId(),
    label: isLocal ? 'Mac' : 'iPhone',
    address: isLocal ? '127.0.0.1' : '192.168.1.20',
    isLocal,
    connections: 1,
    connectedAt: 0,
    lastSeenAt: 0,
  });

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    usePresenceStore.setState({ devices: [thisDevice(true)] });
    useSessionStore.setState({ sessions: new Map() } as never);
    selectSession = vi.fn();
    useSessionStore.setState({ selectSession } as never);
    useUiStore.setState({
      activeModal: null, roomKillTargetId: null, sessionSortMode: 'project',
      navPosition: 'left', maximized: false, navRailCollapsed: false,
      selectedRoomIds: new Set(), recentRoomCollapsed: false, collapsedProjects: new Set(),
    });
    fetchMock = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, terminalId: 'term-new' }),
    } as Response);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    useSessionStore.setState({ selectSession: realSelectSession } as never);
    usePresenceStore.setState({ devices: [] });
    vi.unstubAllGlobals();
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({
      navPosition: 'top', selectedRoomIds: new Set(), sessionSortMode: 'room', collapsedProjects: new Set(),
    });
  });

  describe('moving a frame (Dec 3 2026)', () => {
    afterEach(() => useUiStore.setState({ projectOrder: [] }));

    it('▼ moves a project below the next one, keeps the order on this device, and the room drag handle is there', () => {
      const { container } = renderProjects([kts, queueFloat, deploy]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'api@build-box', 'kts']);
      expect(within(frameLabeled(container, 'kts')).getByRole('button', { name: 'Move project kts down' })).toBeDisabled();
      expect(frameLabeled(container, 'kts').querySelector('[title="Drag to reorder kts"]')).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Move project agent-manager down' }));
      expect(projectFrames(container).map(labelOf)).toEqual(['api@build-box', 'agent-manager', 'kts']);
      expect(JSON.parse(localStorage.getItem('project-order')!)).toHaveLength(3);
    });

    it('offers no move controls while a search hides frames', () => {
      useUiStore.setState({ projectOrder: [] });
      const { container } = renderProjects([kts, queueFloat]);
      fireEvent.change(screen.getByRole('textbox', { name: /search sessions/i }), { target: { value: 'kts' } });
      expect(container.querySelector('[aria-label^="Move project"]')).toBeNull();
    });
  });

  describe('the frames', () => {
    it('draws one frame per project, alphabetical, each named for its project', () => {
      const { container } = renderProjects([kts, queueFloat, deploy]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'api@build-box', 'kts']);
    });

    it("lists a project's sessions in its frame, trailing-slash spellings together", () => {
      const { container } = renderProjects([queueFloat, pinnedKill, kts]);
      expect(titlesIn(frameLabeled(container, 'agent-manager'))).toEqual(['Pinned kill', 'Queue float']);
      expect(titlesIn(frameLabeled(container, 'kts'))).toEqual(['KTS Agent']);
    });

    it('lists the current session like any other', () => {
      const { container } = renderProjects([queueFloat, kts]);
      const current = container.querySelector('[aria-current="true"]')!;
      expect(frameLabeled(container, 'agent-manager').contains(current)).toBe(true);
    });

    it('leaves a session with no project path as a plain card after the frames', () => {
      const { container } = renderProjects([queueFloat, loose]);
      const strip = container.querySelector('[class*="sessionTabStrip"]')!;
      const last = strip.lastElementChild as HTMLElement;
      expect(projectFrames(container)).toHaveLength(1);
      // The card's peek tooltip wraps it (Oct 23 2026): the strip's last item is that wrapper.
      // Since Dec 15 2026 a running card sits in a host beside its Kill button.
      const trigger = last.matches('[class*="sessionTabTrigger"]') ? last : (last.firstElementChild as HTMLElement);
      expect(trigger.matches('[class*="sessionTabTrigger"]')).toBe(true);
      expect(trigger.firstElementChild?.matches('[class*="sessionTabCard"]')).toBe(true);
      expect(last.textContent).toContain('Loose end');
    });

    it('names each frame as a group for assistive technology', () => {
      renderProjects([queueFloat, kts]);
      expect(screen.getByRole('group', { name: 'Project agent-manager' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Project kts' })).toBeInTheDocument();
    });

    it("puts the full path in the frame's title, with the host when it is another machine", () => {
      const { container } = renderProjects([queueFloat, deploy]);
      expect(frameLabeled(container, 'agent-manager').getAttribute('title')).toBe('/w/agent-manager');
      expect(frameLabeled(container, 'api@build-box').getAttribute('title')).toBe('build-box:/srv/api');
    });

    it('gives neighbouring projects different colours', () => {
      const { container } = renderProjects([queueFloat, kts, deploy]);
      const colours = projectFrames(container).map((f) => f.style.getPropertyValue('--room-color'));
      expect(colours.every(Boolean)).toBe(true);
      expect(new Set(colours).size).toBe(colours.length);
    });

    it('is the same in the top bar', () => {
      useUiStore.setState({ navPosition: 'top' });
      const { container } = renderProjects([queueFloat, kts]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'kts']);
    });

    // The strip skips regrouping while nothing it watches has changed, so these change ONLY the one
    // field under test: with projectName changing too, the strip would regroup for that reason alone.
    it('moves a session to its new project when only its directory changes', () => {
      const { container, update } = renderProjects([queueFloat, kts]);
      expect(titlesIn(frameLabeled(container, 'kts'))).toEqual(['KTS Agent']);
      update([queueFloat, { ...kts, projectPath: '/w/agent-manager' }]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager']);
      expect(titlesIn(frameLabeled(container, 'agent-manager')).sort()).toEqual(['KTS Agent', 'Queue float']);
    });

    it('moves a session to the other machine\'s frame when only its host changes', () => {
      const { container, update } = renderProjects([queueFloat, kts]);
      update([queueFloat, { ...kts, sshHost: 'build-box' }]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'kts@build-box']);
      expect(titlesIn(frameLabeled(container, 'kts@build-box'))).toEqual(['KTS Agent']);
    });
  });

  describe('instead of rooms', () => {
    const rooms = [makeRoom({ id: 'room-1', name: 'SMS OPS', sessionIds: ['a1', 'k1'], roomIndex: 0 })];

    it('draws no room frames, whatever rooms exist', () => {
      const { container } = renderProjects([queueFloat, kts], rooms);
      expect(container.querySelector('[title="SMS OPS"]')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Move room/ })).toBeNull();
    });

    it('draws the RECENT frame above the project frames, saying its cards are also in their projects', () => {
      const working = mk({ sessionId: 'a3', title: 'Busy', projectName: 'agent-manager', projectPath: '/w/agent-manager', status: 'working', lastActivityAt: Date.now() });
      const { container } = renderProjects([working], rooms);
      const recent = container.querySelector('[class*="recentRoomGroup"]') as HTMLElement | null;
      expect(recent).not.toBeNull();
      expect(recent!.getAttribute('title')).toContain('also listed in its own project');
      expect(titlesIn(recent!)).toEqual(['Busy']);
      // Still in its project frame too.
      expect(titlesIn(frameLabeled(container, 'agent-manager'))).toEqual(['Busy']);
      const strip = container.querySelector('[class*="sessionTabStrip"]')!;
      expect(strip.firstElementChild).toBe(recent);
    });

    it('still narrows to the rooms picked in the room filter', () => {
      useUiStore.setState({ selectedRoomIds: new Set(['room-1']) });
      const { container } = renderProjects([queueFloat, kts, deploy], rooms);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'kts']);
    });
  });

  describe('folding a project', () => {
    it('hides its sessions behind a count, keeps the launch buttons, and remembers it', () => {
      const { container } = renderProjects([queueFloat, pinnedKill, kts]);
      const frame = frameLabeled(container, 'agent-manager');
      fireEvent.click(within(frame).getByRole('button', { name: 'Collapse project agent-manager' }));

      expect(useUiStore.getState().collapsedProjects.has('localhost|/w/agent-manager')).toBe(true);
      expect(titlesIn(frame)).toEqual([]);
      expect(frame.querySelector('[class*="roomCollapsedCount"]')?.textContent).toBe('2');
      expect(within(frame).getByRole('button', { name: 'New Claude session in agent-manager' })).toBeInTheDocument();
      expect(titlesIn(frameLabeled(container, 'kts'))).toEqual(['KTS Agent']); // the others stay open
    });

    it('unfolds again', () => {
      const { container } = renderProjects([queueFloat, kts]);
      const toggle = () => within(frameLabeled(container, 'agent-manager'));
      fireEvent.click(toggle().getByRole('button', { name: 'Collapse project agent-manager' }));
      fireEvent.click(toggle().getByRole('button', { name: 'Expand project agent-manager' }));
      expect(titlesIn(frameLabeled(container, 'agent-manager'))).toEqual(['Queue float']);
      expect(useUiStore.getState().collapsedProjects.size).toBe(0);
    });

    it('opens folded when it was left folded', () => {
      useUiStore.setState({ collapsedProjects: new Set(['localhost|/w/kts']) });
      const { container } = renderProjects([queueFloat, kts]);
      expect(titlesIn(frameLabeled(container, 'kts'))).toEqual([]);
      expect(titlesIn(frameLabeled(container, 'agent-manager'))).toEqual(['Queue float']);
    });
  });

  describe('quick launch', () => {
    it('offers Claude and Codex in every frame on this machine, and none on another', () => {
      const { container } = renderProjects([queueFloat, deploy]);
      const local = within(frameLabeled(container, 'agent-manager'));
      expect(local.getByRole('button', { name: 'New Claude session in agent-manager' })).toBeInTheDocument();
      expect(local.getByRole('button', { name: 'New Codex session in agent-manager' })).toBeInTheDocument();
      expect(within(frameLabeled(container, 'api@build-box')).queryByRole('button', { name: /^New / })).toBeNull();
    });

    it('asks the server for a NEW session of that CLI in that project, and selects it', async () => {
      const { container } = renderProjects([queueFloat, kts]);
      fireEvent.click(within(frameLabeled(container, 'kts')).getByRole('button', { name: 'New Codex session in kts' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }));

      await vi.waitFor(() => expect(selectSession).toHaveBeenCalledWith('term-new'));
      // Only this feature's request: an earlier block's debounced queue push can land in the same stub.
      expect(terminalRequests()).toHaveLength(1);
      const [url, init] = terminalRequests()[0];
      expect(url).toBe('/api/terminals');
      expect(JSON.parse(String(init?.body))).toEqual({ workingDir: '/w/kts', command: 'codex', forceNew: true, requireExistingDir: true });
    });

    it('offers none to a phone: a session started from there is hidden from it, so each tap would start a PTY it cannot see', () => {
      usePresenceStore.setState({ devices: [thisDevice(false)] });
      const { container } = renderProjects([queueFloat, kts]);
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'kts']); // the frames themselves are still there
      expect(screen.queryByRole('button', { name: /^New .* session in/ })).toBeNull();
    });

    it("launches in the path a session really used, as it stored it — not the tidied key the frame is grouped by", async () => {
      const { container } = renderProjects([pinnedKill]); // only the '/w/agent-manager/' session
      fireEvent.click(within(frameLabeled(container, 'agent-manager')).getByRole('button', { name: 'New Claude session in agent-manager' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }));
      await vi.waitFor(() => expect(terminalRequests()).toHaveLength(1));
      expect(JSON.parse(String(terminalRequests()[0][1]?.body)).workingDir).toBe('/w/agent-manager/');
    });

    it('offers a folder the server would refuse (`site (old)`) as a disabled chip that says why, and sends nothing', () => {
      const awkward = mk({ sessionId: 'w1', title: 'Old site', projectName: 'site (old)', projectPath: '/w/site (old)' });
      const { container } = renderProjects([awkward]);
      const chip = within(frameLabeled(container, 'site (old)')).getByRole('button', { name: 'New Claude session in site (old)' });
      expect(chip).toHaveAttribute('aria-disabled', 'true');
      expect(chip.getAttribute('title')).toContain('( )');
      fireEvent.click(chip);
      expect(terminalRequests()).toHaveLength(0);
    });

    // The session the server starts has no room, and the strip under a room filter shows only sessions in the
    // selected rooms: before the new session joined its project's room it never appeared, the header switched to
    // it, and a user who thought the click had failed clicked again and started a second PTY.
    it('shows the session a chip started even with a room filter on', async () => {
      const ops = makeRoom({ id: 'room-ops', name: 'OPS', sessionIds: ['k1'], roomIndex: 0 });
      useUiStore.setState({ selectedRoomIds: new Set(['room-ops']) });
      const { container, update } = renderProjects([kts], [ops]);
      expect(titlesIn(frameLabeled(container, 'kts'))).toEqual(['KTS Agent']);

      fireEvent.click(within(frameLabeled(container, 'kts')).getByRole('button', { name: 'New Claude session in kts' }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }));
      await vi.waitFor(() => expect(selectSession).toHaveBeenCalledWith('term-new'));
      await vi.waitFor(() => expect(useRoomStore.getState().rooms[0].sessionIds).toContain('term-new'));

      // The card arrives over the WebSocket, with the project's path and no room of its own.
      const started = mk({ sessionId: 'term-new', title: 'Fresh one', projectName: 'kts', projectPath: '/w/kts', status: 'connecting' });
      act(() => update([kts, started]));
      expect(titlesIn(frameLabeled(container, 'kts')).sort()).toEqual(['Fresh one', 'KTS Agent']);
    });
  });

  describe('a frame is stable while the sessions in it change', () => {
    const colourOf = (frame: HTMLElement) => frame.style.getPropertyValue('--room-color');

    it('keeps its place and its colour when sessions with another name for the folder come and go', () => {
      // The server names a home-directory session "Home"; a card discovered from a process is named for the
      // folder. A label drawn from those names flipped, and the frame — sorted by it — jumped past its neighbour.
      const lz = mk({ sessionId: 'lz', title: 'LZ', projectName: 'lz', projectPath: '/Users/lz' });
      const me1 = mk({ sessionId: 'me1', title: 'Me 1', projectName: 'me', projectPath: '/Users/me' });
      const me2 = mk({ sessionId: 'me2', title: 'Me 2', projectName: 'me', projectPath: '/Users/me' });
      const { container, update } = renderProjects([lz, me1, me2]);
      const before = projectFrames(container).map((f) => [labelOf(f), colourOf(f)]);
      expect(before.map(([label]) => label)).toEqual(['lz', 'me']);

      const home1 = mk({ sessionId: 'h1', title: 'Home 1', projectName: 'Home', projectPath: '/Users/me' });
      const home2 = mk({ sessionId: 'h2', title: 'Home 2', projectName: 'Home', projectPath: '/Users/me' });
      act(() => update([lz, me1, me2, home1, home2]));

      expect(projectFrames(container).map((f) => [labelOf(f), colourOf(f)])).toEqual(before);
    });

    it('keeps a project\'s colour when the room filter hides the project it was colliding with', () => {
      // Two directories whose hashed colours collide: one of them is moved to the next free colour.
      const seen = new Map<number, string>();
      let pair: [string, string] | null = null;
      for (let n = 0; n < 200 && !pair; n++) {
        const path = `/w/project-${n}`;
        const colour = projectColorIndex(`localhost|${path}`, 8);
        const earlier = seen.get(colour);
        if (earlier) pair = [earlier, path];
        else seen.set(colour, path);
      }
      expect(pair).not.toBeNull();
      const [first, second] = [...pair!].sort((a, b) => (`localhost|${a}` < `localhost|${b}` ? -1 : 1));
      const sFirst = mk({ sessionId: 'f1', title: 'First', projectName: 'first', projectPath: first });
      const sSecond = mk({ sessionId: 's1', title: 'Second', projectName: 'second', projectPath: second });

      const { container, update } = renderProjects([sFirst, sSecond]);
      const unfiltered = colourOf(projectFrames(container).find((f) => f.getAttribute('title') === second)!);

      // A room that holds only the second project's session: the first is filtered out.
      useRoomStore.setState({ rooms: [makeRoom({ id: 'room-only-second', name: 'ONLY', sessionIds: ['s1'], roomIndex: 0 })] });
      act(() => useUiStore.setState({ selectedRoomIds: new Set(['room-only-second']) }));
      act(() => update([sFirst, sSecond]));

      const frames = projectFrames(container);
      expect(frames).toHaveLength(1);
      expect(colourOf(frames[0])).toBe(unfiltered);
    });
  });

  describe('switching views', () => {
    it('moves between rooms and projects from the header menu', () => {
      useUiStore.setState({ sessionSortMode: 'room' });
      const rooms = [makeRoom({ id: 'room-1', name: 'SMS OPS', sessionIds: ['a1'], roomIndex: 0 })];
      const { container } = renderProjects([queueFloat, kts], rooms);
      expect(container.querySelector('[title="SMS OPS"]')).not.toBeNull();
      expect(projectFrames(container)).toHaveLength(0);

      // The view switch is one section of the View menu now (AASC-11).
      fireEvent.click(screen.getByRole('button', { name: /^View: Rooms/ }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Projects' }));
      expect(useUiStore.getState().sessionSortMode).toBe('project');
      expect(projectFrames(container).map(labelOf)).toEqual(['agent-manager', 'kts']);
      expect(container.querySelector('[title="SMS OPS"]')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /^View: Projects/ }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Rooms' }));
      expect(useUiStore.getState().sessionSortMode).toBe('room');
      expect(projectFrames(container)).toHaveLength(0);
      expect(container.querySelector('[title="SMS OPS"]')).not.toBeNull();
    });

    it('still reaches the flat recent-activity list', () => {
      const { container } = renderProjects([queueFloat, kts]);
      fireEvent.click(screen.getByRole('button', { name: /^View: Projects/ }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'Recent activity' }));
      expect(useUiStore.getState().sessionSortMode).toBe('activity');
      expect(projectFrames(container)).toHaveLength(0);
      expect(container.querySelectorAll('[class*="sessionTabCard"]')).toHaveLength(2);
    });
  });
});


/**
 * Plan-usage chip — the CLI's plan limits at the top-left of the header. It is
 * the first child of the name row (before the status dot) and never part of the
 * meta row, whose icon count is fixed by the rail's width. See PlanUsageChip.tsx.
 */
describe('SessionSwitcher — plan usage chip', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'Queue float',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'idle',
    cliSource: 'claude',
    model: 'claude-opus-5-5',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const usage = (over: Partial<PlanUsage> = {}): PlanUsage => ({
    cli: 'claude',
    windows: [{ minutes: 300, usedPercent: 63, resetsAt: Date.now() + 72 * 60_000 }],
    asOf: Date.now(),
    ...over,
  });

  const renderSwitcher = (session: Session) =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
      />,
    );
  const nameRow = (container: HTMLElement) =>
    container.querySelector('[class*="switcherNameDisplay"]') as HTMLElement;
  const chips = (container: HTMLElement) => container.querySelectorAll('[class*="planUsageChip"]');

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(),
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  afterEach(() => {
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set() });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // AASC-11: the status dot that followed it repeated the status badge and is gone;
  // the session number is next.
  it('is the first thing in the title row, before the session number', () => {
    const { container } = renderSwitcher(makeSession({ planUsage: usage() }));
    const row = nameRow(container);
    expect(row.firstElementChild?.className).toMatch(/planUsageSlot/);
    expect(row.firstElementChild?.querySelector('[class*="planUsageChip"]')).toBeTruthy();
    expect(row.children[1].querySelector('[class*="switcherIndex"]')).toBeTruthy();
    expect(row.querySelector('[class*="switcherDot"]')).toBeNull();
  });

  it('shows the figures a session carries', () => {
    renderSwitcher(makeSession({ planUsage: usage() }));
    const group = screen.getByRole('button', { name: /^Claude plan usage: 63% of the 5-hour limit used/ });
    expect(within(group).getByText('5h')).toBeInTheDocument();
    expect(within(group).getByText('63%')).toBeInTheDocument();
  });

  it('is there as a dash, with a reason, before any report has arrived', () => {
    renderSwitcher(makeSession());
    const group = screen.getByRole('button', { name: /^Claude plan usage unavailable:/ });
    expect(within(group).getByText('—')).toBeInTheDocument();
  });

  it('is absent for a session that is not Claude or Codex, and the session number leads the row', () => {
    const { container } = renderSwitcher(makeSession({ cliSource: undefined, model: '', startupCommand: 'zsh' }));
    expect(chips(container)).toHaveLength(0);
    expect(nameRow(container).firstElementChild?.querySelector('[class*="switcherIndex"]')).toBeTruthy();
  });

  it('is never in the meta row — its icon count is what the rail width is sized for', () => {
    const { container } = renderSwitcher(makeSession({ planUsage: usage() }));
    expect(container.querySelector('[class*="switcherMeta"] [class*="planUsageChip"]')).toBeNull();
    expect(chips(container)).toHaveLength(1);
  });

  it('is the same single chip, still first in the row, in the left rail', () => {
    useUiStore.setState({ navPosition: 'left' });
    const { container } = renderSwitcher(makeSession({ planUsage: usage() }));
    expect(container.querySelector('[class*="switcherBarVertical"]')).toBeTruthy();
    expect(chips(container)).toHaveLength(1);
    // Nov 18 2026: the rail's first line is the usage line, the plan chip first in it.
    const line = nameRow(container).firstElementChild!;
    expect(line.className).toMatch(/switcherUsageLine/);
    expect(line.firstElementChild?.className).toMatch(/planUsageSlot/);
  });

  it('keeps the model · effort chip off its rail line: it sits with the session state in the meta row (Nov 29 2026)', () => {
    // Beside the plan and disk chips the 213px line left the model name 0px; the chip now has a line of its own.
    useUiStore.setState({ navPosition: 'left' });
    const { container } = renderSwitcher(makeSession({ planUsage: usage(), model: 'claude-opus-4-1', runtime: { model: 'claude-opus-4-1', modelAt: 1, effort: 'high', effortAt: 1 } } as never));
    const line = nameRow(container).firstElementChild!;
    expect(line.className).toMatch(/switcherUsageLine/);
    expect(line.querySelector('[class*="runtimeChip"]')).toBeNull();
    expect(container.querySelectorAll('[class*="runtimeChip"]')).toHaveLength(1);
    expect(container.querySelector('[class*="switcherMeta"] [class*="runtimeChip"]')).toBeTruthy();
  });

  it('keeps the model · effort chip in the meta row in the top bar', () => {
    useUiStore.setState({ navPosition: 'top' });
    const { container } = renderSwitcher(makeSession({ planUsage: usage(), model: 'claude-opus-4-1', runtime: { model: 'claude-opus-4-1', modelAt: 1, effort: 'high', effortAt: 1 } } as never));
    expect(container.querySelector('[class*="switcherUsageLine"]')).toBeNull();
    expect(container.querySelector('[class*="switcherMeta"] [class*="runtimeChip"]')).toBeTruthy();
  });

  it('follows the session it is switched to', () => {
    const { container, rerender } = renderSwitcher(makeSession({ planUsage: usage() }));
    expect(chips(container)[0].getAttribute('data-cli')).toBe('claude');
    const codex = makeSession({ sessionId: 's2', cliSource: 'codex', model: 'gpt-5', title: 'KTS' });
    rerender(
      <SessionSwitcher currentSession={codex} sessions={new Map([[codex.sessionId, codex]])} onSwitch={vi.fn()} />,
    );
    expect(chips(container)).toHaveLength(1);
    expect(chips(container)[0].getAttribute('data-cli')).toBe('codex');
    expect(chips(container)[0].getAttribute('data-state')).toBe('empty');
  });
});

// App.tsx unmounts the top bar, and with it + NEW and DIRS, while a session
// panel is open. The strip carries both as icons, so starting a session never
// means minimizing the panel first.
describe('SessionSwitcher — start a session without leaving the panel', () => {
  const session = {
    sessionId: 's1',
    title: 'Zoe',
    projectName: 'nz-property-management-website',
    projectPath: '/Users/me/nz-property-management-website',
    status: 'waiting',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
  } as Session;

  const renderSwitcher = () =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
        onClose={vi.fn()}
      />,
    );

  beforeEach(() => {
    useUiStore.setState({ activeModal: null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ paths: [] }) }));
  });

  afterEach(() => {
    useUiStore.setState({ activeModal: null });
    vi.unstubAllGlobals();
  });

  // Nov 17 2026: the bare + became the labelled ＋ New, which opens the quick-create menu (QuickCreateMenu,
  // drawn by App) instead of going straight to the nine-field form; the form is the menu's "More options…".
  it('＋ New opens the quick-create menu, and closes it again', () => {
    renderSwitcher();
    const button = screen.getByRole('button', { name: 'New session or room' });
    expect(button).toHaveTextContent('New');
    fireEvent.click(button);
    expect(useQuickCreateStore.getState().open).toBe(true);
    expect(useUiStore.getState().activeModal).toBeNull();
    fireEvent.click(button);
    expect(useQuickCreateStore.getState().open).toBe(false);
  });

  // Nov 18 2026: the recent-directories folder left this row (＋ New's menu starts a session by
  // project); in the left rail the collapse « took its slot, so it no longer wraps to a line of its own.
  it('has no recent-directories button', () => {
    renderSwitcher();
    expect(screen.queryByRole('button', { name: 'Recent directories' })).toBeNull();
  });

  // Dec 2 2026: the panel's own buttons (« · PINNED · −) moved from the View / ＋ New row to the usage line.
  it('in the left rail, Agenda then « lead the panel buttons on the usage line, and ＋ New stands alone', () => {
    const prev = useUiStore.getState().navPosition;
    useUiStore.setState({ navPosition: 'left' });
    try {
      const { container } = render(
        <SessionSwitcher currentSession={session} sessions={new Map([[session.sessionId, session]])} onSwitch={vi.fn()} onClose={vi.fn()} />,
      );
      const launch = container.querySelector('[class*="switcherLaunch"]')!;
      expect([...launch.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['New session or room']);
      const usage = container.querySelector('[class*="switcherUsageLine"] [class*="switcherPanelButtons"]')!;
      const names = [...usage.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
      // Dec 5 2026: Agenda (app-level) leads the panel's own buttons, then «.
      expect(names[0]).toMatch(/^Agenda/);
      expect(names[1]).toBe('Collapse session panel');
      expect(names[names.length - 1]).toBe('Minimize session panel');
      expect(screen.getAllByRole('button', { name: 'Minimize session panel' })).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Collapse session panel' })).toHaveLength(1);
    } finally {
      act(() => useUiStore.setState({ navPosition: prev }));
    }
  });

  it('in the top bar there is no «', () => {
    const { container } = renderSwitcher();
    expect(container.querySelector('[class*="switcherBarVertical"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collapse session panel' })).toBeNull();
  });

  // A popped-out session window renders DetailPanel too, but not AppLayout,
  // so NewSessionModal is never mounted there: a + would set activeModal and
  // show nothing. The pair is the main window's.
  it('is absent from a popped-out session window', () => {
    const before = window.location.href;
    window.history.replaceState({}, '', '/?popout=session&sessionId=s1');
    try {
      renderSwitcher();
      expect(screen.queryByRole('button', { name: 'New session or room' })).toBeNull();
    } finally {
      window.history.replaceState({}, '', before);
    }
  });

  it('＋ New is there in the left rail too', () => {
    const prev = useUiStore.getState().navPosition;
    useUiStore.setState({ navPosition: 'left' });
    try {
      const { container } = renderSwitcher();
      expect(container.querySelector('[class*="switcherBarVertical"]')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'New session or room' })).toBeInTheDocument();
    } finally {
      act(() => useUiStore.setState({ navPosition: prev }));
    }
  });
});

/**
 * Title actions — pin, rename, label, remark (and pop-out in Electron). They used to
 * sit inside the title element, so in the 213px left rail five buttons squeezed a
 * title to "Exmouth …". They are a sibling now: the rail gives them a row of their
 * own under the title, and the top bar keeps them inline.
 */
describe('SessionSwitcher — title actions row', () => {
  const session = {
    sessionId: 's1',
    title: 'Exmouth Development',
    projectName: 'exmouth',
    projectPath: '/Users/me/exmouth',
    status: 'idle',
    cliSource: 'claude',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
  } as Session;

  const renderSwitcher = () =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
      />,
    );
  const text = (c: HTMLElement) => c.querySelector('[class*="switcherNameText"]') as HTMLElement;
  // The name element (the text sits in the peek tooltip's wrapper inside it, Oct 23 2026).
  const nameOf = (c: HTMLElement) => text(c).closest('[class*="_switcherName_"]') as HTMLElement;
  const actions = (c: HTMLElement) => c.querySelector('[class*="switcherTitleActions"]') as HTMLElement | null;

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(),
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });
  afterEach(() => {
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set() });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Dec 15 2026: the title's icon row (Pin, Automation, Label, Remark, Pop out, Kill) is gone.
  it('has no title actions row for a session that is not hands off', () => {
    const { container } = renderSwitcher();
    expect(actions(container)).toBeNull();
    for (const name of ['Set session label', 'Add a session remark']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
  });

  // Nov 18 2026: rename sits by the name it renames, not in the row of actions. Dec 16 2026: Kill follows it.
  // Dec 19 2026: Pin sits between them.
  it('puts Rename right after the name, then Pin, then Kill, and nothing else inside it', () => {
    const { container } = renderSwitcher();
    const name = nameOf(container);
    const buttons = [...name.querySelectorAll('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Rename session', 'Pin session', 'Kill session']);
    fireEvent.click(buttons[0]);
    expect(screen.getByRole('textbox', { name: 'Session title' })).toBeInTheDocument();
  });

  // Oct 23 2026: the native title gave way to the session peek, whose first line is
  // the whole name (the rail may still clip a long one) and which adds the last prompts.
  it('puts the whole title in the hover peek, since the rail may still clip a long one', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { container } = renderSwitcher();
      expect(text(container).getAttribute('title')).toBeNull();
      fireEvent.mouseEnter(text(container).parentElement as HTMLElement);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(within(screen.getByRole('tooltip')).getByText('Exmouth Development')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still renames on a double-click of the title', () => {
    const { container } = renderSwitcher();
    fireEvent.doubleClick(text(container));
    expect(container.querySelector('input[class*="switcherNameInput"]')).toBeTruthy();
  });

  describe('Kill on each card (Dec 15 2026)', () => {
    const other = { ...session, sessionId: 's2', title: 'Other work' } as Session;
    const ended = { ...session, sessionId: 's3', title: 'Old one', status: 'ended' } as Session;
    const renderList = () =>
      render(
        <SessionSwitcher
          currentSession={session}
          sessions={new Map([[session.sessionId, session], [other.sessionId, other], [ended.sessionId, ended]])}
          onSwitch={vi.fn()}
        />,
      );

    it('puts a Kill button beside every running card, outside the card button, and none on an ended one', () => {
      renderList();
      const kills = screen.getAllByTestId('session-tab-kill');
      expect(kills.map((k) => k.getAttribute('data-session-id')).sort()).toEqual(['s1', 's2']);
      for (const k of kills) expect(k).toHaveAccessibleName('Kill session');
      for (const k of kills) expect(k.parentElement?.closest('button')).toBeNull();
    });

    it("opens the panel's confirm for the open session's card", () => {
      renderList();
      fireEvent.click(screen.getAllByTestId('session-tab-kill').find((k) => k.dataset.sessionId === 's1') as HTMLElement);
      expect(useUiStore.getState().activeModal).toBe(KILL_MODAL_ID);
    });

    // Dec 16 2026: Kill beside the title's Rename too, for the open session; none once it has ended.
    it("the title's Kill opens the panel's confirm; an ended session has none", () => {
      const { container, rerender } = render(
        <SessionSwitcher currentSession={session} sessions={new Map([[session.sessionId, session]])} onSwitch={vi.fn()} />,
      );
      const kill = within(nameOf(container)).getByRole('button', { name: 'Kill session' });
      fireEvent.click(kill);
      expect(useUiStore.getState().activeModal).toBe(KILL_MODAL_ID);
      act(() => useUiStore.getState().closeModal());
      rerender(<SessionSwitcher currentSession={ended} sessions={new Map([[ended.sessionId, ended]])} onSwitch={vi.fn()} />);
      expect(within(nameOf(container)).queryByRole('button', { name: 'Kill session' })).toBeNull();
    });

    it("opens the per-session confirm for another card, without switching to it", () => {
      const onSwitch = vi.fn();
      render(
        <SessionSwitcher
          currentSession={session}
          sessions={new Map([[session.sessionId, session], [other.sessionId, other]])}
          onSwitch={onSwitch}
        />,
      );
      fireEvent.click(screen.getAllByTestId('session-tab-kill').find((k) => k.dataset.sessionId === 's2') as HTMLElement);
      expect(useUiStore.getState().activeModal).toBe(SESSION_KILL_MODAL_ID);
      expect(useUiStore.getState().sessionKillTargetId).toBe('s2');
      expect(onSwitch).not.toHaveBeenCalled();
    });
  });
});

/** The model badge in the meta row: live model · effort for Claude, plain launch text otherwise. */
describe('SessionSwitcher — model · effort badge', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1', title: 'AASC', projectName: 'agent-manager', projectPath: '/Users/me/agent-manager',
    status: 'idle', startedAt: Date.now(), lastActivityAt: Date.now(),
    model: 'claude-opus-5-5', cliSource: 'claude',
    ...over,
  } as Session);
  const renderWith = (session: Session) =>
    render(
      <SessionSwitcher
        currentSession={session}
        sessions={new Map([[session.sessionId, session]])}
        onSwitch={vi.fn()}
        model={session.model}
      />,
    );

  it('shows what the CLI reports it runs on now, in place of the launch model id', () => {
    renderWith(makeSession({ runtime: { model: 'Haiku 4.5', modelAt: 2, effort: 'low', effortAt: 2 } }));
    expect(screen.getByRole('button', { name: 'Model Haiku 4.5, effort low. Context details' })).toBeInTheDocument();
    expect(screen.queryByText('claude-opus-5-5')).toBeNull();
  });

  it('follows a /model and /effort change when the session updates', () => {
    const { rerender } = renderWith(makeSession({ runtime: { model: 'Opus 5.5', modelAt: 1, effort: 'high', effortAt: 1 } }));
    const next = makeSession({ runtime: { model: 'Sonnet 5.5', modelAt: 3, effort: 'max', effortAt: 3 } });
    rerender(
      <SessionSwitcher currentSession={next} sessions={new Map([[next.sessionId, next]])} onSwitch={vi.fn()} model={next.model} />,
    );
    expect(screen.getByRole('button', { name: 'Model Sonnet 5.5, effort max. Context details' })).toBeInTheDocument();
  });

  it('a Codex session keeps its launch model as plain text', () => {
    renderWith(makeSession({ cliSource: 'codex', model: 'gpt-5-codex' }));
    expect(screen.getByText('gpt-5-codex')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: /^Model / })).toBeNull();
  });
});

/**
 * AASC-11 — the header's controls on the shared kit: Kill set apart in the title
 * row, one labelled View menu instead of six bare icons, the session number that
 * says what it is, and a pin whose state is in the glyph.
 */
describe('SessionSwitcher — AASC-11 header', () => {
  const session = {
    sessionId: 's1', title: 'AASC Q & A', projectName: 'agent-manager', projectPath: '/p',
    status: 'working', cliSource: 'claude', startedAt: Date.now(), lastActivityAt: Date.now(),
  } as Session;
  const renderHeader = (s: Session = session) =>
    render(<SessionSwitcher currentSession={s} sessions={new Map([[s.sessionId, s]])} onSwitch={vi.fn()} onClose={vi.fn()} />);
  const viewTrigger = () => screen.getByRole('button', { name: /^View:/ });
  const viewMenu = () => screen.getByRole('menu', { name: 'View' });

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useRoomStore.setState({ rooms: [{ id: 'r1', name: 'AASC', sessionIds: ['s1'], collapsed: false, roomIndex: 0, createdAt: 1 }] });
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
    } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  });
  afterEach(() => {
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set() } as never);
    useRoomStore.setState({ rooms: [] });
    vi.unstubAllGlobals();
  });

  // Dec 15 2026: Kill moved from the header to each card; the card's confirm is the same dialog.
  it('keeps Kill out of the header, on the open card instead', () => {
    const { container } = renderHeader();
    expect(container.querySelector('[class*="switcherTitleActions"]')).toBeNull();
    const kill = screen.getAllByTestId('session-tab-kill')[0];
    fireEvent.click(kill);
    expect(useUiStore.getState().activeModal).toBe('kill-confirm');
  });

  it('names the session number for a screen reader and has no status dot', () => {
    const { container } = renderHeader();
    expect(container.querySelector('[class*="switcherIndex"]')?.textContent).toBe('Session number 1');
    expect(container.querySelector('[class*="switcherDot"]')).toBeNull();
  });

  it('replaces the six view icons with one labelled View menu', () => {
    renderHeader();
    for (const gone of ['Status colour legend', /^Session view/, /Dock session bar/, 'Maximize', /Compact view|Detailed view/, 'Filter by room']) {
      expect(screen.queryByRole('button', { name: gone })).toBeNull();
    }
    expect(viewTrigger()).toHaveTextContent('View');
    fireEvent.click(viewTrigger());
    for (const group of ['Group sessions', 'Rooms shown', 'Cards', 'Session list']) {
      expect(within(viewMenu()).getByRole('group', { name: group })).toBeInTheDocument();
    }
    // The legend is reference, not a choice: in the popover, outside role="menu".
    const legend = screen.getByRole('group', { name: 'Status colours' });
    expect(viewMenu().contains(legend)).toBe(false);
    expect(within(legend).getByText('Approval needed')).toBeInTheDocument();
  });

  it('filters rooms from the menu, and the trigger says so and lights up', () => {
    renderHeader();
    fireEvent.click(viewTrigger());
    fireEvent.click(within(viewMenu()).getByRole('menuitemcheckbox', { name: 'AASC' }));
    expect([...useUiStore.getState().selectedRoomIds]).toEqual(['r1']);
    expect(viewTrigger()).toHaveAccessibleName('View: Rooms, 1 room shown');
    fireEvent.click(within(viewMenu()).getByRole('menuitemcheckbox', { name: 'All rooms' }));
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
  });

  it('switches density, dock and maximize from the menu', () => {
    renderHeader();
    fireEvent.click(viewTrigger());
    fireEvent.click(within(viewMenu()).getByRole('menuitemradio', { name: 'Compact' }));
    expect(useUiStore.getState().cardDisplayMode).toBe('compact');
    fireEvent.click(viewTrigger());
    fireEvent.click(within(viewMenu()).getByRole('menuitemradio', { name: 'On top' }));
    expect(useUiStore.getState().navPosition).toBe('top');
    fireEvent.click(viewTrigger());
    fireEvent.click(within(viewMenu()).getByRole('menuitemcheckbox', { name: 'Hidden (maximize)' }));
    expect(useUiStore.getState().maximized).toBe(true);
  });

  it('keeps collapse « as an icon in the rail, and minimize reachable', () => {
    renderHeader();
    expect(screen.getByRole('button', { name: 'Collapse session panel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minimize session panel' })).toBeInTheDocument();
  });
});

/**
 * The session peek (Oct 23 2026): hovering a strip card, or the panel header's
 * title, shows where the session runs, the user's remark and the last prompts the
 * user typed into it, newest first — so sessions can be told apart and reviewed
 * without opening them. It replaces the card's native "title · project · status".
 */
describe('SessionSwitcher — the session peek', () => {
  const now = Date.now();
  const mk = (id: string, title: string, prompts: string[], over: Partial<Session> = {}): Session => ({
    sessionId: id,
    title,
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'idle',
    startedAt: now - 3_600_000,
    lastActivityAt: now,
    promptHistory: prompts.map((text, i) => ({ text, timestamp: now - (prompts.length - i) * 60_000 })),
    ...over,
  } as Session);
  const current = mk('cur', 'AASC Enhancement', ['/electron-build']);
  const other = mk('oth', 'Exmouth 3D', [
    'how can we start the 3D preview',
    '<task-notification><status>completed</status></task-notification>',
    '/krt-ship',
  ], { remark: 'TEE renders' });

  const renderStrip = () =>
    render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[current.sessionId, current], [other.sessionId, other]])}
        onSwitch={vi.fn()}
      />,
    );
  const cardOf = (c: HTMLElement, title: string) =>
    [...c.querySelectorAll('button[class*="sessionTabCard"]')].find((b) => b.textContent?.includes(title)) as HTMLElement;
  const hover = (el: HTMLElement) => {
    fireEvent.mouseEnter(el.parentElement as HTMLElement);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    return screen.getByRole('tooltip');
  };

  beforeEach(() => {
    // The clock stays at the fixtures' `now`: this file runs for minutes, and a real clock read the
    // "1m" prompt as "3m" by the time this test came round (Nov 18 2026).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now });
    useSessionStore.setState({ sessions: new Map() } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(),
    });
    useRoomStore.setState({ rooms: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  });
  afterEach(() => {
    vi.useRealTimers();
    useUiStore.setState({ navPosition: 'top' });
    vi.unstubAllGlobals();
  });

  // Empty, not absent: with no title of its own a card showed its room's, project's or
  // frame's native title (the nearest ancestor's) on top of the peek.
  it("a strip card's native title is empty, so no frame's title shows through", () => {
    const { container } = renderStrip();
    expect(cardOf(container, 'Exmouth 3D').getAttribute('title')).toBe('');
  });

  it('hovering a card shows its name, where it runs, the remark and the typed prompts, newest first', () => {
    const { container } = renderStrip();
    const tip = hover(cardOf(container, 'Exmouth 3D'));
    expect(within(tip).getByText('Exmouth 3D')).toBeInTheDocument();
    expect(within(tip).getByText(/agent-manager · Idle/)).toBeInTheDocument();
    expect(within(tip).getByText('TEE renders')).toBeInTheDocument();
    const prompts = within(within(tip).getByRole('list', { name: 'Recent prompts' })).getAllByRole('listitem');
    expect(prompts.map((li) => li.textContent)).toEqual(['1m/krt-ship', '3mhow can we start the 3D preview']);
  });

  it('waits half a second, so running the pointer down the rail opens nothing', () => {
    const { container } = renderStrip();
    fireEvent.mouseEnter(cardOf(container, 'Exmouth 3D').parentElement as HTMLElement);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('says so when a session has no typed prompt yet', () => {
    const quiet = mk('q', 'Fresh one', ['<command-name>/clear</command-name>']);
    const { container } = render(
      <SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current], [quiet.sessionId, quiet]])} onSwitch={vi.fn()} />,
    );
    expect(within(hover(cardOf(container, 'Fresh one'))).getByText('No prompts typed yet.')).toBeInTheDocument();
  });

  it("the panel header's title peeks at the open session", () => {
    const { container } = renderStrip();
    const title = container.querySelector('[class*="switcherNameText"]') as HTMLElement;
    const tip = hover(title);
    expect(within(tip).getByText('AASC Enhancement')).toBeInTheDocument();
    expect(within(tip).getByText('/electron-build')).toBeInTheDocument();
  });
});

/**
 * The ★ central badge (server/mcp): the header of a session that is a central carries it, after the label
 * chip and before the project name (never between the title and its actions), and so does its card in the
 * rail, as the star alone on a compact card. The badge reads the card's own `central` marker.
 */
describe('SessionSwitcher — central badge', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'Coordinator',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'idle',
    cliSource: 'claude',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);
  const CENTRAL = { centralId: 'c1', kind: 'global', scopeRef: null } as const;

  const header = (c: HTMLElement) => c.querySelector('[class*="switcherNameDisplay"]') as HTMLElement;
  const renderHeader = (current: Session) =>
    render(<SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current]])} onSwitch={vi.fn()} />);
  // The strip lists the other sessions, so a card is exercised on a non-current session.
  const renderWithCard = (carded: Session) => {
    const current = makeSession({ sessionId: 'cur', title: 'Current' });
    return render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])}
        onSwitch={vi.fn()}
      />,
    );
  };
  const cardOf = (c: HTMLElement, title: string) =>
    Array.from(c.querySelectorAll('button[data-status]')).find((b) => b.textContent?.includes(title)) as HTMLElement;

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Backend', sessionIds: [], collapsed: false, roomIndex: 0, createdAt: 1 }] });
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
      centralRoomCollapsed: false, pinnedRoomCollapsed: false, recentRoomCollapsed: false,
    } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });
  afterEach(() => {
    useUiStore.setState({
      navPosition: 'top', selectedRoomIds: new Set(), cardDisplayMode: 'detailed', sessionSortMode: 'room',
      centralRoomCollapsed: false,
    } as never);
    useRoomStore.setState({ rooms: [] });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('in the header', () => {
    it('shows ★ global for a global central', () => {
      const { container } = renderHeader(makeSession({ central: { ...CENTRAL } }));
      expect(within(header(container)).getByText('★ global')).toBeInTheDocument();
    });

    it('shows ★ room <name> for a room central, from the room store', () => {
      const { container } = renderHeader(makeSession({ central: { centralId: 'c2', kind: 'room', scopeRef: 'r1' } }));
      expect(within(header(container)).getByText('★ room Backend')).toBeInTheDocument();
    });

    it('shows ★ project <folder> for a project central', () => {
      const { container } = renderHeader(makeSession({ central: { centralId: 'c3', kind: 'project', scopeRef: '/Users/me/agent-manager' } }));
      expect(within(header(container)).getByText('★ project agent-manager')).toBeInTheDocument();
    });

    it('shows nothing for a session that is not a central', () => {
      const { container } = renderHeader(makeSession());
      expect(within(header(container)).queryByText(/★/)).toBeNull();
    });

    it('sits after the name', () => {
      const { container } = renderHeader(makeSession({ central: { ...CENTRAL } }));
      const nameText = container.querySelector('[class*="switcherNameText"]') as HTMLElement;
      const badge = within(header(container)).getByText('★ global');

      expect(nameText.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('is not inside the title element, a button or a link (it is a mark beside the name)', () => {
      const { container } = renderHeader(makeSession({ central: { ...CENTRAL } }));
      const badge = within(header(container)).getByText('★ global');

      expect(badge.closest('button, a')).toBeNull();
      expect(container.querySelector('[class*="switcherNameText"]')?.contains(badge)).toBe(false);
    });

    it('is there in the left rail too', () => {
      useUiStore.setState({ navPosition: 'left' } as never);
      const { container } = renderHeader(makeSession({ central: { ...CENTRAL } }));

      expect(container.querySelector('[class*="switcherBarVertical"]')).toBeTruthy();
      expect(within(header(container)).getByText('★ global')).toBeInTheDocument();
    });
  });

  // Central sessions off in this run (Oct 28 2026): no CENTRAL frame and no ★, but the card stays in its room.
  describe('while central sessions are off', () => {
    const frame = (c: HTMLElement) => c.querySelector('[title^="Central: every central session"]');
    afterEach(() => __resetCentralFeatureForTest());

    it('draws the CENTRAL frame while the feature is on or unknown', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));
      expect(frame(container)).toBeTruthy();
    });

    it('drops the CENTRAL frame and the stars, and keeps the card', () => {
      useCentralFeatureStore.setState({ on: false });
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));
      expect(frame(container)).toBeNull();
      expect(cardOf(container, 'Boss Agent')).toBeTruthy();
      expect(within(container).queryByText(/★/)).toBeNull();
    });

    it('drops the ★ from the header', () => {
      useCentralFeatureStore.setState({ on: false });
      const { container } = renderHeader(makeSession({ central: { ...CENTRAL } }));
      expect(within(header(container)).queryByText(/★/)).toBeNull();
    });
  });

  describe('on a card in the rail', () => {
    const titleOf = (card: HTMLElement) => card.querySelector('[class*="sessionTabTitle"]') as HTMLElement;

    it('shows the star on the card of a session that is a central, with the scope in its name', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));

      expect(within(cardOf(container, 'Boss Agent')).getByLabelText('Central session: global')).toHaveTextContent('★');
    });

    it('names the room in the star\'s name on a room central\'s card', () => {
      const { container } = renderWithCard(
        makeSession({ sessionId: 's2', title: 'Room Boss', central: { centralId: 'c2', kind: 'room', scopeRef: 'r1' } }),
      );

      expect(within(cardOf(container, 'Room Boss')).getByLabelText('Central session: room Backend')).toBeInTheDocument();
    });

    it('shows no star on the card of a session that is not a central', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Plain Agent' }));

      expect(within(cardOf(container, 'Plain Agent')).queryByText(/★/)).toBeNull();
    });

    it.each(['detailed', 'compact'] as const)('sits on the left of the title on a %s card, before the queue chip', (mode) => {
      useUiStore.setState({ cardDisplayMode: mode } as never);
      useQueueStore.setState({ queues: new Map([['s2', [{ id: 'q1', text: 'next' }]]]) } as never);
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));
      const title = titleOf(cardOf(container, 'Boss Agent'));
      const star = within(title).getByLabelText('Central session: global');
      const queue = within(title).getByLabelText('1 queued prompt');

      // First in the row, after only the Claude/Codex mark.
      expect([...title.children].find((el) => !el.matches('[aria-label="Claude"], [aria-label="Codex"]'))).toBe(star);
      expect(star.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(title.textContent?.endsWith('Boss Agent')).toBe(true);
      useQueueStore.setState({ queues: new Map() } as never);
    });

    it('shows the star alone: the scope words are left to the card\'s hover', () => {
      const { container } = renderWithCard(
        makeSession({ sessionId: 's2', title: 'Boss Agent', central: { centralId: 'c3', kind: 'project', scopeRef: '/Users/me/app' } }),
      );
      const card = cardOf(container, 'Boss Agent');

      expect(within(card).getByLabelText('Central session: project app')).toHaveTextContent(/^★$/);
      expect(within(card).queryByText(/project app/)).toBeNull();
    });

    it('is a mark inside the card: nothing focusable is added to the card button', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));
      const card = cardOf(container, 'Boss Agent');
      const star = within(card).getByLabelText('Central session: global');

      expect(star.closest('button')).toBe(card);
      expect(card.querySelectorAll('[tabindex], a, input, select')).toHaveLength(0);
    });
  });

  describe('the CENTRAL frame', () => {
    const frameOf = (c: HTMLElement) =>
      Array.from(c.querySelectorAll('[class*="centralRoomGroup"]')) as HTMLElement[];

    it('lists every central session above PINNED and RECENT, each still in its own place', () => {
      const boss = makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL }, pinned: true });
      const { container } = renderWithCard(boss);
      const frames = frameOf(container);

      expect(frames).toHaveLength(1);
      expect(within(frames[0]).getByText('Central')).toBeInTheDocument();
      expect(cardOf(frames[0], 'Boss Agent')).toBeTruthy();
      const pinned = container.querySelector('[class*="pinnedRoomGroup"]') as HTMLElement;
      expect(frames[0].compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The frame's card is a second listing: the session is listed again outside it.
      const cards = Array.from(container.querySelectorAll('button[data-status]')).filter((b) => b.textContent?.includes('Boss Agent'));
      expect(cards.length).toBeGreaterThan(1);
    });

    it('is not drawn when no session is a central', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Plain Agent' }));

      expect(frameOf(container)).toHaveLength(0);
    });

    it('folds and unfolds, and remembers it', () => {
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));
      const frame = frameOf(container)[0];

      fireEvent.click(within(frame).getByRole('button', { name: 'Collapse Central' }));

      expect(useUiStore.getState().centralRoomCollapsed).toBe(true);
      expect(localStorage.getItem('central-room-collapsed')).toBe('1');
      expect(cardOf(frameOf(container)[0], 'Boss Agent')).toBeUndefined();
      act(() => useUiStore.setState({ centralRoomCollapsed: false } as never));
    });

    it('is not drawn in the Projects view', () => {
      useUiStore.setState({ sessionSortMode: 'project' } as never);
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Agent', central: { ...CENTRAL } }));

      expect(frameOf(container)).toHaveLength(0);
    });
  });
});

/**
 * The worker badge (server/mcp): while a central has handed a session a task that is not over, its card in the
 * rail carries `← ★ global · T12 · running`, the task id alone on a compact card. The badge reads the task from the
 * store (`mcp_task_update`), so it needs nothing from the card but its id. The header does not repeat it: the
 * selected session is listed as a card too, and the header's name row has no room to spare for it.
 */
describe('SessionSwitcher — worker badge', () => {
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1',
    title: 'Backend worker',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'working',
    cliSource: 'claude',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const taskFor = (sessionId: string, over: Record<string, unknown> = {}) => ({
    taskId: 'T12',
    centralId: 'c1',
    sessionId,
    state: 'running',
    title: 'fix the flaky queue test',
    createdAt: 1_000,
    sentAt: 1_100,
    updatedAt: 2_000,
    error: null,
    answerChars: null,
    ...over,
  });
  const centralRow = { centralId: 'c1', kind: 'global', scopeRef: null, cli: 'claude', sessionId: 'central-card', toolsets: [], createdAt: 1 };
  const seed = (sessionId: string, over: Record<string, unknown> = {}) =>
    useMcpStore.setState({
      centrals: new Map([['c1', centralRow]]),
      tasks: new Map([['T12', taskFor(sessionId, over)]]),
    } as never);

  const header = (c: HTMLElement) => c.querySelector('[class*="switcherNameDisplay"]') as HTMLElement;
  const renderHeader = (current: Session) =>
    render(<SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current]])} onSwitch={vi.fn()} />);
  // The strip lists the other sessions, so a card is exercised on a non-current session.
  const renderWithCard = (carded: Session) => {
    const current = makeSession({ sessionId: 'cur', title: 'Current' });
    return render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[current.sessionId, current], [carded.sessionId, carded]])}
        onSwitch={vi.fn()}
      />,
    );
  };
  const cardOf = (c: HTMLElement, title: string) =>
    Array.from(c.querySelectorAll('button[data-status]')).find((b) => b.textContent?.includes(title)) as HTMLElement;

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useRoomStore.setState({ rooms: [] });
    useMcpStore.setState({ centrals: new Map(), tasks: new Map() } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
    } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });
  afterEach(() => {
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set(), cardDisplayMode: 'detailed' } as never);
    act(() => useMcpStore.setState({ centrals: new Map(), tasks: new Map() } as never));
    useRoomStore.setState({ rooms: [] });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('not in the header', () => {
    it('is not in the name row, whatever the selected session’s task is', () => {
      seed('s1');

      const { container } = renderHeader(makeSession());

      expect(header(container).textContent).not.toContain('T12');
      expect(header(container).querySelector('[aria-label^="Task T12"]')).toBeNull();
    });

    it('is not in the left rail’s header either', () => {
      useUiStore.setState({ navPosition: 'left' } as never);
      seed('s1');

      const { container } = renderHeader(makeSession());

      expect(container.querySelector('[class*="switcherBarVertical"]')).toBeTruthy();
      expect(header(container).textContent).not.toContain('T12');
    });
  });

  describe('on a card in the rail', () => {
    it('shows the badge on the card of a session that has a task', () => {
      seed('s2');

      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Worker' }));

      expect(cardOf(container, 'Boss Worker').textContent).toContain('← ★ global · T12 · running');
    });

    it('shows no badge on the card of a session with no task', () => {
      seed('s2');

      const { container } = renderWithCard(makeSession({ sessionId: 's3', title: 'Idle Worker' }));

      expect(cardOf(container, 'Idle Worker').textContent).not.toContain('T12');
    });

    it('says the state, so a blocked worker can be seen in a long list', () => {
      seed('s2', { state: 'blocked' });

      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Worker' }));

      expect(cardOf(container, 'Boss Worker').textContent).toContain('T12 · blocked');
    });

    it('is a mark inside the card: nothing focusable is added to the card button', () => {
      seed('s2');
      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Worker' }));
      const card = cardOf(container, 'Boss Worker');
      const badge = within(card).getByLabelText(/Task T12/);

      expect(badge.closest('button')).toBe(card);
      expect(card.querySelectorAll('[tabindex], a, input, select')).toHaveLength(0);
    });

    it('shows the task id alone on a compact card, with the whole badge in its name', () => {
      useUiStore.setState({ cardDisplayMode: 'compact' } as never);
      seed('s2', { state: 'stalled' });

      const { container } = renderWithCard(makeSession({ sessionId: 's2', title: 'Boss Worker' }));
      const card = cardOf(container, 'Boss Worker');

      expect(within(card).getByLabelText('Task T12 from the global central: stalled')).toHaveTextContent('T12');
      expect(card.textContent).not.toContain('stalled');
    });
  });
});

/**
 * Hands off (server/mcp): the person's switch that keeps every central from typing into a session. It is an icon
 * button in the title's actions, right after Pin (both are flags on the session that change what may happen to it).
 * It is not a fourth labelled toggle in the control bar: that group never wraps, is already as wide as the left rail,
 * and a button with a word squeezed the title to nothing in a 1100px top bar (rendered check, Oct 2026).
 */
function handsOffCalls(): string[] {
  return vi.mocked(fetch).mock.calls.map((c) => String(c[0])).filter((u) => u.endsWith('/hands-off'));
}

describe('SessionSwitcher — Hands off', () => {
  // Since Nov 18 2026 the switch shows only on a session that is hands off, so that it can be turned off:
  // these tests start from one.
  const makeSession = (over: Partial<Session> = {}): Session => ({
    handsOff: true,
    sessionId: 's1',
    title: 'Backend worker',
    projectName: 'agent-manager',
    projectPath: '/Users/me/agent-manager',
    status: 'idle',
    cliSource: 'claude',
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    ...over,
  } as Session);

  const renderHeader = (current: Session) =>
    render(<SessionSwitcher currentSession={current} sessions={new Map([[current.sessionId, current]])} onSwitch={vi.fn()} />);
  const actions = (c: HTMLElement) => c.querySelector('[class*="switcherTitleActions"]') as HTMLElement | null;
  const handsOff = (c: HTMLElement) => {
    const row = actions(c);
    return row ? within(row).queryByRole('button', { name: 'Hands off' }) : null;
  };

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map() } as never);
    useRoomStore.setState({ rooms: [] });
    useMcpStore.setState({ available: true } as never);
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
      navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
    } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, handsOff: true }) }));
    try { localStorage.clear(); } catch { /* ignore */ }
  });
  afterEach(() => {
    useUiStore.setState({ navPosition: 'top', selectedRoomIds: new Set(), cardDisplayMode: 'detailed' } as never);
    act(() => useMcpStore.setState({ available: null } as never));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is gone from a session that is not hands off (Nov 18 2026)', () => {
    const { container } = renderHeader(makeSession({ handsOff: false }));

    expect(handsOff(container)).toBeNull();
  });

  it('stays on a session that is hands off, so it can be turned off', () => {
    const { container } = renderHeader(makeSession());

    expect(handsOff(container)).toHaveAttribute('aria-pressed', 'true');
  });

  // Dec 15 2026: the rest of the title's icon row is gone; Hands off is its only button now.
  it('is the only button left in the title row', () => {
    const { container } = renderHeader(makeSession());

    const names = within(actions(container) as HTMLElement).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Hands off']);
  });

  it('shows the flag the session carries', () => {
    const { container } = renderHeader(makeSession({ handsOff: true }));

    expect(handsOff(container)).toHaveAttribute('aria-pressed', 'true');
  });

  it('is not offered before the window knows, or where central sessions are off', () => {
    useMcpStore.setState({ available: null } as never);
    const first = renderHeader(makeSession());
    expect(handsOff(first.container)).toBeNull();
    first.unmount();

    useMcpStore.setState({ available: false } as never);
    const second = renderHeader(makeSession());
    expect(handsOff(second.container)).toBeNull();
  });

  it('is not offered on a central itself', () => {
    const { container } = renderHeader(makeSession({ central: { centralId: 'c1', kind: 'global', scopeRef: null } }));

    expect(handsOff(container)).toBeNull();
  });

  it('is in the left rail too, in the row of its own that the actions take there', () => {
    useUiStore.setState({ navPosition: 'left' } as never);
    const { container } = renderHeader(makeSession());

    expect(container.querySelector('[class*="switcherBarVertical"]')).toBeTruthy();
    expect(handsOff(container)).toBeInTheDocument();
  });

  it('asks the server to switch it off when it is clicked', async () => {
    const { container } = renderHeader(makeSession());
    useSessionStore.getState().addSession(makeSession());

    fireEvent.click(handsOff(container) as HTMLElement);

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(
      '/api/mcp/sessions/s1/hands-off',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ on: false }) }),
    ));
  });

  it('does not carry a change that is out for one session over to the next one selected', async () => {
    const first = makeSession();
    const second = makeSession({ sessionId: 's2', title: 'Another worker' });
    const all = new Map([[first.sessionId, first], [second.sessionId, second]]);
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const { container, rerender } = render(<SessionSwitcher currentSession={first} sessions={all} onSwitch={vi.fn()} />);
    fireEvent.click(handsOff(container) as HTMLElement);
    expect(handsOff(container)).toHaveAttribute('aria-busy', 'true');

    rerender(<SessionSwitcher currentSession={second} sessions={all} onSwitch={vi.fn()} />);

    expect(handsOff(container)).not.toHaveAttribute('aria-busy');
    fireEvent.click(handsOff(container) as HTMLElement);
    // Only the hands-off calls: the CENTRAL + menu reads /api/config once for its agents (Dec 17 2026).
    await vi.waitFor(() => expect(handsOffCalls()).toHaveLength(2));
    expect(handsOffCalls()[1]).toBe('/api/mcp/sessions/s2/hands-off');
  });

  it('is the selected session’s switch, whichever cards the strip lists first', async () => {
    const other = makeSession({ sessionId: 'other', title: 'Another agent' });
    const current = makeSession();
    const { container } = render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[other.sessionId, other], [current.sessionId, current]])}
        onSwitch={vi.fn()}
      />,
    );
    useSessionStore.getState().addSession(current);

    fireEvent.click(handsOff(container) as HTMLElement);

    await vi.waitFor(() => expect(handsOffCalls()).toHaveLength(1));
    expect(handsOffCalls()[0]).toBe('/api/mcp/sessions/s1/hands-off');
  });

  it('is not among the control bar’s labelled toggles any more', () => {
    const current = makeSession();
    render(
      <SessionSwitcher
        currentSession={current}
        sessions={new Map([[current.sessionId, current]])}
        onSwitch={vi.fn()}
        controls={<div data-testid="controls"><button>Mute</button></div>}
      />,
    );

    expect(within(screen.getByTestId('controls')).queryByRole('button', { name: 'Hands off' })).toBeNull();
  });
});

// Dec 17 2026: in the left rail, ✎ Rename and ☠ Kill moved up to the usage line, before the panel's own buttons, so
// the title has its row to itself; since Dec 20 2026 they sit on the status line. The top bar keeps them beside the name.
describe('SessionSwitcher — ✎ and ☠ placement', () => {
  const session = {
    sessionId: 'icons-1', title: 'AASC Enhancement', projectName: 'agent-manager', projectPath: '/p',
    status: 'working', startedAt: Date.now(), lastActivityAt: Date.now(),
  } as Session;
  const renderIn = (navPosition: 'left' | 'top') => {
    useUiStore.setState({ navPosition, maximized: false } as never);
    const { container } = render(
      <SessionSwitcher currentSession={session} sessions={new Map([[session.sessionId, session]])} onSwitch={vi.fn()} onClose={vi.fn()} statusLabel="Working" duration="39s" />,
    );
    return container;
  };
  afterEach(() => useUiStore.setState({ navPosition: 'top' } as never));

  // Dec 20 2026: on the status line ("Working · 39s"), after the duration; their own line under the usage chips
  // (Dec 19) cost the rail a row.
  it('puts them on the rail’s status line, after the status and duration', () => {
    const c = renderIn('left');
    const usage = c.querySelector('[class*="switcherUsageLine"]') as HTMLElement;
    const meta = c.querySelector('[class*="switcherMeta"]') as HTMLElement;
    const group = screen.getByRole('group', { name: 'Session actions' });
    expect(group.className).toMatch(/switcherSessionButtons/);
    expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Rename session', 'Pin session', 'Kill session']);
    expect(usage.contains(group)).toBe(false);
    expect(meta.contains(group)).toBe(true);
    const state = meta.querySelector('[class*="switcherState"]')!;
    expect(state.contains(group)).toBe(true);
    expect(state.querySelector('[class*="switcherStatus"]')).toBeTruthy();
    expect(state.querySelector('[class*="detailDuration"]')).toBeTruthy();
    expect(state.querySelector('[class*="switcherControls"]')).toBeNull();
    const status = meta.querySelector('[class*="switcherStatus"]') as HTMLElement;
    const duration = meta.querySelector('[class*="detailDuration"]') as HTMLElement;
    expect(status.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(duration.nextElementSibling).toBe(group);
    expect(c.querySelector('[class*="switcherName"]:not([class*="switcherNameDisplay"]) [aria-label="Rename session"]')).toBeNull();
  });

  it('keeps them beside the name in the top bar', () => {
    const c = renderIn('top');
    expect(c.querySelector('[class*="switcherSessionButtons"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename session' })).toBeInTheDocument();
  });
});

/**
 * A denser rail (Dec 22 2026): CENTRAL cards carry no room line, an all-quiet CENTRAL is one row of chips,
 * the card's number and time share line 1 with its title, and the "Ungrouped" room line is gone.
 */
describe('SessionSwitcher — a denser rail (Dec 22 2026)', () => {
  const NOW = 1_800_000_000_000;
  const CENTRAL = { centralId: 'c1', kind: 'global', scopeRef: null } as const;
  const makeSession = (over: Partial<Session> = {}): Session => ({
    sessionId: 's1', title: 'Session', projectName: 'agent-manager', projectPath: '/Users/me/agent-manager',
    status: 'idle', cliSource: 'claude', startedAt: NOW, lastActivityAt: NOW, events: [], promptHistory: [],
    ...over,
  } as Session);
  const current = makeSession({ sessionId: 'cur', title: 'Current' });
  const agenda = makeSession({ sessionId: 'ag', title: 'Agenda', central: { ...CENTRAL, centralId: 'c-ag' } });
  const global = makeSession({ sessionId: 'gl', title: 'Global', central: { ...CENTRAL } });

  function renderRail(others: Session[], onSwitch = vi.fn()) {
    const all = [current, ...others];
    return render(<SessionSwitcher currentSession={current} sessions={new Map(all.map((s) => [s.sessionId, s]))} onSwitch={onSwitch} />);
  }
  const centralFrame = (c: HTMLElement) => c.querySelector('[title^="Central: every central session"]') as HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    useSessionStore.setState({ sessions: new Map() } as never);
    useRoomStore.setState({ rooms: [
      { id: 'r-un', name: 'Ungrouped', sessionIds: ['ag', 'gl', 'p1'], collapsed: false, roomIndex: 0, createdAt: 1 },
    ] });
    useUiStore.setState({
      activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false, navRailCollapsed: false,
      selectedRoomIds: new Set(), cardDisplayMode: 'compact', centralRoomCollapsed: false, pinnedRoomCollapsed: false,
      recentRoomCollapsed: false, pinnedRoomFlat: true,
    } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  });
  afterEach(() => {
    vi.useRealTimers();
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({ navPosition: 'top', cardDisplayMode: 'detailed', pinnedRoomFlat: false, selectedRoomIds: new Set() } as never);
    try { localStorage.clear(); } catch { /* ignore */ }
    vi.unstubAllGlobals();
  });

  it('shows an all-quiet CENTRAL as one row of chips that open their session', () => {
    const onSwitch = vi.fn();
    const { container } = renderRail([agenda, global], onSwitch);
    const frame = centralFrame(container);
    const row = within(frame).getByTestId('central-chip-row');
    expect([...row.querySelectorAll('button')].map((b) => b.textContent?.replace('★', '').trim())).toEqual(['Agenda', 'Global']);
    expect(frame.querySelector('button[data-status]')).toBeNull();
    fireEvent.click(within(row).getByText('Global'));
    expect(onSwitch).toHaveBeenCalledWith('gl');
  });

  it('goes back to cards, with no room line, once a central works', () => {
    const { container } = renderRail([agenda, { ...global, status: 'working' } as Session]);
    const frame = centralFrame(container);
    expect(within(frame).queryByTestId('central-chip-row')).toBeNull();
    expect(frame.querySelectorAll('button[data-status]')).toHaveLength(2);
    expect(frame.querySelector('[data-testid="session-room-path"]')).toBeNull();
  });

  it('keeps cards in the top strip', () => {
    useUiStore.setState({ navPosition: 'top' } as never);
    const { container } = renderRail([agenda, global]);
    expect(within(centralFrame(container)).queryByTestId('central-chip-row')).toBeNull();
  });

  it('is two lines: number and title, then status · room · time', () => {
    useRoomStore.setState({ rooms: [{ id: 'r-a', name: 'AASC', sessionIds: ['p1'], collapsed: false, roomIndex: 0, createdAt: 1 }] });
    const pinned = makeSession({ sessionId: 'p1', title: 'Pinned one', pinned: true });
    const { container } = renderRail([pinned]);
    const card = [...container.querySelectorAll('button[data-status]')].find((b) => b.textContent?.includes('Pinned one')) as HTMLElement;
    const head = card.querySelector('[class*="railHead"]') as HTMLElement;
    expect(head.querySelector('[class*="sessionTabIndex"]')?.textContent).toMatch(/^\d+$/);
    expect(head.querySelector('time')).toBeNull();
    const line2 = card.querySelector('[class*="railSummary"]') as HTMLElement;
    expect(line2.querySelector('[class*="railStatus"]')?.textContent).toBe('Idle');
    expect(line2.querySelector('[data-testid="session-room-path"]')?.textContent).toBe('AASC');
    expect(line2.querySelector('time')?.textContent).toMatch(/^\d\d:\d\d$/);
    // No third line: the room sits inside line 2.
    expect([...card.children].filter((el) => el.matches('[data-testid="session-room-path"]'))).toHaveLength(0);
  });

  it('leaves out the room line of the "Ungrouped" room on a flat PINNED card', () => {
    const pinned = makeSession({ sessionId: 'p1', title: 'Pinned one', pinned: true });
    const { container } = renderRail([pinned]);
    expect(container.querySelector('[data-testid="session-room-path"]')).toBeNull();
  });
});
