// ✦ Explain in the AGENTS tab (Dec 3 2026): an opened row, a subagent card and a subagent's header open a popup
// that asks the server once per depth, shows the answer, and saves it for AI POPUPS.
// fetch is stubbed per URL and the IndexedDB helpers are mocked: no request leaves the test, nothing is stored.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session, SubagentRun } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useStepExplainStore } from '@/stores/stepExplainStore';
import { findExplanation, saveExplanation } from '@/lib/translationLog';
import { useUiStore } from '@/stores/uiStore';
import AgentsTab from './AgentsTab';

vi.mock('@/lib/translationLog', () => ({
  findExplanation: vi.fn(async () => undefined),
  saveExplanation: vi.fn(async () => 'saved-uuid'),
  findByUuid: vi.fn(async (uuid: string) => ({ uuid })),
}));

const T0 = 1_791_000_000_000;
const LONG = 'cd /repo && git stash push -q -- server/src && (cd server && timeout 900 dotnet build)';

function makeSession(id: string, overrides: Partial<Session> = {}): Session {
  return {
    sessionId: id, status: 'idle', animationState: 'Idle', emote: null,
    projectName: 'textpier', projectPath: '/tmp/textpier', title: `Session ${id}`,
    source: 'terminal', model: 'claude-opus-5-5', startedAt: T0, lastActivityAt: T0, endedAt: null,
    currentPrompt: '', promptHistory: [], toolUsage: {}, totalToolCalls: 0, toolLog: [],
    responseLog: [], events: [], pendingTool: null, waitingDetail: null, subagentCount: 0,
    terminalId: null, cachedPid: null, archived: 0, queueCount: 0,
    ...overrides,
  };
}

function makeRun(over: Partial<SubagentRun> = {}): SubagentRun {
  return {
    agentId: 'a1', agentType: 'Explore', description: 'Inventory the Live chat settings', descriptionConfirmed: true,
    status: 'done', startedAt: T0 + 10, endedAt: T0 + 600_000, lastActivityAt: T0 + 600_000, toolCount: 54,
    currentTool: null, currentTarget: null, ...over,
  };
}

function seed(...sessions: Session[]) {
  useSessionStore.setState({ sessions: new Map(sessions.map((s) => [s.sessionId, s])), selectedSessionId: null });
}

interface Call { url: string; body: Record<string, unknown> | null }
let calls: Call[] = [];
let reply: (body: Record<string, unknown>) => { status: number; json: unknown } = () => ({ status: 200, json: { success: true, data: { text: 'It rebuilds the server.' } } });

// The popup is lazy and brings react-markdown: load it once here, so no test's 1 s wait races the import.
beforeAll(async () => {
  await import('./ExplainPopover');
}, 30_000);

beforeEach(() => {
  calls = [];
  reply = (body) => ({ status: 200, json: { success: true, data: { text: `Answer (${String(body.depth)})` } } });
  useStepExplainStore.setState({ answers: new Map() });
  vi.mocked(findExplanation).mockReset().mockResolvedValue(undefined);
  vi.mocked(saveExplanation).mockReset().mockResolvedValue('saved-uuid');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ url, body });
    if (url.endsWith('/explain') && body) {
      const r = reply(body);
      return new Response(JSON.stringify(r.json), { status: r.status });
    }
    // The subagent view's transcript: none, so it shows the log rows.
    return new Response(JSON.stringify({ success: true, data: null }), { status: 200 });
  }));
  seed(makeSession('L', {
    toolLog: [
      { tool: 'Read', input: 'src/app.ts', timestamp: T0 + 1 },
      { tool: 'Bash', input: LONG.slice(0, 40), timestamp: T0 + 2, detail: LONG },
    ],
    subagents: [makeRun()],
  }));
});
afterEach(() => vi.unstubAllGlobals());

const log = () => screen.getByRole('table', { name: /agent activity/i });
const explainCalls = () => calls.filter((c) => c.url.endsWith('/explain'));
const popup = () => screen.findByTestId('explain-popover');

async function openBashRow() {
  const user = userEvent.setup();
  render(<AgentsTab sessionId="L" />);
  await user.click(within(log()).getByRole('button', { name: LONG.slice(0, 40) }));
  return user;
}

