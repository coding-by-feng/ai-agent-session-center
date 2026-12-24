/**
 * Render-check for the compose-draft session-isolation fix.
 *
 * The store-level tests (queueStore.test.ts) already prove `getComposeDraft`/
 * `setComposeDraft` are correctly keyed per session. This test exists for a
 * different reason: that being correct doesn't prove `QueueTab` is WIRED to
 * read it live. The actual reported bug was a composition failure, not a
 * store bug — the store didn't exist yet, so there was nothing to be wrong
 * with; the bug was `useState('')` never being reset because neither
 * `<QueueTab>` render call site in DetailPanel.tsx passes `key={sessionId}`.
 *
 * `render()` + `rerender()` (not two separate `render()` calls) is the whole
 * point: RTL's `rerender` updates props on the SAME component instance
 * without unmounting, exactly reproducing what DetailPanel actually does
 * today when the visible session changes. A test using two `render()` calls,
 * or a `key`-forced remount, could not have caught this bug — it would pass
 * whether or not the fix was real.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import QueueTab from './QueueTab';
import ToastContainer from '@/components/ui/ToastContainer';
import { useQueueStore } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { setReleaseWindow, useStartReleaseStore } from '@/stores/startReleaseStore';
import { installClipHarness } from '@/__tests__/clipHarness';
import { openQueuePopout } from '@/lib/queuePopout';
import { createFakeMac } from '@/hooks/fakeMac.fixtures';
import type { QueueItem } from '@/stores/queueStore';

// The float button's only job is to call this; what it does (IPC / window.open) is
// covered by queuePopout.test.ts. The title helper stays real.
vi.mock('@/lib/queuePopout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/queuePopout')>()),
  openQueuePopout: vi.fn(),
}));

// A phone is a viewport, not a capability: tests flip this to see the phone layout.
const platform = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  useIsMobile: () => platform.isMobile,
}));

// Sub-components unrelated to the compose box — mocked to keep this render
// focused and avoid needing to wire up every unrelated feature (edit modal,
// move picker, history sheet, exclude-windows modal), matching the isolation
// approach DetailPanel.test.tsx already uses for the same reason.
vi.mock('./QueueItemEditModal', () => ({ default: () => null }));
vi.mock('./QueueMovePicker', () => ({
  default: () => null,
  MOVE_TRIGGER_ATTR: 'data-move-trigger',
}));
vi.mock('./QueueHistorySheet', () => ({ default: () => null }));
vi.mock('./LoopExcludeWindowsModal', () => ({ default: () => null }));

describe('QueueTab — compose draft session isolation', () => {
  beforeEach(() => {
    useQueueStore.setState({ queues: new Map(), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  });

  it('does NOT show session A\'s draft when the sessionId prop changes without unmounting', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <QueueTab sessionId="session-a" sessionStatus="idle" terminalId={null} />,
    );

    const boxA = screen.getByPlaceholderText(/Add a prompt to the queue/i);
    await user.type(boxA, 'add: Refero (https://refero.design)');
    expect(boxA).toHaveValue('add: Refero (https://refero.design)');

    // Same component instance, new sessionId — exactly what DetailPanel does
    // today (no `key` prop on either <QueueTab> render call site).
    rerender(<QueueTab sessionId="session-b" sessionStatus="idle" terminalId={null} />);

    const boxB = screen.getByPlaceholderText(/Add a prompt to the queue/i);
    // THE reported bug: this used to still read session A's unfinished text.
    expect(boxB).toHaveValue('');
  });

  it('switching back to session A restores what was mid-typing there', async () => {
    // Stronger than "doesn't leak": a store-backed draft should also survive
    // navigating away and back, which a key-forced remount could not do.
    const user = userEvent.setup();
    const { rerender } = render(
      <QueueTab sessionId="session-a" sessionStatus="idle" terminalId={null} />,
    );

    await user.type(screen.getByPlaceholderText(/Add a prompt to the queue/i), 'draft for A');

    rerender(<QueueTab sessionId="session-b" sessionStatus="idle" terminalId={null} />);
    expect(screen.getByPlaceholderText(/Add a prompt to the queue/i)).toHaveValue('');

    rerender(<QueueTab sessionId="session-a" sessionStatus="idle" terminalId={null} />);
    expect(screen.getByPlaceholderText(/Add a prompt to the queue/i)).toHaveValue('draft for A');
  });

  it('two simultaneous QueueTab mounts for the SAME session show the same live draft', async () => {
    // The actual production topology: DetailPanel renders QueueTab twice for
    // one session (the always-on strip + the dedicated Queue tab). Both must
    // reflect the same in-progress draft, not two independently-diverging ones.
    const user = userEvent.setup();
    render(
      <>
        <QueueTab sessionId="session-a" sessionStatus="idle" terminalId={null} />
        <QueueTab sessionId="session-a" sessionStatus="idle" terminalId={null} fullHeight />
      </>,
    );

    const boxes = screen.getAllByPlaceholderText(/Add a prompt to the queue/i);
    expect(boxes).toHaveLength(2);
    await user.type(boxes[0], 'typed in the strip');

    const boxesAfter = screen.getAllByPlaceholderText(/Add a prompt to the queue/i);
    expect(boxesAfter[0]).toHaveValue('typed in the strip');
    expect(boxesAfter[1]).toHaveValue('typed in the strip');
  });
});

/**
 * The queue's notice while it is deliberately holding: after the user stopped
 * the last turn (Esc — the server ends it as `waiting`, so without the hold the
 * queue would send its next prompt into the turn you just stopped), or while
 * subagents are still running.
 */
