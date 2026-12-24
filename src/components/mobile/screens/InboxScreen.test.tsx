// InboxScreen.test.tsx — the Inbox tab (AASC-43): every kind of item, the filters,
// answering in place, Continue, opening the session, and this phone's read marks.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PendingRequest, Session } from '@/types';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'phone', getClientLabel: () => 'iPhone' }));
vi.mock('@/lib/presenceClient', () => ({
  claimControl: vi.fn(async () => ({ ok: true, controller: null })),
  requestControl: vi.fn(async () => ({ ok: true })),
  grantControl: vi.fn(async () => ({ ok: true, controller: null })),
  releaseControl: vi.fn(async () => ({ ok: true, released: true })),
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import InboxScreen from './InboxScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { usePhoneConfirmStore } from '@/stores/phoneConfirmStore';
import type { McpConfirmView } from '@/types/mcpConfirm';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { DEFAULT_RESUME_PROMPT } from '@/lib/resumeWatchdog';

const NOW = Date.now();

function session(id: string, title: string, status: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id, title, status, projectName: 'proj', lastActivityAt: NOW - 60_000, responseLog: [], terminalId: `term-${id}`,
    cliSource: 'claude', pendingRequest: null, pendingTool: null, pendingToolDetail: null, waitingDetail: null, ...extra,
  } as unknown as Session;
}

const bash: PendingRequest = { id: 'toolu_1', kind: 'permission', cli: 'claude', tool: 'Bash', raisedAt: NOW - 120_000, source: 'permission_request', input: { command: 'npm run build' } };
const ask: PendingRequest = {
  id: 'q1', kind: 'question', cli: 'claude', tool: 'AskUserQuestion', raisedAt: NOW - 90_000, source: 'pre_tool_use',
  input: { questions: [{ question: 'Which payment phase applies?', options: [] }] }, options: [{ label: 'Deposit' }, { label: 'Final' }],
};

function load() {
  useSessionStore.setState({
    sessions: new Map([
      ['a', session('a', 'agent-manager-2', 'approval', { pendingRequest: bash })],
      ['b', session('b', 'exmouth-erp-1', 'input', { pendingRequest: ask })],
      ['c', session('c', 'aasc-backend-1', 'waiting', { interruption: { kind: 'api_error', line: 'API Error: 529', detectedAt: NOW - 30_000 } as Session['interruption'] })],
      ['d', session('d', 'website-1', 'waiting', { responseLog: [{ text: 'Updated the pricing page and checked the build.', timestamp: NOW - 720_000 }] })],
    ]),
  });
  useWsStore.setState({ snapshotReceived: true });
}

function stubMac() {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (/\/prompt$/.test(url)) return { ok: true, status: 202, json: async () => ({ success: true, data: { accepted: true, key: body?.key } }) };
    if (/\/prompt\//.test(url)) return { ok: true, status: 200, json: async () => ({ success: true, data: { state: 'submitted' } }) };
    return { ok: true, status: 202, json: async () => ({ success: true, data: { accepted: true } }) };
  }));
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  usePhoneConfirmStore.setState({ confirms: [] });
  useAttentionStore.setState({ alerts: [] });
  load();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('InboxScreen', () => {
  it('lists what waits first: approvals, questions and stopped turns', () => {
    stubMac();
    render(<InboxScreen />);
    const items = screen.getAllByTestId('inbox-item');
    expect(items.map((i) => within(i).getByText(/agent-manager-2|exmouth-erp-1|aasc-backend-1/).textContent)).toEqual(['agent-manager-2', 'exmouth-erp-1', 'aasc-backend-1']);
    // An approval shows its whole command, not a clipped line, above Allow (Oct 20 2026).
    expect(screen.getByTestId('inbox-command')).toHaveTextContent('npm run build');
    expect(screen.queryByText('Wants to run: npm run build')).not.toBeInTheDocument();
    expect(screen.getByText('Which payment phase applies?')).toBeInTheDocument();
    expect(screen.getByText('Stopped: API Error: 529')).toBeInTheDocument();
    expect(screen.queryByText(/pricing page/)).not.toBeInTheDocument();
  });

  it('shows finished turns under Finished, and everything under All', () => {
    stubMac();
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Finished 1' }));
    expect(screen.getAllByTestId('inbox-item')).toHaveLength(1);
    expect(screen.getByText('Updated the pricing page and checked the build.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByTestId('inbox-item')).toHaveLength(4);
  });

  it('answers an approval in place, without "Always allow" (that one is decided in the session)', async () => {
    const calls = stubMac();
    render(<InboxScreen />);
    const item = screen.getAllByTestId('inbox-item')[0];
    expect(within(item).queryByRole('button', { name: 'Always allow' })).not.toBeInTheDocument();
    fireEvent.click(within(item).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(calls[0]).toEqual({ url: '/api/sessions/a/requests/toolu_1/answer', body: { choice: 'allow_once' } }));
  });

  it('picks a question’s option in place', async () => {
    const calls = stubMac();
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'option', optionIndex: 0 }));
  });

  it('continues a stopped turn through the Mac’s confirmed send', async () => {
    const calls = stubMac();
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/sessions/c/prompt')?.body).toMatchObject({ text: DEFAULT_RESUME_PROMPT, mode: 'now' }));
  });

  it('opens the session’s chat on this tab’s stack', () => {
    stubMac();
    const pushSpy = vi.spyOn(usePhoneNavStore.getState(), 'push');
    usePhoneNavStore.setState({ push: pushSpy });
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: /agent-manager-2: .*Open the session/ }));
    expect(pushSpy).toHaveBeenCalledWith('/sessions/a/chat');
  });

  it('opens a terminal-only request’s terminal over its chat, so Back returns to Chat (AASC-56)', () => {
    stubMac();
    useSessionStore.setState({ sessions: new Map([['e', session('e', 'guess-1', 'approval')]]) });
    usePhoneNavStore.setState({ tab: 'inbox', stacks: { ...usePhoneNavStore.getState().stacks, inbox: ['/inbox'] } });
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }));
    expect(usePhoneNavStore.getState().stacks.inbox).toEqual(['/inbox', '/sessions/e/chat', '/sessions/e/terminal']);
  });

  it('marks everything read on this phone', () => {
    stubMac();
    render(<InboxScreen />);
    expect(screen.getAllByRole('img', { name: 'Unread' })).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    expect(screen.queryAllByRole('img', { name: 'Unread' })).toHaveLength(0);
    expect(Object.keys(JSON.parse(localStorage.getItem('aasc.inboxRead') ?? '{}'))).toHaveLength(4);
  });

  it('says plainly when nothing waits', () => {
    stubMac();
    useSessionStore.setState({ sessions: new Map([['d', session('d', 'website-1', 'waiting', { responseLog: [{ text: 'Done', timestamp: NOW - 10_000 }] })]]) });
    render(<InboxScreen />);
    expect(screen.getByText('Nothing needs you')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See 1 finished' }));
    expect(screen.getByText('Done')).toBeInTheDocument();
  });
});

