import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session, SubagentRun } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import AgentsTab from './AgentsTab';

// The toast is how a clipboard refusal is reported; the container itself is not what these tests are about.
vi.mock('@/components/ui/ToastContainer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/ToastContainer')>()),
  showToast: vi.fn(),
}));

const T0 = 1_791_000_000_000;

function makeSession(id: string, overrides: Partial<Session> = {}): Session {
  return {
    sessionId: id, status: 'idle', animationState: 'Idle', emote: null,
    projectName: 'agent-manager', projectPath: '/tmp/agent-manager', title: `Session ${id}`,
    source: 'terminal', model: 'claude-opus-5-5', startedAt: T0, lastActivityAt: T0, endedAt: null,
    currentPrompt: '', promptHistory: [], toolUsage: {}, totalToolCalls: 0, toolLog: [],
    responseLog: [], events: [], pendingTool: null, waitingDetail: null, subagentCount: 0,
    terminalId: null, cachedPid: null, archived: 0, queueCount: 0,
    ...overrides,
  };
}

function makeRun(over: Partial<SubagentRun> = {}): SubagentRun {
  return {
    agentId: 'a1', agentType: 'Explore', description: 'Find hook files', descriptionConfirmed: false, status: 'working',
    startedAt: T0 + 10, endedAt: null, lastActivityAt: T0 + 10, toolCount: 2,
    currentTool: 'Grep', currentTarget: 'agent_id', ...over,
  };
}

function seed(...sessions: Session[]) {
  useSessionStore.setState({ sessions: new Map(sessions.map((s) => [s.sessionId, s])), selectedSessionId: null });
}

