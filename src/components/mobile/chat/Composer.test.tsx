// Composer.test.tsx — the message box (AASC-42). Two fixed buttons since Dec 24 2026: Send goes to the agent now, also
// while it works; Q adds to the queue. While a card waits, Send is its answer. The box empties once the Mac has the
// message, and what the agent didn't take is said above it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import type { DevicePresence, PendingRequest, Session } from '@/types';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'phone', getClientLabel: () => 'iPhone', getWindowOriginId: () => 'phone:w' }));
vi.mock('@/lib/presenceClient', () => ({
  claimControl: vi.fn(async () => ({ ok: true, controller: null })),
  requestControl: vi.fn(async () => ({ ok: true })),
  grantControl: vi.fn(async () => ({ ok: true, controller: null })),
  releaseControl: vi.fn(async () => ({ ok: true, released: true })),
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import Composer from './Composer';
import StatusStrip from './StatusStrip';
import { resetStopSent } from './useAgentStop';
import { usePresenceStore } from '@/stores/presenceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { waitingCardModel } from '@/lib/chat/waitingCardModel';

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stubMac(over: { prompt?: { status: number; body: unknown }; answer?: { status: number; body: unknown }; queue?: number } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    const reply = (status: number, json: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
    if (/\/prompt$/.test(url) && method === 'POST') {
      const r = over.prompt ?? { status: 202, body: { success: true, data: { accepted: true, key: body?.key } } };
      return reply(r.status, r.body);
    }
    if (/\/prompt\/[^/]+$/.test(url)) return reply(200, { success: true, data: { key: 'k', state: 'submitted' } });
    if (/\/answer$/.test(url)) {
      const r = over.answer ?? { status: 202, body: { success: true, data: { accepted: true } } };
      return reply(r.status, r.body);
    }
    if (/queue/.test(url) && method === 'PUT') return reply(over.queue ?? 200, { ok: true, updatedAt: Date.now() });
    return reply(200, { ok: true });
  }));
  return calls;
}

function device(clientId: string, isLocal: boolean): DevicePresence {
  return { clientId, label: clientId === 'desk' ? 'MacBook' : 'iPhone', address: '', isLocal, connections: 1, connectedAt: 1, lastSeenAt: 1 };
}

function presence(opts: { held?: boolean; writer?: string | null } = {}) {
  usePresenceStore.setState({ pendingRequests: new Map() });
  usePresenceStore.getState().applyPresence({
    devices: [device('phone', false), device('desk', true)],
    controllers: opts.held ? [{ sessionId: 's1', clientId: 'desk', label: 'MacBook', since: 1, lastActivityAt: Date.now(), online: true }] : [],
    restoreOwner: 'desk',
    workspaceWriter: opts.writer === undefined ? 'desk' : opts.writer,
  });
}

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', status: 'waiting', cliSource: 'claude', projectName: 'agent-manager', projectPath: '/Users/me/agent-manager',
    terminalId: 'term-1', model: 'claude-opus-5-5', events: [], pendingRequest: null, pendingTool: null, pendingToolDetail: null, waitingDetail: null,
    ...extra,
  } as unknown as Session;
}

function renderComposer(s: Session) {
  useSessionStore.setState({ sessions: new Map([[s.sessionId, s]]) });
  const card = waitingCardModel(s);
  return render(<Composer session={s} card={card} inputRef={createRef<HTMLTextAreaElement>()} />);
}

const type = (text: string) => fireEvent.change(screen.getByTestId('composer-input'), { target: { value: text } });
const sendButton = () => screen.getByTestId('composer-send');
const queueButton = () => screen.getByTestId('composer-queue');
const draft = () => useComposerDraftStore.getState().drafts.s1;
const queued = () => useQueueStore.getState().queues.get('s1') ?? [];
const prompts = (calls: Call[]) => calls.filter((c) => c.url.endsWith('/prompt') && c.method === 'POST');