describe('✦ Explain on a log row', () => {
  it('an opened step offers Explain beside Copy; a closed one shows neither', async () => {
    render(<AgentsTab sessionId="L" />);
    expect(screen.queryByRole('button', { name: 'Explain' })).toBeNull();
    fireEvent.click(within(log()).getByRole('button', { name: LONG.slice(0, 40) }));
    const explain = screen.getByRole('button', { name: 'Explain' });
    expect(explain.closest('span')).toBe(screen.getByRole('button', { name: 'Copy' }).closest('span'));
  });

  it('asks about that step at the Simple depth, shows the answer and saves it', async () => {
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    expect(within(dialog).getByRole('heading')).toHaveTextContent(/Explain Bash · leader · \d\d:\d\d:\d\d/);
    expect(await within(dialog).findByText('Answer (simple)')).toBeTruthy();
    expect(explainCalls()).toEqual([
      { url: '/api/sessions/L/explain', body: { kind: 'step', at: T0 + 2, tool: 'Bash', nth: 0, depth: 'simple' } },
    ]);
    expect(saveExplanation).toHaveBeenCalledWith(expect.objectContaining({
      key: `explain-step|L|step|${T0 + 2}|Bash|0|simple`,
      response: 'Answer (simple)',
      originSessionId: 'L',
      originProjectName: 'textpier',
    }));
    expect(vi.mocked(saveExplanation).mock.calls[0][0].selection).toMatch(/· Simple\ncd \/repo && git stash/);
  });

  it('the saved answer opens in the session\'s AI POPUPS tab', async () => {
    const switched = vi.fn();
    const onSwitch = (e: Event) => switched((e as CustomEvent<{ tabId: string }>).detail.tabId);
    document.addEventListener('detailTabs:switchTab', onSwitch);
    try {
      const user = await openBashRow();
      await user.click(screen.getByRole('button', { name: 'Explain' }));
      await user.click(await screen.findByRole('button', { name: 'Open in AI popups' }));
      await waitFor(() => expect(switched).toHaveBeenCalledWith('aiPopups'));
      expect(useUiStore.getState().focusedAiPopup).toMatchObject({ uuid: 'saved-uuid' });
      expect(screen.queryByTestId('explain-popover')).toBeNull();
    } finally {
      document.removeEventListener('detailTabs:switchTab', onSwitch);
      useUiStore.setState({ focusedAiPopup: null });
    }
  });

  it('a window without a session panel has no such tab: it only says where the answer went', async () => {
    window.history.replaceState(null, '', '/?popout=terminal');
    try {
      const user = await openBashRow();
      await user.click(screen.getByRole('button', { name: 'Explain' }));
      expect(await screen.findByText('Saved to AI popups')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Open in AI popups' })).toBeNull();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('Detailed is asked once on its first show; going back to Simple asks nothing', async () => {
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    await within(dialog).findByText('Answer (simple)');
    await user.click(within(dialog).getByRole('tab', { name: 'Detailed' }));
    expect(await within(dialog).findByText('Answer (detailed)')).toBeTruthy();
    await user.click(within(dialog).getByRole('tab', { name: 'Simple' }));
    expect(within(dialog).getByText('Answer (simple)')).toBeTruthy();
    expect(explainCalls().map((c) => c.body?.depth)).toEqual(['simple', 'detailed']);
  });

  it('a saved answer is shown without asking; Ask again asks', async () => {
    vi.mocked(findExplanation).mockResolvedValue({ response: 'From before.', uuid: 'old' } as never);
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    expect(await within(dialog).findByText('From before.')).toBeTruthy();
    expect(explainCalls()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Ask again' }));
    expect(await within(dialog).findByText('Answer (simple)')).toBeTruthy();
    expect(explainCalls()).toHaveLength(1);
  });

  it('a refusal shows its words and Try again', async () => {
    let fail = true;
    reply = (body) => (fail
      ? { status: 502, json: { success: false, error: 'The explainer took too long. Try again.' } }
      : { status: 200, json: { success: true, data: { text: `Answer (${String(body.depth)})` } } });
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The explainer took too long. Try again.');
    expect(saveExplanation).not.toHaveBeenCalled();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByText('Answer (simple)')).toBeTruthy();
  });

  it('Esc closes it and puts focus back on Explain; the row stays open', async () => {
    const user = await openBashRow();
    const explain = screen.getByRole('button', { name: 'Explain' });
    await user.click(explain);
    const dialog = await popup();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('explain-popover')).toBeNull();
    expect(document.activeElement).toBe(explain);
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('Explain again on the same button closes it, and a press outside closes it', async () => {
    const user = await openBashRow();
    const explain = screen.getByRole('button', { name: 'Explain' });
    await user.click(explain);
    await popup();
    await user.click(explain);
    expect(screen.queryByTestId('explain-popover')).toBeNull();
    await user.click(explain);
    await popup();
    await user.click(screen.getByRole('region', { name: 'Session family' }));
    expect(screen.queryByTestId('explain-popover')).toBeNull();
  });

  it('closing it before the answer comes still saves the answer', async () => {
    let release: (() => void) | null = null;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      await new Promise<void>((r) => { release = r; });
      return new Response(JSON.stringify({ success: true, data: { text: 'Late answer.' } }), { status: 200 });
    }));
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    await popup();
    await waitFor(() => expect(release).not.toBeNull());
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('explain-popover')).toBeNull();
    await act(async () => release!());
    await waitFor(() => expect(saveExplanation).toHaveBeenCalledWith(expect.objectContaining({ response: 'Late answer.' })));
  });
});