describe('QueueTab — held queue notice', () => {
  const session = (over: Record<string, unknown>) => ({
    sessionId: 's1',
    title: 'SMS Fixing',
    status: 'waiting',
    terminalId: 'term-1',
    lastActivityAt: Date.now(),
    subagentCount: 0,
    userCancelledAt: null,
    ...over,
  });
  const oneItem = [{ id: 1, sessionId: 's1', text: 'next prompt', position: 0, createdAt: 0, type: 'once' }];

  beforeEach(() => {
    useQueueStore.setState({ queues: new Map([['s1', oneItem as never]]), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    useStartReleaseStore.setState({ released: new Set(), releaseWindow: false });
    vi.unstubAllGlobals();
  });

  it('after a user cancel: says the queue is paused, and Resume asks the server to continue', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, resumed: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    useSessionStore.setState({ sessions: new Map([['s1', session({ userCancelledAt: Date.now() }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);

    expect(screen.getByRole('status')).toHaveTextContent(/paused.*you stopped the last turn/i);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Resume' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/queue/resume', expect.objectContaining({ method: 'POST' }));
  });

  it('says so when there was nothing left to resume (the server answered resumed: false)', async () => {
    // e.g. another device resumed first, or your own prompt already cleared it.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, resumed: false }), { status: 200 })));
    useSessionStore.setState({ sessions: new Map([['s1', session({ userCancelledAt: Date.now() }) as never]]) });
    render(<><ToastContainer /><QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" /></>);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByText(/already running/i)).toBeInTheDocument();
    expect(screen.queryByText('Queue resumed')).toBeNull();
  });

  it('while subagents run: says what it is waiting for, with no button to press', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ subagentCount: 2 }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(screen.getByRole('status')).toHaveTextContent(/waiting for 2 subagents/i);
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('for a card never heard from: says it waits for the session to report that it started (Ruling P4-41)', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'idle', startHeard: false }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId="term-1" />);
    expect(screen.getByRole('status')).toHaveTextContent(/waiting for the session to report that it started/i);
    expect(screen.getByRole('status')).toHaveTextContent(/answer it in the terminal/i);
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  // Ruling P4-57: the queue float, a phone and a window without the workspace baton cannot honour a release.
  it('for a card never heard from, in a window that does not fire the queue: the banner stays, without the button', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'idle', startHeard: false }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId="term-1" />);
    expect(screen.getByRole('status')).toHaveTextContent(/waiting for the session to report that it started/i);
    expect(screen.getByRole('status')).toHaveTextContent('Release it in the main AASC window.');
    expect(screen.queryByRole('button', { name: 'It is ready — send anyway' })).toBeNull();
  });

  it('the same on the phone layout', () => {
    platform.isMobile = true;
    try {
      useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'idle', startHeard: false }) as never]]) });
      render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId="term-1" />);
      expect(screen.getByRole('status')).toHaveTextContent('Release it in the main AASC window.');
      expect(screen.queryByRole('button', { name: 'It is ready — send anyway' })).toBeNull();
    } finally {
      platform.isMobile = false;
    }
  });

  // Ruling P4-54: the person can tell AASC the card is ready; this window alone, until the card is replaced.
  it('for a card never heard from: "It is ready — send anyway" releases the hold, in this window only', async () => {
    setReleaseWindow(true);
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'idle', startHeard: false }) as never]]) });
    const { rerender } = render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId="term-1" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'It is ready — send anyway' }));

    expect(screen.queryByRole('status')).toBeNull(); // the hold is gone
    // The click told neither the server nor another device. (The queue's own debounced PUT of its list may land
    // in the meantime; it carries no release.)
    const others = fetchMock.mock.calls.filter(([url]) => !/^\/api\/sessions\/s1\/queue$/.test(String(url)));
    expect(others).toEqual([]);

    // The card is replaced (a restart gives it a new terminal): the hold and the action are back.
    useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'idle', startHeard: false, terminalId: 'term-2' }) as never]]) });
    rerender(<QueueTab sessionId="s1" sessionStatus="idle" terminalId="term-2" />);
    expect(screen.getByRole('status')).toHaveTextContent(/waiting for the session to report that it started/i);
    expect(screen.getByRole('button', { name: 'It is ready — send anyway' })).toBeInTheDocument();
  });

  it('no other hold offers the release', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ userCancelledAt: Date.now() }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(screen.queryByRole('button', { name: 'It is ready — send anyway' })).toBeNull();
  });

  it('with the queue collapsed, its header still says it is paused (and expanding shows the notice)', async () => {
    useUiStore.setState({ queuePanelCollapsed: true });
    useSessionStore.setState({ sessions: new Map([['s1', session({ userCancelledAt: Date.now() }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    const toggle = screen.getByRole('button', { name: /QUEUE/ });
    expect(toggle).toHaveTextContent(/paused/i);
    await userEvent.setup().click(toggle);
    expect(screen.getByRole('status')).toHaveTextContent(/paused/i);
    // Expanded, the notice says it — the header chip would only repeat it.
    expect(screen.getByRole('button', { name: /QUEUE/ })).not.toHaveTextContent(/paused/i);
  });

  it('shows nothing for a normal session, or when the queue is empty', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({}) as never]]) });
    const { unmount } = render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(screen.queryByRole('status')).toBeNull();
    unmount();

    useQueueStore.setState({ queues: new Map() });
    useSessionStore.setState({ sessions: new Map([['s1', session({ userCancelledAt: Date.now() }) as never]]) });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

/**
 * The header count: how many rows are active (enabled — the scheduler may
 * send them) and how many are inactive (switched off with their own toggle,
 * shown on the row as a "Paused" chip).
 */
describe('QueueTab — header count', () => {
  const row = (id: number, over: Record<string, unknown> = {}) =>
    ({ id, sessionId: 's1', text: `prompt ${id}`, position: id, createdAt: 0, type: 'once', ...over });
  const header = () => screen.getByRole('button', { name: /QUEUE/ });

  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    try { localStorage.removeItem('queue-panel-collapsed'); } catch { /* ignore */ }
  });

  it('splits the total into active and inactive rows', () => {
    const rows = [row(1), row(2, { disabled: true }), row(3), row(4, { disabled: true }), row(5, { execState: 'main' })];
    useQueueStore.setState({ queues: new Map([['s1', rows as never]]), automation: new Map(), composeDrafts: new Map() });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(header()).toHaveTextContent('QUEUE (3 active · 2 inactive)');
  });

  // Oct 21 2026: a paused one-off said nothing (its meta line was empty); only a 0.55 fade marked it.
  it('labels every paused row "Paused", a plain one-off too, and no row that is on', () => {
    const rows = [row(1, { disabled: true }), row(2), row(3, { disabled: true, type: 'loop', intervalMs: 3_600_000, nextFireAt: 0 })];
    useQueueStore.setState({ queues: new Map([['s1', rows as never]]), automation: new Map(), composeDrafts: new Map() });
    const { container } = render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    const items = [...container.querySelectorAll('[data-queue-item]')];
    expect(items.map((el) => el.querySelector('[data-paused-chip]')?.textContent ?? null)).toEqual(['Paused', null, 'Paused']);
  });

  it('still says "0 inactive" when every row is on — that is the answer, not noise', () => {
    useQueueStore.setState({ queues: new Map([['s1', [row(1), row(2)] as never]]), automation: new Map(), composeDrafts: new Map() });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(header()).toHaveTextContent('QUEUE (2 active · 0 inactive)');
  });

  it('an empty queue stays "(0)"', () => {
    useQueueStore.setState({ queues: new Map(), automation: new Map(), composeDrafts: new Map() });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(header()).toHaveTextContent(/^.?QUEUE \(0\)$/);
  });

  it('counts live: switching a row off moves it from active to inactive', async () => {
    useQueueStore.setState({ queues: new Map([['s1', [row(1), row(2)] as never]]), automation: new Map(), composeDrafts: new Map() });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    useQueueStore.getState().updateItem('s1', 1, { disabled: true });
    expect(await screen.findByRole('button', { name: /QUEUE \(1 active · 1 inactive\)/ })).toBeInTheDocument();
  });

  it('never says "paused" in the count — that word belongs to the held-queue chip', () => {
    useQueueStore.setState({ queues: new Map([['s1', [row(1, { disabled: true })] as never]]), automation: new Map(), composeDrafts: new Map() });
    render(<QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />);
    expect(header()).not.toHaveTextContent(/paused/i);
  });
});