/** ◔ under the box, then its Model and effort row. */
async function openModel() {
  fireEvent.click(screen.getByRole('button', { name: /Show details\.$/ }));
  fireEvent.click(await screen.findByRole('button', { name: /^Run mode, model and effort/ }));
  expect(await screen.findByTestId('model-sheet')).toBeInTheDocument();
}

beforeEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
  useQueueStore.setState({ queues: new Map(), automation: new Map() });
  presence();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Composer', () => {
  it.each([{ startHeard: false }])('keeps the draft and blocks every send until an unconfirmed start recovers: %j', async (readiness) => {
    const calls = stubMac();
    const s = session({ status: 'idle', ...readiness });
    const view = renderComposer(s);
    type('hi');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sendButton());
    fireEvent.click(screen.getByTestId('composer-quick-reply'));
    expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('hi');
    expect(screen.getByTestId('composer-input')).not.toBeDisabled();
    const recovered = session({ status: 'idle', terminalId: 'term-recovered', startHeard: true });
    view.rerender(<Composer session={recovered} card={null} inputRef={createRef<HTMLTextAreaElement>()} />);
    expect(screen.getByTestId('composer-input')).toHaveValue('hi');
    expect(sendButton()).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sendButton());
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/prompt'))).toHaveLength(1));
  });

  it('sends at once when the agent waits, through the Mac’s confirmed send', async () => {
    const calls = stubMac();
    renderComposer(session());
    type('run the tests');
    expect(sendButton()).toHaveAccessibleName('Send to Claude now');
    fireEvent.click(sendButton());

    await waitFor(() => expect(calls.some((c) => c.url === '/api/sessions/s1/prompt')).toBe(true));
    const post = calls.find((c) => c.url === '/api/sessions/s1/prompt')!;
    expect(post.body).toMatchObject({ text: 'run the tests', mode: 'now', ifNotTaken: 'queue' });
    expect(String(post.body?.key)).toMatch(/^[A-Za-z0-9._:-]{8,64}$/);
    await screen.findByText('Sent');
    expect(draft()).toBeUndefined();
    expect(calls.some((c) => /\/api\/sessions\/s1\/prompt\/.+/.test(c.url))).toBe(true);
  });

  // Nov 12 2026 (Online Lite): a card back from a server restart has no terminal, and one being started is
  // `connecting`. Send goes to the Mac either way; it starts the agent and types the prompt once it is up.
  it.each([
    ['still starting', session({ status: 'connecting' })],
    ['back without its terminal', session({ status: 'idle', terminalId: null })],
  ])('sends when the agent is %s, and says it is starting while the Mac holds it', async (_label, s) => {
    const calls = stubMac();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ url, method, body });
      const reply = (status: number, json: unknown) => ({ ok: true, status, json: async () => json });
      if (/\/prompt$/.test(url) && method === 'POST') return reply(202, { success: true, data: { accepted: true, key: body?.key } });
      if (/\/prompt\/[^/]+$/.test(url)) return reply(200, { success: true, data: { key: 'k', state: 'pending' } });
      return reply(200, { ok: true });
    }));
    renderComposer(s);
    type('hi');
    expect(sendButton()).not.toHaveAttribute('aria-disabled');
    // No "still starting" note under the box any more; the model chip keeps it as its reason.
    expect(screen.queryByText(/The agent is still starting/, { selector: 'p' })).not.toBeInTheDocument();
    fireEvent.click(sendButton());
    await waitFor(() => expect(calls.some((c) => c.url === '/api/sessions/s1/prompt' && c.method === 'POST')).toBe(true));
    expect(await screen.findByText('Starting Claude… your message goes in when it’s ready')).toBeInTheDocument();
  });

  it('keeps a draft per session on this phone', () => {
    stubMac();
    renderComposer(session());
    type('half a thought');
    expect(useComposerDraftStore.getState().drafts.s1).toBe('half a thought');
    expect(JSON.parse(localStorage.getItem('aasc.composerDrafts') ?? '{}')).toEqual({ s1: 'half a thought' });
  });

  it('while the agent works, Send passes the message on without stopping the work', async () => {
    const calls = stubMac();
    renderComposer(session({ status: 'working' }));
    type('also check the docs');
    expect(sendButton()).toHaveAccessibleName('Send to Claude now');
    expect(screen.getAllByRole('button', { name: /Stop the agent/ })).toHaveLength(1);
    fireEvent.click(sendButton());
    await waitFor(() => expect(prompts(calls)[0]?.body).toMatchObject({ text: 'also check the docs', mode: 'now' }));
    await waitFor(() => expect(draft()).toBeUndefined());
    expect(queued()).toEqual([]);
    expect(calls.some((c) => c.url.endsWith('/write'))).toBe(false);
  });

  it.each(['working', 'waiting'] as const)('Q adds an active item to the queue and types nothing (%s)', async (status) => {
    const calls = stubMac();
    renderComposer(session({ status }));
    type('then update the docs');
    expect(queueButton()).toHaveAccessibleName('Add to the queue');
    fireEvent.click(queueButton());
    expect(await screen.findByText('Added to queue')).toBeInTheDocument();
    expect(queued()).toHaveLength(1);
    expect(queued()[0]).toMatchObject({ text: 'then update the docs', type: 'once', nextFireAt: 0 });
    expect(queued()[0].disabled).toBeUndefined();
    expect(prompts(calls)).toEqual([]);
    expect(draft()).toBeUndefined();
  });

  it('Send goes ahead of the prompts that wait in the queue, and leaves them there', async () => {
    const calls = stubMac();
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 1, sessionId: 's1', text: 'first, run the tests', type: 'once', nextFireAt: 0, createdAt: 1 } as unknown as QueueItem]]]) });
    renderComposer(session({ status: 'waiting' }));
    type('this one first');
    fireEvent.click(sendButton());
    await waitFor(() => expect(prompts(calls)[0]?.body).toMatchObject({ mode: 'now', text: 'this one first' }));
    expect(queued().map((i) => i.text)).toEqual(['first, run the tests']);
  });

  it('keeps the message, and says so, when the Mac doesn’t store the queued one', async () => {
    stubMac({ queue: 500 });
    renderComposer(session({ status: 'working' }));
    type('later');
    fireEvent.click(queueButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your Mac didn’t save it. Your message is still here.');
    expect(draft()).toBe('later');
    expect(queued()).toEqual([]);
  });

  it('keeps the message in a locked box until the Mac has it, and one press sends one message', async () => {
    let answer = () => {};
    const calls: Call[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ url, method: init?.method ?? 'GET', body });
      if (url.endsWith('/prompt')) await new Promise<void>((r) => { answer = r; });
      return { ok: true, status: 202, json: async () => ({ success: true, data: { accepted: true, key: body?.key, state: 'submitted' } }) };
    }));
    renderComposer(session());
    type('run it');
    fireEvent.click(sendButton());
    await waitFor(() => expect(prompts(calls)).toHaveLength(1));
    const box = screen.getByTestId('composer-input');
    expect(box).toHaveValue('run it');
    expect(box).toHaveAttribute('readonly');
    fireEvent.click(sendButton());
    fireEvent.click(queueButton());
    await act(async () => { answer(); });
    await waitFor(() => expect(box).toHaveValue(''));
    expect(box).not.toHaveAttribute('readonly');
    expect(prompts(calls)).toHaveLength(1);
    expect(queued()).toEqual([]);
  });

  it('says a waiting queue needs the Mac when no AASC window is open there', () => {
    stubMac();
    presence({ writer: 'phone' });
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 1, sessionId: 's1', text: 'next', type: 'once', nextFireAt: 0, position: 0, createdAt: 1 } as QueueItem]]]) });
    renderComposer(session({ status: 'working' }));
    expect(screen.getByText('Sent when AASC is open on your Mac')).toBeInTheDocument();
  });

  describe('a message the agent didn’t take', () => {
    const kept = (why: string) => ({ id: 5, sessionId: 's1', text: 'fix it', type: 'once', nextFireAt: 0, position: 0, createdAt: 1, send: { id: 'phone-abcdefgh', state: 'not-taken', why, at: 1 } }) as unknown as QueueItem;
    const put = (item: QueueItem) => useQueueStore.setState({ queues: new Map([['s1', [item]]]) });

    it('is said above the box, with Send again', () => {
      stubMac();
      put(kept('unconfirmed'));
      renderComposer(session());
      const row = screen.getByTestId('composer-not-taken');
      expect(row).toHaveTextContent('Typed, but Claude hasn’t taken it');
      expect(screen.getByRole('button', { name: 'Send again' })).toBeEnabled();
      expect(screen.getByRole('button', { name: /^1 queued, 1 not sent/ })).toHaveAttribute('data-stuck');
    });

    it('says nothing about a prompt that the queue itself could not send', () => {
      stubMac();
      put({ ...kept('unconfirmed'), send: { id: 'queue-1', state: 'not-taken', at: 1 } } as QueueItem);
      renderComposer(session());
      expect(screen.queryByTestId('composer-not-taken')).toBeNull();
    });
  });

  const bash: PendingRequest = { id: 'toolu_9', kind: 'permission', cli: 'claude', tool: 'Bash', raisedAt: 1, source: 'permission_request', input: { command: 'rm -rf dist' } };

  it('while a permission waits, Send denies it, then tells Claude once the dialog closes', async () => {
    const calls = stubMac();
    renderComposer(session({ status: 'approval', pendingRequest: bash }));
    type('use the clean script instead');
    expect(sendButton()).toHaveTextContent(/^Deny and tell$/);
    expect(sendButton()).toHaveAccessibleName('Deny and tell Claude');
    fireEvent.click(sendButton());

    await waitFor(() => expect(calls.some((c) => c.url === '/api/sessions/s1/requests/toolu_9/answer')).toBe(true));
    expect(calls.find((c) => c.url.endsWith('/answer'))?.body).toEqual({ choice: 'deny' });
    expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(false);
    // The CLI takes the "No" and stops: the session leaves its dialog.
    act(() => { useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'waiting' })]]) }); });

    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/prompt'))?.body).toMatchObject({ text: 'use the clean script instead', mode: 'now' }));
  });

  it('if the dialog doesn’t close, the message goes as an interrupt (the Mac presses Esc, "No", first)', async () => {
    const calls = stubMac();
    renderComposer(session({ status: 'approval', pendingRequest: bash }));
    type('use the clean script instead');
    fireEvent.click(sendButton());

    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(true), { timeout: 5000 });
    expect(calls.find((c) => c.url.endsWith('/prompt'))?.body).toMatchObject({ mode: 'interrupt' });
  });

  it('a refused answer (the Mac didn\'t recognise the phone) stops there, keeping the text', async () => {
    const calls = stubMac({ answer: { status: 423, body: { code: 'control_held', driver: { label: 'MacBook', online: true } } } });
    renderComposer(session({ status: 'approval', pendingRequest: bash }));
    type('no, do this');
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your Mac didn’t recognise this phone');
    expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('no, do this');
  });

  // Oct 2026, by request: no control baton for people. Another device having typed last leaves
  // the box on, with no "… is driving" banner.
  it('stays on, with no driving banner, while another device typed last', () => {
    stubMac();
    presence({ held: true });
    renderComposer(session());
    expect(screen.getByTestId('composer-input')).not.toBeDisabled();
    expect(screen.queryByTestId('driving-banner')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Your Mac is driving')).toBeNull();
  });

  it('keeps the text and says why when the Mac refuses it', async () => {
    stubMac({ prompt: { status: 409, body: { code: 'busy' } } });
    renderComposer(session());
    type('one more');
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/still being typed/);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('one more');
  });

  it('answers a bare /model with the model sheet instead of sending it', async () => {
    const calls = stubMac();
    renderComposer(session());
    type('/model');
    act(() => { fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Escape' }); });
    fireEvent.click(sendButton());
    expect(await screen.findByTestId('model-sheet')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^Sonnet/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/prompt'))?.body).toMatchObject({ text: '/model sonnet', mode: 'now' }));
  });

  // Oct 2026, by request: model and effort picked in one visit. The Mac refuses a second prompt
  // while the first is still being typed, so the effort goes only once the model has landed.
  it('applies the model, then the effort once the model has landed', async () => {
    const calls = stubMac();
    renderComposer(session());
    await openModel();
    fireEvent.click(screen.getAllByRole('button', { name: /^Sonnet/ })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /^High/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: /^Apply/ }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/prompt') && c.method === 'POST')).toHaveLength(2));
    const order = calls.map((c) => (c.url.endsWith('/prompt') && c.method === 'POST' ? `send ${c.body?.text}` : /\/prompt\/[^/]+$/.test(c.url) ? 'poll' : null)).filter(Boolean);
    expect(order.indexOf('send /model sonnet')).toBeLessThan(order.indexOf('poll'));
    expect(order.indexOf('poll')).toBeLessThan(order.indexOf('send /effort high'));
  });

  it('opens its model sheet when Info asks for it, once (Oct 20 2026)', async () => {
    stubMac();
    useComposerDraftStore.getState().requestSheet('s1', 'model');
    renderComposer(session({ status: 'waiting' }));
    expect(await screen.findByRole('dialog', { name: 'Run mode, model and effort' })).toBeInTheDocument();
    expect(useComposerDraftStore.getState().sheetRequest).toBeNull();
  });

  it('leaves another session’s sheet request alone', async () => {
    stubMac();
    useComposerDraftStore.getState().requestSheet('other', 'model');
    renderComposer(session({ status: 'waiting' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('dialog', { name: 'Run mode, model and effort' })).toBeNull();
    expect(useComposerDraftStore.getState().sheetRequest).toMatchObject({ sessionId: 'other' });
    useComposerDraftStore.setState({ sheetRequest: null });
  });

  it('puts the queue and usage chips under the box, not above it, and no model name', () => {
    stubMac();
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 1, sessionId: 's1', text: 'next', position: 0, createdAt: 1 } as QueueItem]]]) });
    renderComposer(session());
    const box = screen.getByTestId('composer-input');
    for (const chip of [screen.getByRole('button', { name: /queued: open this session/ }), screen.getByRole('button', { name: /Show details\.$/ })]) {
      expect(box.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: /^Model / })).toBeNull();
  });

  it.each([
    ['the session has ended', () => {}, session({ status: 'ended' }), 'This session has ended'],
    ['the agent is still starting', () => {}, session({ status: 'connecting' }), 'The agent is still starting'],
  ])('turns the model row off, saying why, while %s', async (_label, setup, s, reason) => {
    const calls = stubMac();
    setup();
    renderComposer(s);
    fireEvent.click(screen.getByRole('button', { name: /Show details\.$/ }));
    expect(await screen.findByTestId('usage-sheet')).toHaveTextContent(reason);
    fireEvent.click(screen.getByText('Run mode, model and effort', { selector: 'span' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('model-sheet')).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/prompt'))).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBeUndefined();
  });

  it('opens the queue from the "N queued" chip, which shows just the count (its name says the rest)', () => {
    stubMac();
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 1, sessionId: 's1', text: 'x', position: 0, createdAt: 1 }]]]) });
    renderComposer(session());
    const chip = screen.getByRole('button', { name: /1 queued/ });
    expect(chip).toHaveTextContent(/^1$/);
  });

  describe('agents chip (Nov 8 2026): this turn\'s subagents at a glance', () => {
    const PROMPT_AT = 1_000;
    const run = (agentId: string, status: 'working' | 'done') => ({
      agentId, agentType: 'Explore', description: 'look', descriptionConfirmed: true, status,
      startedAt: PROMPT_AT + 1, endedAt: status === 'done' ? PROMPT_AT + 2 : null, lastActivityAt: PROMPT_AT + 2,
      toolCount: 3, currentTool: null, currentTarget: null,
    });
    const withRuns = (runs: ReturnType<typeof run>[]) =>
      session({ promptHistory: [{ text: 'go', timestamp: PROMPT_AT }], subagents: runs } as Partial<Session>);

    it('is hidden when no agent ran this turn', () => {
      stubMac();
      renderComposer(session());
      expect(screen.queryByRole('button', { name: /agent/i })).not.toBeInTheDocument();
    });

    it('shows finished-of-total while agents work', () => {
      stubMac();
      renderComposer(withRuns([run('a', 'working'), run('b', 'working'), run('c', 'done')]));
      const chip = screen.getByRole('button', { name: '2 agents running, 1 of 3 finished: open Agents' });
      expect(chip).toHaveTextContent(/^1\/3$/);
      expect(chip).toHaveAttribute('data-state', 'running');
    });

    it('shows a done tick with the total once every agent has finished', () => {
      stubMac();
      renderComposer(withRuns([run('a', 'done'), run('b', 'done')]));
      const chip = screen.getByRole('button', { name: 'All 2 agents finished: open Agents' });
      expect(chip).toHaveTextContent(/^2$/);
      expect(chip).toHaveAttribute('data-state', 'done');
    });

    it('opens the session\'s Agents tab', () => {
      stubMac();
      const showSegment = vi.spyOn(usePhoneNavStore.getState(), 'showSegment').mockImplementation(() => {});
      renderComposer(withRuns([run('a', 'working')]));
      fireEvent.click(screen.getByRole('button', { name: /agent running/ }));
      expect(showSegment).toHaveBeenCalledWith('s1', 'agents', true);
    });
  });

  describe('usage (Oct 20 2026): context window and plan limits', () => {
    const now = Date.now();
    const withUsage = (extra: Partial<Session> = {}) => session({
      runtime: { model: 'claude-opus-5-5', modelAt: 1, context: { pct: 59, size: 200_000, tokens: 118_312 }, contextAt: now },
      planUsage: { cli: 'claude', asOf: now - 3 * 60_000, windows: [
        { minutes: 300, usedPercent: 42, resetsAt: now + 133 * 60_000 },
        { minutes: 10080, usedPercent: 61, resetsAt: now + 3 * 24 * 3_600_000 },
      ] },
      ...extra,
    } as Partial<Session>);

    it('shows the conversation’s % alone; the plan limit is in its name and its sheet', () => {
      stubMac();
      renderComposer(withUsage());
      const chip = screen.getByRole('button', { name: /^Usage: context 59% used, 118k of 200k tokens\. Claude plan usage: 61% of the weekly limit used/ });
      expect(chip).toHaveTextContent(/^59%$/);
    });

    it('opens the Usage sheet: this session, then the account’s plan with resets and the reading’s age', async () => {
      stubMac();
      renderComposer(withUsage());
      fireEvent.click(screen.getByRole('button', { name: /^Usage:/ }));
      const sheet = await screen.findByTestId('usage-sheet');
      expect(sheet).toHaveTextContent('Context window');
      expect(sheet).toHaveTextContent('118k of 200k tokens');
      expect(sheet).toHaveTextContent('Claude Code plan · your account');
      expect(sheet).toHaveTextContent('5-hour limit');
      expect(sheet).toHaveTextContent(/Resets in 2h 1[23]m/);
      expect(sheet).toHaveTextContent('Weekly limit');
      expect(sheet).toHaveTextContent(/updated 3m ago/);
    });

    it('shows a plan limit once it is at 85% or more', () => {
      stubMac();
      renderComposer(withUsage({ planUsage: { cli: 'claude', asOf: now, windows: [{ minutes: 300, usedPercent: 91, resetsAt: now + 3_600_000 }] } } as Partial<Session>));
      expect(screen.getByRole('button', { name: /^Usage:/ })).toHaveTextContent('5h 91%');
    });

    it('shows no numbers while nothing has been reported', () => {
      stubMac();
      renderComposer(session());
      expect(screen.getByRole('button', { name: /Show details\.$/ })).toHaveTextContent(/^$/);
    });
  });
});