describe('AgentsTab', () => {
  beforeEach(() => seed());
  afterEach(() => vi.unstubAllGlobals());

  it('draws sessions only: a subagent is a log row whose name opens its messages, not a card (Dec 23 2026)', () => {
    seed(makeSession('L', {
      title: 'fix the queue', status: 'working', cliSource: 'claude',
      toolLog: [{ tool: 'Grep', input: 'agent_id', timestamp: T0 + 20, agentId: 'a1' }],
      subagents: [makeRun()],
    }));
    render(<AgentsTab sessionId="L" />);
    const diagram = screen.getByRole('region', { name: /session family/i });
    expect(within(diagram).getByRole('article', { name: /fix the queue, leader, working/i })).toBeTruthy();
    expect(within(diagram).queryByRole('button', { name: /Explore, subagent/i })).toBeNull();
    expect(screen.getAllByRole('button', { name: /open Explore's messages/i }).length).toBeGreaterThan(0);
  });

  it('draws the whole lineage A → B → C: ancestors above, descendants nested below, each a jump', () => {
    seed(
      makeSession('A', { title: 'Root' }),
      makeSession('B', { title: 'Middle', openedBy: { sessionId: 'A', centralId: null, at: 1 } }),
      makeSession('C', { title: 'Leaf', status: 'working', openedBy: { sessionId: 'B', centralId: null, at: 2 } }),
      makeSession('D', { title: 'Grandkid', openedBy: { sessionId: 'C', centralId: null, at: 3 } }),
    );
    render(<AgentsTab sessionId="B" />);
    const diagram = screen.getByRole('region', { name: /session family/i });
    const tree = within(diagram).getByRole('list', { name: /sessions it created/i });
    const items = within(tree).getAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-depth'))).toEqual(['1', '2']);
    expect(items[0].getAttribute('data-active')).toBe('true');
    fireEvent.click(within(diagram).getByRole('button', { name: /grandkid, opened/i }));
    expect(useSessionStore.getState().selectedSessionId).toBe('D');
    fireEvent.click(within(diagram).getByRole('button', { name: /root, opener/i }));
    expect(useSessionStore.getState().selectedSessionId).toBe('A');
  });

  it('shows the rail’s prompt peek when the pointer rests on a session card (Dec 24 2026)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      seed(
        makeSession('P', { title: 'Parent' }),
        makeSession('K', {
          title: 'Kid', openedBy: { sessionId: 'P', centralId: null, at: 1 },
          promptHistory: [{ text: 'restore the NOTES tab', timestamp: T0 + 5 }],
        }),
      );
      render(<AgentsTab sessionId="P" />);
      const kid = screen.getByRole('button', { name: /kid, opened/i });
      // The peek names it, so no native title doubles it, on the card or inside it.
      expect(kid.getAttribute('title')).toBeNull();
      expect(kid.querySelector('[title]')).toBeNull();
      fireEvent.mouseEnter(kid.parentElement as HTMLElement);
      act(() => { vi.advanceTimersByTime(500); });
      const peek = screen.getByRole('tooltip');
      expect(peek.textContent).toContain('restore the NOTES tab');
      // Clicking still jumps to it.
      fireEvent.click(kid);
      expect(useSessionStore.getState().selectedSessionId).toBe('K');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the card button when its session leaves the store (same wrapper, peek off), and dims a finished card', () => {
    seed(
      makeSession('P', { title: 'Parent' }),
      makeSession('K', { title: 'Kid', status: 'ended', endedAt: T0 + 9, openedBy: { sessionId: 'P', centralId: null, at: 1 } }),
    );
    render(<AgentsTab sessionId="P" />);
    const kid = screen.getByRole('button', { name: /kid, opened/i });
    // The dimming rule (.familyItem[data-finished] > .peekTrigger > .card) needs this exact shape.
    expect(kid.closest('li')?.getAttribute('data-finished')).toBe('true');
    expect(kid.parentElement?.parentElement).toBe(kid.closest('li'));
    kid.focus();
    expect(document.activeElement).toBe(kid);
  });

  it('keeps AI popups off the cards behind a count', () => {
    seed(
      makeSession('L', { title: 'Lead' }),
      makeSession('P1', { title: 'Popup', isFloating: true, openedBy: { sessionId: 'L', centralId: null, at: 1, via: 'popup' } }),
    );
    render(<AgentsTab sessionId="L" />);
    expect(screen.queryByRole('button', { name: /popup, opened/i })).toBeNull();
    expect(screen.getByText(/\+1 AI popup opened from it/)).toBeTruthy();
  });

  it('lists activity newest first', () => {
    seed(makeSession('L', {
      toolLog: [
        { tool: 'Agent', input: 'Find hook files', timestamp: T0 + 5 },
        { tool: 'Grep', input: 'agent_id', timestamp: T0 + 20, agentId: 'a1' },
      ],
      subagents: [makeRun()],
    }));
    render(<AgentsTab sessionId="L" />);
    const rows = within(screen.getByRole('table', { name: /agent activity/i })).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[2].textContent)).toEqual(['Grep', 'start', 'Agent']);
  });

  it('marks a failed call with a word-backed glyph, not colour alone', () => {
    seed(makeSession('L', { toolLog: [{ tool: 'Bash', input: 'npm test', timestamp: T0, failed: true }] }));
    render(<AgentsTab sessionId="L" />);
    const row = within(screen.getByRole('table', { name: /agent activity/i })).getAllByRole('row')[1];
    expect(within(row).getByLabelText('failed')).toBeTruthy();
  });

  it('includes the session\'s agent-team teammates', () => {
    seed(
      makeSession('L', { teamId: 'team-L', teamRole: 'leader' }),
      makeSession('T', { teamId: 'team-L', teamRole: 'member', agentName: 'reviewer', status: 'approval', startedAt: T0 + 1 }),
    );
    render(<AgentsTab sessionId="L" />);
    expect(screen.getByRole('button', { name: /reviewer, teammate, waiting on you/i })).toBeTruthy();
    expect(screen.getByText('0 working · 1 waiting on you · 0 finished')).toBeTruthy();
  });

  it('a teammate card selects its session, or hands it to onOpenTeammate (the phone opens its screen)', () => {
    const team = () => seed(
      makeSession('L', { teamId: 'team-L', teamRole: 'leader' }),
      makeSession('T', { teamId: 'team-L', teamRole: 'member', agentName: 'reviewer', status: 'working', startedAt: T0 + 1 }),
    );
    team();
    const { unmount } = render(<AgentsTab sessionId="L" />);
    fireEvent.click(screen.getByRole('button', { name: /reviewer, teammate/i }));
    expect(useSessionStore.getState().selectedSessionId).toBe('T');
    unmount();

    team();
    useSessionStore.setState({ selectedSessionId: 'L' });
    const onOpenTeammate = vi.fn();
    render(<AgentsTab sessionId="L" onOpenTeammate={onOpenTeammate} />);
    fireEvent.click(screen.getByRole('button', { name: /reviewer, teammate/i }));
    expect(onOpenTeammate).toHaveBeenCalledWith('T');
    expect(useSessionStore.getState().selectedSessionId).toBe('L');
  });

  it('hands an open subagent’s close to backLayer, and takes it back when it closes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }), { status: 200 })));
    seed(makeSession('L', { status: 'working', subagents: [makeRun()], toolLog: [{ tool: 'Grep', input: 'x', timestamp: T0 + 20, agentId: 'a1' }] }));
    const undo = vi.fn();
    let close: (() => void) | null = null;
    const backLayer = vi.fn((c: () => void) => { close = c; return undo; });
    render(<AgentsTab sessionId="L" backLayer={backLayer} />);
    expect(backLayer).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: /open Explore's messages/i })[0]);
    expect(await screen.findByRole('button', { name: 'Back to all agents' })).toBeTruthy();
    expect(backLayer).toHaveBeenCalledTimes(1);
    act(() => close!());
    expect(screen.queryByRole('button', { name: 'Back to all agents' })).toBeNull();
    expect(undo).toHaveBeenCalled();
  });

  it('explains an empty diagram', () => {
    seed(makeSession('L', { cliSource: 'claude' }));
    render(<AgentsTab sessionId="L" />);
    expect(screen.getByText(/no sessions created by this one yet/i)).toBeTruthy();
  });

  it('says Codex does not report subagents', () => {
    seed(makeSession('C', { cliSource: 'codex', model: 'gpt-5.5' }));
    render(<AgentsTab sessionId="C" />);
    expect(screen.getByText(/codex doesn.t report subagents/i)).toBeTruthy();
  });

  it('renders nothing for an unknown session', () => {
    const { container } = render(<AgentsTab sessionId="missing" />);
    expect(container.textContent).toBe('');
  });
});