describe('InboxScreen — central confirmations', () => {
  const card = (over: Partial<McpConfirmView> = {}): McpConfirmView => ({
    cardId: 'k1', centralId: 'c1', tool: 'session_kill', risk: 'ask', summary: 'Stop the session "api"',
    detail: null, targetSessionId: null, createdAt: NOW, expiresAt: NOW + 300_000, ...over,
  });

  it('shows the cards above the filter chips and the rows', () => {
    stubMac();
    usePhoneConfirmStore.setState({ confirms: [card()] });
    render(<InboxScreen />);
    const cardEl = screen.getByTestId('phone-confirm-card');
    const chips = screen.getByRole('group', { name: 'Show' });
    const rows = screen.getAllByTestId('inbox-item')[0];
    expect(cardEl.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cardEl.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Stop the session "api"')).toBeInTheDocument();
  });

  it('shows nothing extra when none wait', () => {
    stubMac();
    render(<InboxScreen />);
    expect(screen.queryByTestId('phone-confirm-card')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Central confirmations' })).toBeNull();
  });

  it('keeps the cards when the Finished filter is chosen', () => {
    stubMac();
    usePhoneConfirmStore.setState({ confirms: [card()] });
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: /Finished/ }));
    expect(screen.getByTestId('phone-confirm-card')).toBeInTheDocument();
  });

  it('does not say nothing needs you while a card waits', () => {
    stubMac();
    useSessionStore.setState({ sessions: new Map() });
    usePhoneConfirmStore.setState({ confirms: [card()] });
    render(<InboxScreen />);
    expect(screen.queryByText('Nothing needs you')).toBeNull();
    expect(screen.getByText('Nothing else needs you')).toBeInTheDocument();
  });

  it('drops a card that ran out', () => {
    stubMac();
    usePhoneConfirmStore.setState({ confirms: [card({ expiresAt: Date.now() - 1 })] });
    render(<InboxScreen />);
    expect(screen.queryByTestId('phone-confirm-card')).toBeNull();
  });
});