describe('Claude’s suggested next prompt (Oct 26 2026)', () => {
  const suggested = (extra: Partial<Session> = {}) => session({ promptSuggestion: { text: 'run the tests again', at: 1 }, ...extra } as Partial<Session>);

  it('shows it as the empty box’s placeholder, with a chip that fills the box', () => {
    presence();
    stubMac();
    renderComposer(suggested());
    expect(screen.getByTestId('composer-input').getAttribute('placeholder')).toBe('run the tests again');
    fireEvent.click(screen.getByRole('button', { name: 'Use Claude’s suggestion: run the tests again' }));
    expect(useComposerDraftStore.getState().drafts.s1).toBe('run the tests again');
    // Filled, not sent: it can still be edited.
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe('run the tests again');
  });

  it('steps aside once something is typed', () => {
    presence();
    stubMac();
    renderComposer(suggested());
    type('something else');
    expect(screen.queryByRole('button', { name: /Use Claude’s suggestion/ })).toBeNull();
  });

  it('is not offered while the box is off (the session ended)', () => {
    presence();
    stubMac();
    renderComposer(suggested({ status: 'ended' }));
    expect(screen.queryByRole('button', { name: /Use Claude’s suggestion/ })).toBeNull();
    expect(screen.getByTestId('composer-input').getAttribute('placeholder')).not.toBe('run the tests again');
  });

  it('Tab from a hardware keyboard (iPad) fills the empty box with it', () => {
    presence();
    stubMac();
    renderComposer(suggested());
    const box = screen.getByTestId('composer-input') as HTMLTextAreaElement;
    const notCancelled = fireEvent.keyDown(box, { key: 'Tab' });
    expect(notCancelled).toBe(false);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('run the tests again');
  });

  it('leaves Tab alone with no suggestion to use, so focus can move on', () => {
    presence();
    stubMac();
    renderComposer(session());
    expect(fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Tab', shiftKey: true })).toBe(true);
  });

  it('shows nothing without a suggestion', () => {
    presence();
    stubMac();
    renderComposer(session());
    expect(screen.queryByRole('button', { name: /Use Claude’s suggestion/ })).toBeNull();
  });
});

// Nov 13 2026: the working strip above the box became a chip at the bottom-left of the chips row
// (the status, its time, and the terminal's last lines on a tap) and a ■ beside the send button
// (the phone's one Stop, still one tap). The strip stays only in full-screen Chat (ChatView).
describe('while the agent works: the status chip and Stop', () => {
  const PEEK_KEY = 'aasc.peekOpen';
  const working = (extra: Partial<Session> = {}) => session({
    status: 'working',
    promptHistory: [{ text: 'run the tests', timestamp: Date.now() - 42_000 }],
    toolLog: [{ tool: 'Bash', timestamp: Date.now() - 1_000 }],
    ...extra,
  } as Partial<Session>);
  const chip = () => screen.getByRole('button', { name: /the terminal’s last lines$/ });

  beforeEach(() => {
    localStorage.removeItem(PEEK_KEY);
    resetStopSent();
  });

  it('puts the status and its time on a chip, first in the row under the box', () => {
    stubMac();
    renderComposer(working());
    expect(chip()).toHaveAccessibleName(/^Working · Bash · for 0:4\d: show the terminal’s last lines$/);
    expect(chip()).toHaveTextContent(/^0:4\d$/);
    expect(chip()).toHaveAttribute('aria-expanded', 'false');
    expect(chip().parentElement?.firstElementChild).toBe(chip());
  });

  it('opens and closes the terminal’s last lines from the chip, and the phone remembers', () => {
    stubMac();
    renderComposer(working());
    fireEvent.click(chip());
    expect(chip()).toHaveAttribute('aria-expanded', 'true');
    expect(chip()).toHaveAccessibleName(/: hide the terminal’s last lines$/);
    expect(localStorage.getItem(PEEK_KEY)).toBe('1');
    fireEvent.click(chip());
    expect(chip()).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem(PEEK_KEY)).toBe('0');
  });

  it('puts Stop beside the send button: one tap writes Esc, then it holds “Stopping…”', async () => {
    const calls = stubMac();
    renderComposer(working());
    const stop = screen.getByRole('button', { name: 'Stop the agent (Esc)' });
    expect(stop.compareDocumentPosition(sendButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(stop);
    await waitFor(() => expect(calls).toContainEqual({ url: '/api/terminals/term-1/write', method: 'POST', body: { data: '\x1b' } }));
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toHaveAttribute('aria-busy', 'true');
    expect(chip()).toHaveAccessibleName(/^Stopping · /);
    expect(calls.filter((c) => c.url.endsWith('/write'))).toHaveLength(1);
  });

  it('says why when the Mac refuses the Stop', async () => {
    stubMac();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (
      url.endsWith('/write')
        ? { ok: false, status: 500, json: async () => ({ success: false, error: 'boom' }) }
        : base(url, init)
    )));
    renderComposer(working());
    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent (Esc)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/./);
    expect(screen.getByRole('button', { name: 'Stop the agent (Esc)' })).not.toHaveAttribute('aria-busy');
  });

  it('still holds “Stopping…” after going full screen, where the strip’s Stop takes over', async () => {
    const calls = stubMac();
    const s = working({ promptHistory: [{ text: 'full screen', timestamp: Date.now() - 7_000 }] } as Partial<Session>);
    const { unmount } = renderComposer(s);
    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent (Esc)' }));
    await screen.findByRole('button', { name: 'Stopping…' });
    unmount(); // ⤢: the composer goes, full-screen Chat draws the strip
    render(<StatusStrip session={s} peek={[]} onOpenTerminal={() => {}} />);
    const held = screen.getByRole('button', { name: 'Stopping…' });
    expect(held).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(held); // a second Esc at the idle prompt would open Claude's rewind menu
    expect(calls.filter((c) => c.url.endsWith('/write'))).toHaveLength(1);
  });

  it('drops a failed Stop’s error when the turn ends, so the next turn starts clean', async () => {
    stubMac();
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (
      url.endsWith('/write')
        ? { ok: false, status: 500, json: async () => ({ success: false, error: 'boom' }) }
        : base(url, init)
    )));
    const { rerender } = renderComposer(working());
    fireEvent.click(screen.getByRole('button', { name: 'Stop the agent (Esc)' }));
    await screen.findByRole('alert');
    const idle = session();
    rerender(<Composer session={idle} card={waitingCardModel(idle)} inputRef={createRef<HTMLTextAreaElement>()} />);
    const next = working({ promptHistory: [{ text: 'again', timestamp: Date.now() }] } as Partial<Session>);
    rerender(<Composer session={next} card={waitingCardModel(next)} inputRef={createRef<HTMLTextAreaElement>()} />);
    expect(screen.getByRole('button', { name: 'Stop the agent (Esc)' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no Stop while Claude runs its Stop hooks; the chip says “Finishing up”', () => {
    stubMac();
    renderComposer(session({ status: 'waiting', stopHooksSince: Date.now() - 12_000 } as Partial<Session>));
    expect(chip()).toHaveAccessibleName(/^Finishing up · Stop hooks · for 0:1\d: show/);
    expect(chip()).toHaveAttribute('data-tone', 'quiet');
    expect(screen.queryByRole('button', { name: /Stop the agent/ })).toBeNull();
  });

  it('shows neither while the agent waits', () => {
    stubMac();
    renderComposer(session());
    expect(screen.queryByRole('button', { name: /the terminal’s last lines$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Stop the agent/ })).toBeNull();
  });
});