describe('✦ Explain when things change under it', () => {
  it('a failed Ask again keeps the answer on screen and says why', async () => {
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    await within(dialog).findByText('Answer (simple)');
    reply = () => ({ status: 429, json: { success: false, error: 'Two explanations are already running. Try again in a moment.' } });
    await user.click(within(dialog).getByRole('button', { name: 'Ask again' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Two explanations are already running');
    expect(within(dialog).getByText('Answer (simple)')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Ask again' })).toBeEnabled();
  });

  it('switching session drops it, so coming back never shows it without its button', async () => {
    seed(
      makeSession('L', { toolLog: [{ tool: 'Bash', input: LONG.slice(0, 40), timestamp: T0 + 2, detail: LONG }] }),
      makeSession('M'),
    );
    const user = userEvent.setup();
    const view = render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: LONG.slice(0, 40) }));
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    await popup();
    view.rerender(<AgentsTab sessionId="M" />);
    expect(screen.queryByTestId('explain-popover')).toBeNull();
    view.rerender(<AgentsTab sessionId="L" />);
    expect(screen.queryByTestId('explain-popover')).toBeNull();
  });

  it('closes when its button leaves the page (the row rolled off the log)', async () => {
    const user = await openBashRow();
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    const dialog = await popup();
    await within(dialog).findByText('Answer (simple)');
    // The step falls out of the log: its row, and the Explain button in it, go away.
    act(() => {
      const s = useSessionStore.getState().sessions.get('L')!;
      seed({ ...s, toolLog: [{ tool: 'Read', input: 'src/app.ts', timestamp: T0 + 1 }] });
    });
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(screen.queryByTestId('explain-popover')).toBeNull());
  });
});

describe('✦ Explain on a subagent', () => {
  it('its start and finish rows explain the subagent too', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: 'Inventory the Live chat settings' }));
    await user.click(screen.getByRole('button', { name: 'Explain' }));
    await within(await popup()).findByText('Answer (simple)');
    expect(explainCalls()[0].body).toEqual({ kind: 'subagent', agentId: 'a1', depth: 'simple' });
  });

  it('an opened subagent has Explain in its header', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" />);
    await user.click(screen.getAllByRole('button', { name: /open Explore's messages/i })[0]);
    await user.click(await screen.findByRole('button', { name: 'Explain Explore' }));
    await within(await popup()).findByText('Answer (simple)');
    expect(explainCalls()[0].body).toEqual({ kind: 'subagent', agentId: 'a1', depth: 'simple' });
  });

  it('a subagent that has moved on is asked about afresh', async () => {
    const user = userEvent.setup();
    const step = { toolLog: [{ tool: 'Grep', input: 'x', timestamp: T0 + 20, agentId: 'a1' }] };
    seed(makeSession('L', { ...step, subagents: [makeRun({ status: 'working', endedAt: null, toolCount: 3 })] }));
    render(<AgentsTab sessionId="L" />);
    await user.click(screen.getAllByRole('button', { name: /open Explore's messages/i })[0]);
    await user.click(await screen.findByRole('button', { name: 'Explain Explore' }));
    await within(await popup()).findByText('Answer (simple)');
    await user.keyboard('{Escape}');
    act(() => seed(makeSession('L', { ...step, subagents: [makeRun({ status: 'working', endedAt: null, toolCount: 9 })] })));
    await user.click(screen.getByRole('button', { name: 'Explain Explore' }));
    await within(await popup()).findByText('Answer (simple)');
    expect(explainCalls()).toHaveLength(2);
  });
});

describe('where ✦ Explain is not offered', () => {
  it('the phone (explainable false): no Explain on rows, cards or the subagent header', async () => {
    const user = userEvent.setup();
    render(<AgentsTab sessionId="L" explainable={false} />);
    await user.click(within(log()).getByRole('button', { name: LONG.slice(0, 40) }));
    expect(screen.queryByRole('button', { name: /^Explain/ })).toBeNull();
    await user.click(screen.getAllByRole('button', { name: /open Explore's messages/i })[0]);
    await screen.findByRole('button', { name: 'Back to all agents' });
    expect(screen.queryByRole('button', { name: /^Explain/ })).toBeNull();
  });

  it('a teammate’s rows: their calls are in the teammate’s session', async () => {
    const user = userEvent.setup();
    seed(
      makeSession('L', { teamId: 'team-L', teamRole: 'leader' }),
      makeSession('T', {
        teamId: 'team-L', teamRole: 'member', agentName: 'reviewer',
        toolLog: [{ tool: 'Bash', input: 'npm run lint', timestamp: T0 + 5 }],
      }),
    );
    render(<AgentsTab sessionId="L" />);
    await user.click(within(log()).getByRole('button', { name: 'npm run lint' }));
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Explain' })).toBeNull();
  });
});