// Nov 26 2026: a central's alert waits in the Inbox; Dismiss closes it on every device.
describe('InboxScreen: a central’s alert', () => {
  const raised = {
    id: 'al1', key: 'stuck', sessionId: 'd', centralId: '', centralSessionId: 'a', message: 'Package step stuck 45m — lock held by run T26',
    raisedAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000, count: 1,
  };

  it('lists it under Waiting with its message and the central it came from, and Dismiss closes it', async () => {
    const calls = stubMac();
    useAttentionStore.setState({ alerts: [raised] });
    render(<InboxScreen />);
    const rows = screen.getAllByTestId('inbox-item');
    const row = rows.find((r) => r.getAttribute('data-kind') === 'alert');
    if (!row) throw new Error('no alert row');
    expect(rows[0]).toBe(row);
    expect(within(row).getByText('Package step stuck 45m — lock held by run T26')).toBeTruthy();
    expect(within(row).getByText('From agent-manager-2')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Waiting.*4/ })).toBeTruthy();

    fireEvent.click(within(row).getByRole('button', { name: 'Dismiss the alert on website-1' }));
    // Through the notifications center (Dec 21 2026), which closes the alert and records this phone.
    await waitFor(() => expect(calls.some((c) => c.url === '/api/notifications/dismiss' && c.body?.key === 'alert:al1')).toBe(true));
    expect(screen.getAllByTestId('inbox-item').some((r) => r.getAttribute('data-kind') === 'alert')).toBe(false);
  });

  it('leaves out an alert on a Silent session', () => {
    useSessionStore.setState((s) => ({ sessions: new Map([...s.sessions, ['d', { ...s.sessions.get('d')!, alertLevel: 'silent' } as Session]]) }));
    useAttentionStore.setState({ alerts: [raised] });
    render(<InboxScreen />);
    expect(screen.getAllByTestId('inbox-item').some((r) => r.getAttribute('data-kind') === 'alert')).toBe(false);
  });
});

// Dec 21 2026: History is the Mac's record of what asked and how each one ended.
describe('InboxScreen: History', () => {
  beforeEach(() => load());
  afterEach(() => vi.unstubAllGlobals());

  it('reads the record from the Mac and says how each one ended, by day', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return {
        ok: true, status: 200,
        json: async () => ({ ok: true, more: false, records: [{
          id: 'h1', key: 'local|a:approval', kind: 'approval', sessionId: 'a', computerId: null, computer: null,
          title: 'agent-manager-2', detail: 'approve Bash', raisedAt: NOW - 60_000, endedAt: NOW, end: 'answered',
          endedBy: 'iPhone', dismissedAt: null, dismissedBy: null, alertId: null,
        }] }),
      };
    }));
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    const row = await screen.findByTestId('inbox-history-item');
    expect(calls.some((u) => u.startsWith('/api/notifications?state=history'))).toBe(true);
    expect(within(row).getByText('approve Bash')).toBeTruthy();
    expect(within(row).getByText('answered on iPhone after 1m')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Today' })).toBeTruthy();
  });

  it('offers Retry when the Mac cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    render(<InboxScreen />);
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    expect(await screen.findByText('History could not be read')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