/**
 * The float control: the QUEUE panel's way out into its own window. The window's
 * own copy renders QueueTab with `floating`, which has to differ from the docked
 * one in three ways: no float button (it already is one), always expanded, and a
 * header that cannot rewrite the docked strip's collapse flag.
 */
describe('QueueTab — float (pop out to its own window)', () => {
  const FLOAT = { name: /Detach Queue into its own window/ };
  const session = { sessionId: 's1', title: 'KTS Agent', projectName: 'kts', status: 'waiting', terminalId: 'term-1' };
  const openMock = vi.mocked(openQueuePopout);
  /** The panel's root element — the one that carries the `collapsed` class. Found through the
   *  compose box, because the float window's header is not a button. */
  const panelRoot = () =>
    screen.getByPlaceholderText(/Add a prompt to the queue/i).closest('[class*="queuePanel"]') as HTMLElement;
  const docked = () => (
    <>
      <QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" />
      <ToastContainer />
    </>
  );

  beforeEach(() => {
    platform.isMobile = false;
    openMock.mockReset();
    openMock.mockResolvedValue('native');
    useQueueStore.setState({ queues: new Map(), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map([['s1', session as never]]), selectedSessionId: null });
    // A fresh profile: the docked default is collapsed.
    useUiStore.setState({ queuePanelCollapsed: true });
    try { localStorage.removeItem('queue-panel-collapsed'); } catch { /* ignore */ }
  });

  it('switches List view / Card view with the shared switch, without collapsing the queue (Dec 10 2026)', async () => {
    useUiStore.setState({ queuePanelCollapsed: false, queueViewMode: 'card' });
    render(docked());
    const group = screen.getByRole('group', { name: 'View' });
    expect(within(group).getByRole('button', { name: 'Card view' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.setup().click(within(group).getByRole('button', { name: 'List view' }));
    expect(useUiStore.getState().queueViewMode).toBe('list');
    expect(panelRoot().className).not.toMatch(/collapsed/);
  });

  it('offers a float button in the header', () => {
    render(docked());
    expect(screen.getByRole('button', FLOAT)).toBeInTheDocument();
  });

  it('does not offer it on a phone: a second window is not a phone workflow', () => {
    platform.isMobile = true;
    render(docked());
    expect(screen.queryByRole('button', FLOAT)).toBeNull();
  });

  it("floats this session's queue, titled after the session", async () => {
    render(docked());
    await userEvent.setup().click(screen.getByRole('button', FLOAT));
    expect(openMock).toHaveBeenCalledWith({ sessionId: 's1', label: 'Queue — KTS Agent' });
  });

  it.each(['native', 'browser'] as const)(
    'collapses the docked panel once a window opened (%s): the window shows the queue now',
    async (outcome) => {
      openMock.mockResolvedValue(outcome);
      useUiStore.setState({ queuePanelCollapsed: false });
      render(docked());
      await userEvent.setup().click(screen.getByRole('button', FLOAT));
      await vi.waitFor(() => expect(panelRoot().className).toMatch(/collapsed/));
      expect(useUiStore.getState().queuePanelCollapsed).toBe(true);
      expect(localStorage.getItem('queue-panel-collapsed')).toBe('1');
    },
  );

  it.each(['blocked', 'unsupported'] as const)(
    'keeps the docked panel open when no window opened (%s): the queue must not vanish behind the error',
    async (outcome) => {
      openMock.mockResolvedValue(outcome);
      useUiStore.setState({ queuePanelCollapsed: false });
      render(docked());
      await userEvent.setup().click(screen.getByRole('button', FLOAT));
      await screen.findByText(/Pop-ups are blocked|isn't available in this app build/i);
      expect(panelRoot().className).not.toMatch(/collapsed/);
      expect(useUiStore.getState().queuePanelCollapsed).toBe(false);
    },
  );

  it('says so when the browser blocked the popup', async () => {
    openMock.mockResolvedValue('blocked');
    render(docked());
    await userEvent.setup().click(screen.getByRole('button', FLOAT));
    expect(await screen.findByText(/Pop-ups are blocked/i)).toBeInTheDocument();
  });

  it('says so when this app build cannot float the queue', async () => {
    openMock.mockResolvedValue('unsupported');
    render(docked());
    await userEvent.setup().click(screen.getByRole('button', FLOAT));
    expect(await screen.findByText(/isn't available in this app build/i)).toBeInTheDocument();
  });

  it('stays quiet when it worked', async () => {
    render(docked());
    await userEvent.setup().click(screen.getByRole('button', FLOAT));
    await Promise.resolve();
    expect(screen.queryByText(/Pop-ups are blocked|isn't available in this app build/i)).toBeNull();
  });

  describe("as the float window's own copy (floating)", () => {
    const floating = () => (
      <QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" fullHeight floating />
    );

    it('has no float button: it already is one', () => {
      render(floating());
      expect(screen.queryByRole('button', FLOAT)).toBeNull();
    });

    it('has no collapse button either: the float window is the whole window', () => {
      useUiStore.setState({ queuePanelCollapsed: false });
      render(floating());
      expect(screen.queryByRole('button', { name: /^(Collapse|Expand) the queue$/ })).toBeNull();
    });

    it('opens expanded even when the docked strip is collapsed', () => {
      useUiStore.setState({ queuePanelCollapsed: true });
      render(floating());
      expect(panelRoot().className).not.toMatch(/collapsed/);
    });

    it('opens expanded on a fresh profile, where the docked default is collapsed', () => {
      render(floating());
      expect(panelRoot().className).not.toMatch(/collapsed/);
    });

    it("has a static header, not a disabled button — and it cannot rewrite the docked strip's collapse flag", async () => {
      // Seeded EXPANDED: a stray `setQueuePanelCollapsed(!collapsed)` in the float (whose
      // `collapsed` is forced false) would write true / '1', so this is the seed that catches it.
      useUiStore.setState({ queuePanelCollapsed: false });
      localStorage.setItem('queue-panel-collapsed', '0');
      render(floating());
      // A disabled button would be announced as "dimmed" for a label that has nothing to act on.
      expect(screen.queryByRole('button', { name: /QUEUE/ })).toBeNull();
      const label = screen.getByText(/QUEUE/);
      await userEvent.setup().click(label);
      expect(useUiStore.getState().queuePanelCollapsed).toBe(false);
      expect(localStorage.getItem('queue-panel-collapsed')).toBe('0');
      expect(panelRoot().className).not.toMatch(/collapsed/);
    });
  });
});

/**
 * The header's collapse button: the fold the "▶ QUEUE" label does, as an icon at
 * the end of the row with the panel's other action (float). It stays in the row
 * while collapsed, as "Expand the queue", so nothing beside it moves.
 */
describe('QueueTab — collapse button', () => {
  const COLLAPSE = { name: 'Collapse the queue' };
  const EXPAND = { name: 'Expand the queue' };
  const panelRoots = () =>
    screen.getAllByPlaceholderText(/Add a prompt to the queue/i)
      .map((el) => el.closest('[class*="queuePanel"]') as HTMLElement);
  const strip = () => <QueueTab sessionId="s1" sessionStatus="waiting" terminalId="term-1" fullHeight />;
  const headerButtons = () =>
    within(screen.getByRole('button', { name: /QUEUE/ }).closest('[class*="queueHeader"]') as HTMLElement)
      .getAllByRole('button');

  beforeEach(() => {
    platform.isMobile = false;
    useQueueStore.setState({ queues: new Map(), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    useUiStore.setState({ queuePanelCollapsed: false });
    try { localStorage.removeItem('queue-panel-collapsed'); } catch { /* ignore */ }
  });

  it('folds the queue to its header, then offers to expand it', async () => {
    render(strip());
    const label = () => screen.getByRole('button', { name: /QUEUE/ });
    expect(label()).toHaveAttribute('aria-expanded', 'true');
    await userEvent.setup().click(screen.getByRole('button', COLLAPSE));
    expect(panelRoots()[0].className).toMatch(/collapsed/);
    expect(useUiStore.getState().queuePanelCollapsed).toBe(true);
    expect(localStorage.getItem('queue-panel-collapsed')).toBe('1');
    // The state is announced once, on the ▶ label; the icon's own name says what it will do.
    expect(label()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', EXPAND)).not.toHaveAttribute('aria-expanded');
    expect(screen.queryByRole('button', COLLAPSE)).toBeNull();
  });

  it('expands it again from the same place', async () => {
    useUiStore.setState({ queuePanelCollapsed: true });
    render(strip());
    await userEvent.setup().click(screen.getByRole('button', EXPAND));
    expect(panelRoots()[0].className).not.toMatch(/collapsed/);
    expect(useUiStore.getState().queuePanelCollapsed).toBe(false);
    expect(screen.getByRole('button', COLLAPSE)).toBeInTheDocument();
  });

  it('agrees with the ▶ QUEUE label: both drive one state', async () => {
    render(strip());
    await userEvent.setup().click(screen.getByRole('button', { name: /QUEUE/ }));
    expect(screen.getByRole('button', { name: /QUEUE/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', EXPAND)).toBeInTheDocument();
  });

  it('collapses every docked copy at once: the strip and the QUEUE tab show one queue', async () => {
    render(<>{strip()}{strip()}</>);
    await userEvent.setup().click(screen.getAllByRole('button', COLLAPSE)[0]);
    const roots = panelRoots();
    expect(roots).toHaveLength(2);
    for (const root of roots) expect(root.className).toMatch(/collapsed/);
  });

  it('sits last, after the float button, and the row keeps its controls when it flips', async () => {
    render(strip());
    const before = headerButtons();
    expect(before[before.length - 1]).toBe(screen.getByRole('button', COLLAPSE));
    expect(before[before.length - 2]).toBe(screen.getByRole('button', { name: /Detach Queue into its own window/ }));
    await userEvent.setup().click(screen.getByRole('button', COLLAPSE));
    const after = headerButtons();
    expect(after).toHaveLength(before.length);
    expect(after[after.length - 1]).toBe(screen.getByRole('button', EXPAND));
  });

  it('is not offered on a phone: there the QUEUE tab is the queue, never folded (AASC-18)', () => {
    platform.isMobile = true;
    useUiStore.setState({ queuePanelCollapsed: true });
    render(strip());
    expect(screen.queryByRole('button', COLLAPSE)).toBeNull();
    expect(screen.queryByRole('button', EXPAND)).toBeNull();
    expect(panelRoots()[0].className).not.toMatch(/collapsed/);
  });
});

/**
 * A long prompt is cut off in the queue (one line in the list, a few lines in a
 * card), and reading all of it used to mean opening EDIT. Each item gets an
 * unfold/fold toggle; this is the wiring between QueueTab and QueueItemText —
 * the measuring and the toggle itself are covered in QueueItemText.test.tsx.
 */
describe('QueueTab — expanding a long prompt', () => {
  const LONG_A = 'Okay, so as we can see that um, we have a testing real Android form named Kason test.';
  const LONG_B = 'add icon button to filter session by AI type like claude code and codex please';
  const SHORT = '/update-feature-docs';
  const SHOW = /show full prompt/i;
  const HIDE = /collapse prompt/i;

  const items = [
    { id: 'a', sessionId: 's1', text: LONG_A, position: 0, createdAt: 0, type: 'once' },
    { id: 'b', sessionId: 's1', text: LONG_B, position: 1, createdAt: 0, type: 'once' },
    { id: 'c', sessionId: 's1', text: SHORT, position: 2, createdAt: 0, type: 'once' },
  ];

  let harness: ReturnType<typeof installClipHarness>;
  beforeEach(() => {
    // List and Card are desktop layouts (a phone has one): never inherit a phone from a test above.
    platform.isMobile = false;
    harness = installClipHarness(200);
    localStorage.removeItem('queue-panel-collapsed');
    useQueueStore.setState({ queues: new Map([['s1', items as never]]), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  });
  afterEach(() => {
    // Unmount BEFORE touching the store: a store update under a mounted QueueTab re-renders it outside act.
    cleanup();
    harness.restore();
    useUiStore.setState({ queueViewMode: 'card' });
  });

  for (const layout of ['list', 'card'] as const) {
    describe(`${layout} layout`, () => {
      beforeEach(() => { useUiStore.setState({ queueViewMode: layout }); });

      it('offers the toggle on the prompts that are cut off, and not on the one that fits', async () => {
        render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        expect(await screen.findAllByRole('button', { name: SHOW })).toHaveLength(2);
        expect(screen.getByText(SHORT)).toBeInTheDocument();
      });

      it('expands only the prompt whose toggle was clicked, and folds it again', async () => {
        const user = userEvent.setup();
        render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        const [first] = await screen.findAllByRole('button', { name: SHOW });

        await user.click(first);
        expect(screen.getByText(LONG_A)).toHaveAttribute('data-expanded', 'true');
        expect(screen.getByText(LONG_B)).toHaveAttribute('data-expanded', 'false');
        expect(screen.getAllByRole('button', { name: SHOW })).toHaveLength(1);

        await user.click(screen.getByRole('button', { name: HIDE }));
        expect(screen.getByText(LONG_A)).toHaveAttribute('data-expanded', 'false');
        expect(screen.getAllByRole('button', { name: SHOW })).toHaveLength(2);
      });

      it('marks the row of an expanded prompt (list: its pieces stay level with the first line)', async () => {
        const user = userEvent.setup();
        render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        const rowOf = (text: string) => screen.getByText(text).closest('[class*="queueItem"], [class*="queueCard"]') as HTMLElement;
        await user.click((await screen.findAllByRole('button', { name: SHOW }))[0]);
        if (layout === 'list') {
          expect(rowOf(LONG_A).className).toMatch(/queueItemExpanded/);
          expect(rowOf(LONG_B).className).not.toMatch(/queueItemExpanded/);
        } else {
          // Cards stack their pieces already; they take no row class.
          expect(rowOf(LONG_A).className).not.toMatch(/queueItemExpanded/);
        }
      });

      it('does not send, move or delete anything: the toggle only changes what is shown', async () => {
        const user = userEvent.setup();
        render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        await user.click((await screen.findAllByRole('button', { name: SHOW }))[0]);
        expect(useQueueStore.getState().queues.get('s1')).toHaveLength(3);
        expect(useQueueStore.getState().queues.get('s1')?.map((i) => i.id)).toEqual(['a', 'b', 'c']);
      });

      it('keeps a prompt expanded across a switch to another session and back', async () => {
        const user = userEvent.setup();
        const { rerender } = render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        await user.click((await screen.findAllByRole('button', { name: SHOW }))[0]);
        expect(screen.getByText(LONG_A)).toHaveAttribute('data-expanded', 'true');

        rerender(<QueueTab sessionId="s2" sessionStatus="idle" terminalId={null} />);
        expect(screen.queryByText(LONG_A)).toBeNull();
        rerender(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
        expect(screen.getByText(LONG_A)).toHaveAttribute('data-expanded', 'true');
      });

      it('is view state of one panel: the same queue shown twice expands independently', async () => {
        const user = userEvent.setup();
        render(
          <>
            <QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />
            <QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} fullHeight />
          </>,
        );
        const toggles = await screen.findAllByRole('button', { name: SHOW });
        expect(toggles).toHaveLength(4);
        await user.click(toggles[0]);
        const [inStrip, inTab] = screen.getAllByText(LONG_A);
        expect(inStrip).toHaveAttribute('data-expanded', 'true');
        expect(inTab).toHaveAttribute('data-expanded', 'false');
      });
    });
  }
});

/** Cards had no drag icon and only faded when held (Oct 22 2026): both layouts now
 *  show the grip, and a held card is carried like a List row. */
describe('QueueTab — drag to reorder', () => {
  const GRIP = '[title="Drag to reorder (press and hold on touch)"]';
  const items = [
    { id: 1, sessionId: 's1', text: 'first prompt', position: 0, createdAt: 0, type: 'once' },
    { id: 2, sessionId: 's1', text: 'second prompt', position: 1, createdAt: 0, type: 'once' },
  ];

  beforeEach(() => {
    platform.isMobile = false;
    useQueueStore.setState({ queues: new Map([['s1', items as never]]), automation: new Map(), composeDrafts: new Map() });
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  });
  afterEach(() => {
    cleanup();
    useUiStore.setState({ queueViewMode: 'card' });
  });

  for (const layout of ['list', 'card'] as const) {
    it(`shows the grip on every ${layout} item`, () => {
      useUiStore.setState({ queueViewMode: layout });
      const { container } = render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
      const rows = [...container.querySelectorAll('[data-queue-item]')];
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.querySelector(GRIP)).not.toBeNull();
    });
  }

  it('carries a card picked up with the mouse, and lets go of it on release', () => {
    useUiStore.setState({ queueViewMode: 'card' });
    const { container } = render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} />);
    const card = container.querySelector('[data-queue-item="1"]') as HTMLElement;
    const grid = card.parentElement as HTMLElement;
    // Side by side, 280 wide: jsdom lays nothing out, and one column is carried like List rows.
    for (const [id, left] of [[1, 0], [2, 290]] as const) {
      const el = container.querySelector(`[data-queue-item="${id}"]`) as HTMLElement;
      el.getBoundingClientRect = () => ({
        left, right: left + 280, top: 0, bottom: 100, width: 280, height: 100, x: left, y: 0,
        toJSON() { return this; },
      }) as DOMRect;
    }

    fireEvent.pointerDown(card, { clientX: 10, clientY: 10, button: 0, pointerType: 'mouse' });
    act(() => {
      fireEvent(window, new (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent(
        'pointermove', { clientX: 40, clientY: 10, bubbles: true, cancelable: true },
      ));
    });
    expect(grid.className).toMatch(/queueCardGridCarry/);
    expect(card.className).toMatch(/dragging/);
    expect(card.style.getPropertyValue('--queue-drag-dx')).not.toBe('');

    act(() => { fireEvent(window, new Event('pointerup', { bubbles: true })); });
    expect(grid.className).not.toMatch(/queueCardGridCarry/);
    expect(card.style.getPropertyValue('--queue-drag-dx')).toBe('');
  });
});

/** A person's Send: the Mac types it (server/queueItemSend.ts), the row says how it went. */
describe('QueueTab — Send', () => {
  let n = 0;
  let sid = '';
  let mac: ReturnType<typeof createFakeMac>;
  const prompt = (id: number, text: string, over: Partial<QueueItem> = {}): QueueItem =>
    ({ id, sessionId: sid, text, position: id, createdAt: id, type: 'once', ...over });
  const claude = (over: Record<string, unknown> = {}) =>
    useSessionStore.setState({ sessions: new Map([[sid, { sessionId: sid, status: 'waiting', cliSource: 'claude', ...over } as never]]), selectedSessionId: sid });
  const tab = (status = 'waiting') => render(<QueueTab sessionId={sid} sessionStatus={status} terminalId="term-1" />);
  const row = (id: number) => within(document.querySelector<HTMLElement>(`[data-queue-item="${id}"]`)!);

  beforeEach(() => {
    sid = `send-${++n}`;
    mac = createFakeMac();
    mac.agentTakes = false;
    vi.stubGlobal('fetch', mac.fetch);
    useQueueStore.setState({ queues: new Map(), automation: new Map(), composeDrafts: new Map() });
    claude();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says Sending… from the press on, and the row goes once the agent took it', async () => {
    mac.change(sid, [prompt(7, 'describe this', { images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] })]);
    tab();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Send prompt 1' }));
    const busy = screen.getByRole('button', { name: 'Sending… prompt 1' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(row(7).getByText('Sending… waiting for Claude to take it')).toBeInTheDocument();
    await user.click(busy);
    await waitFor(() => expect(mac.asked).toHaveLength(1));
    act(() => mac.end('taken'));
    expect(document.querySelector('[data-queue-item]')).toBeNull();
  });

  it('a prompt Claude didn’t take stays first, says so and goes again only when asked', async () => {
    mac.change(sid, [prompt(1, 'first'), prompt(2, 'second')]);
    tab();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Send prompt 1' }));
    act(() => mac.end('in-box'));
    expect(row(1).getByText('Typed, but Claude hasn’t taken it')).toBeInTheDocument();
    expect(row(2).getByRole('button', { name: 'Send prompt 2' })).toBeInTheDocument();
    await user.click(row(1).getByRole('button', { name: 'Send again prompt 1' }));
    await waitFor(() => expect(mac.typed()).toEqual(['first', 'first']));
  });

  it('while Claude asks something no prompt can be sent, and the first one says why', async () => {
    mac.change(sid, [prompt(1, 'first'), prompt(2, 'second')]);
    claude({ status: 'approval' });
    render(<ToastContainer />);
    tab('approval');
    const words = 'Claude is asking you something. Answer it first';
    expect(row(1).getByText(words)).toBeInTheDocument();
    expect(row(2).queryByText(words)).toBeNull();
    for (const id of [1, 2]) expect(row(id).getByRole('button', { name: `Send prompt ${id}` })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(row(2).getByRole('button', { name: 'Send prompt 2' }));
    expect(await screen.findAllByText(words)).toHaveLength(2);
    expect(mac.asked).toEqual([]);
  });

  it('a refusal is said, and Send is ready for another try', async () => {
    mac.refusal = { status: 409, body: { code: 'AGENT_NOT_RUNNING' } };
    mac.change(sid, [prompt(1, 'first')]);
    render(<ToastContainer />);
    tab();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send prompt 1' }));
    expect(await screen.findByText('Claude isn’t running in this session’s terminal')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send prompt 1' })).not.toHaveAttribute('aria-busy');
    expect(useQueueStore.getState().queues.get(sid)).toHaveLength(1);
  });
});

describe('QueueTab — Claude’s suggested next prompt (Oct 26 2026)', () => {
  const withSuggestion = (text: string | null) => {
    useSessionStore.setState({
      sessions: new Map([['s-sg', { sessionId: 's-sg', status: 'waiting', promptSuggestion: text ? { text, at: 1 } : null } as never]]),
      selectedSessionId: 's-sg',
    });
  };
  beforeEach(() => {
    platform.isMobile = false;
    useQueueStore.setState({ queues: new Map(), composeDrafts: new Map() } as never);
  });
  afterEach(() => cleanup());

  it('shows it as the empty box’s placeholder, and Tab fills the box with it', () => {
    withSuggestion('run the tests again');
    render(<QueueTab sessionId="s-sg" sessionStatus="waiting" terminalId={null} />);
    const box = screen.getByPlaceholderText('run the tests again ⇥ Tab to use') // the matcher collapses the two spaces;
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(box).toHaveValue('run the tests again');
  });

  it('leaves Tab alone once something is typed, or with no suggestion', () => {
    withSuggestion(null);
    render(<QueueTab sessionId="s-sg" sessionStatus="waiting" terminalId={null} />);
    const box = screen.getByPlaceholderText(/Add a prompt to the queue/i);
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(box).toHaveValue('');
    cleanup();
    withSuggestion('run the tests again');
    render(<QueueTab sessionId="s-sg" sessionStatus="waiting" terminalId={null} />);
    const typed = screen.getByPlaceholderText(/Tab to use/);
    fireEvent.change(typed, { target: { value: 'my own' } });
    fireEvent.keyDown(typed, { key: 'Tab' });
    expect(typed).toHaveValue('my own');
  });
});