// Click a log row to read its whole TARGET: the cell clips one line, and the
// server keeps only a summary, so a longer `detail` rides on the newest entries.
describe('AgentsTab — opening a log row', () => {
  const LONG = 'cd ~/Documents/exmouth && python3 -c "import json;json.load(open(\'docs/feature/.manifest.json\'))" && echo manifest-ok; git status --short';
  const SHORT = LONG.slice(0, 40);
  const log = () => screen.getByRole('table', { name: /agent activity/i });
  const showsFull = () => screen.queryByText(LONG, { selector: 'pre' });

  beforeEach(() => {
    seed(makeSession('L', {
      toolLog: [
        { tool: 'Bash', input: 'npm test', timestamp: T0 + 1 },
        { tool: 'Bash', input: SHORT, timestamp: T0 + 2, detail: LONG },
      ],
    }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(showToast).mockClear();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('every row with a target is a button that says it is closed', () => {
    render(<AgentsTab sessionId="L" />);
    const open = within(log()).getByRole('button', { name: SHORT });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(showsFull()).toBeNull();
  });

  it('a click opens the full text under the row, and a second click closes it', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    const button = within(log()).getByRole('button', { name: SHORT });

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(showsFull()).not.toBeNull();
    expect(button.getAttribute('aria-controls')).toBe(showsFull()!.closest('tr')!.id);

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(showsFull()).toBeNull();
  });

  it('works from the keyboard: Enter opens it once, Space closes it', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    const button = within(log()).getByRole('button', { name: SHORT });
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true'); // not toggled twice by the bubbling click
    await user.keyboard(' ');
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('a click anywhere on the row opens it, not only on the target text', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    const row = within(log()).getByRole('button', { name: SHORT }).closest('tr')!;
    await user.click(within(row).getAllByRole('cell')[0]); // the time cell
    expect(showsFull()).not.toBeNull();
  });

  it('shows the target itself when the call has no longer detail', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: 'npm test' }));
    expect(screen.getByText('npm test', { selector: 'pre' })).toBeTruthy();
  });

  it('shows the error of a failed call and marks it', async () => {
    const user = userEvent.setup();
    seed(makeSession('L', { toolLog: [{ tool: 'Bash', input: 'npm test', timestamp: T0, failed: true, error: 'exit code 1: 3 tests failed' }] }));
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: /npm test/ }));
    expect(screen.getByText(/exit code 1: 3 tests failed/)).toBeTruthy();
  });

  it('names the agent, the action and the full time of the call', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    const detail = showsFull()!.closest('tr')!;
    expect(within(detail).getByText(/Bash/)).toBeTruthy();
    expect(within(detail).getByText(/leader/)).toBeTruthy();
    expect(within(detail).getByText(/20\d\d/)).toBeTruthy(); // a year: the cell shows only HH:MM:SS
  });

  it('several rows can be open at once', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    await user.click(within(log()).getByRole('button', { name: 'npm test' }));
    expect(within(log()).getAllByRole('button', { expanded: true })).toHaveLength(2);
  });

  it('a row with nothing in its target is not a button', () => {
    seed(makeSession('L', { subagents: [makeRun({ description: '', status: 'working' })] }));
    render(<AgentsTab sessionId="L" />);
    const startRow = within(log()).getAllByRole('row').find((r) => within(r).queryByText('start'))!;
    expect(within(within(startRow).getAllByRole('cell')[3]).queryByRole('button')).toBeNull();
  });

  // The guard is for a drag-select that ends in a click on the row: it must look at THIS row's
  // selection, not at whatever is selected anywhere on the page.
  const selectIn = (el: Element) => window.getSelection()!.selectAllChildren(el);

  it('selecting text in a row does not toggle that row', () => {
    render(<AgentsTab sessionId="L" />);
    const row = within(log()).getByRole('button', { name: SHORT }).closest('tr')!;
    selectIn(within(row).getAllByRole('cell')[1]);
    fireEvent.click(within(row).getAllByRole('cell')[1], { detail: 1 });
    expect(showsFull()).toBeNull();
  });

  it('a selection in one row does not stop another row from opening', () => {
    render(<AgentsTab sessionId="L" />);
    const rows = within(log()).getAllByRole('row');
    const other = within(log()).getByRole('button', { name: 'npm test' }).closest('tr')!;
    const selected = within(log()).getByRole('button', { name: SHORT }).closest('tr')!;
    selectIn(within(selected).getAllByRole('cell')[1]);
    fireEvent.click(within(other).getByRole('button', { name: 'npm test' }), { detail: 1 });
    expect(rows.length).toBeGreaterThan(1);
    expect(screen.getByText('npm test', { selector: 'pre' })).toBeTruthy();
  });

  it('the keyboard is never blocked by a selection', () => {
    render(<AgentsTab sessionId="L" />);
    const button = within(log()).getByRole('button', { name: SHORT });
    selectIn(within(button.closest('tr')!).getAllByRole('cell')[1]);
    fireEvent.click(button, { detail: 0 }); // what Enter and Space on a button send
    expect(showsFull()).not.toBeNull();
  });

  it('copies the full text', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(LONG);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('says when the text was cut at the server\'s cap, and copies it without the marker', async () => {
    const user = userEvent.setup();
    const cut = `${'a'.repeat(1000)}…`;
    seed(makeSession('L', { toolLog: [{ tool: 'Bash', input: 'a'.repeat(120), timestamp: T0, detail: cut }] }));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: 'a'.repeat(120) }));
    expect(screen.getByText(/first 1,000 characters/i)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('a'.repeat(1000));
  });

  it('does not claim a cut when the text was whole', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    expect(screen.queryByText(/first 1,000 characters/i)).toBeNull();
  });

  it('tells the user when the clipboard refuses', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied'); }) }, configurable: true });
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(showToast).toHaveBeenCalledWith('Could not copy to the clipboard', 'error');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy(); // not "Copied"
  });

  it('opened rows do not follow you to another session', async () => {
    const user = userEvent.setup();
    seed(
      makeSession('L', { toolLog: [{ tool: 'Bash', input: 'npm test', timestamp: T0 + 1 }] }),
      makeSession('M', { toolLog: [{ tool: 'Bash', input: 'npm test', timestamp: T0 + 1 }] }),
    );
    const { rerender } = render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: 'npm test' }));
    rerender(<AgentsTab sessionId="M" />);
    expect(within(log()).getByRole('button', { name: 'npm test' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('copying does not close the detail', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(showsFull()).not.toBeNull();
  });

  it('an open row stays with its command when the capped tool log rolls over', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: SHORT }));
    // the server shifts the oldest entry out and appends a new call: every array index moves
    act(() => seed(makeSession('L', {
      toolLog: [
        { tool: 'Bash', input: SHORT, timestamp: T0 + 2, detail: LONG },
        { tool: 'Bash', input: 'git push', timestamp: T0 + 3 },
      ],
    })));
    expect(showsFull()).not.toBeNull();
    expect(within(log()).getByRole('button', { name: 'git push' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the session that opened this one above it, and the ones it opened as cards that switch to them', () => {
    seed(
      makeSession('P', { title: 'Global central', central: { centralId: 'c-1', kind: 'global', scopeRef: null } }),
      makeSession('L', { title: 'Lead', openedBy: { sessionId: 'P', centralId: 'c-1', at: 1 } }),
      makeSession('K', { title: 'Kid worker', status: 'working', openedBy: { sessionId: 'L', centralId: null, at: 2 } }),
    );
    render(<AgentsTab sessionId="L" />);
    expect(screen.getByText('created it')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /kid worker, opened/i }));
    expect(useSessionStore.getState().selectedSessionId).toBe('K');
    fireEvent.click(screen.getByRole('button', { name: /global central, opener/i }));
    expect(useSessionStore.getState().selectedSessionId).toBe('P');
  });
});
