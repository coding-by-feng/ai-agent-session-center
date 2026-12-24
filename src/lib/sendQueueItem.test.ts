/** A person's Send on a queued prompt (Dec 24 2026): when it goes, when it waits, and what it says when it can't. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import { showToast } from '@/components/ui/ToastContainer';
import { createFakeMac, type FakeMac } from '@/hooks/fakeMac.fixtures';
import { asShown, useQueueAskStore } from '@/stores/queueAskStore';
import { DEFAULT_AUTOMATION, useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
import { isAsking, queueItemStatus, sendHint, sendLabel, sendPlan, sendQueueItem, type SendTarget } from './sendQueueItem';

const ASKING = 'Claude is asking you something. Answer it first';

/** One session per test: the store keeps a record per session of what the Mac holds. */
let S = '';
let n = 0;
const item = (over: Partial<QueueItem> = {}): QueueItem => ({ id: 1, sessionId: S, text: 'run the tests', position: 0, createdAt: 1, ...over });
const session = (over: Partial<SendTarget> = {}): SendTarget => ({ sessionId: S, status: 'waiting', cliSource: 'claude', ...over });
const chain = (over: Partial<QueueItem> = {}): QueueItem => item({ beforeChain: [{ id: 2, text: 'first do this' }], afterChain: [{ id: 3, text: 'then that' }], ...over });
const plan = (it: QueueItem, target: Partial<SendTarget> = {}, automation: Partial<typeof DEFAULT_AUTOMATION> = {}) =>
  sendPlan(it, { ...DEFAULT_AUTOMATION, ...automation }, session(target));
const said = () => vi.mocked(showToast).mock.calls.map(([words]) => words);
const list = () => useQueueStore.getState().queues.get(S) ?? [];

beforeEach(() => {
  S = `person-${++n}`;
  vi.mocked(showToast).mockClear();
});

describe('sendPlan', () => {
  it('sends at once, whatever the prompt is: plain, a chain, a loop, a scheduled one', () => {
    for (const it_ of [item(), chain(), item({ type: 'loop', intervalMs: 60_000 }), item({ type: 'schedule', runAt: 5 })]) {
      expect(plan(it_)).toEqual({ kind: 'now' });
    }
  });

  it('passes a prompt on while the agent works: the agent queues it itself', () => {
    expect(plan(item(), { status: 'working' })).toEqual({ kind: 'now' });
    expect(plan(chain(), { status: 'prompting' })).toEqual({ kind: 'now' });
  });

  it('waits for the agent to be free with the next step of a chain, and with /model or /effort', () => {
    expect(plan(chain({ execState: 'main' }), { status: 'working' })).toEqual({ kind: 'when-free' });
    expect(plan(item({ text: '/model sonnet' }), { status: 'working' })).toEqual({ kind: 'when-free' });
    expect(plan(chain({ execState: 'main' }))).toEqual({ kind: 'now' });
    expect(plan(item({ text: '/model sonnet' }))).toEqual({ kind: 'now' });
  });

  it('sends nothing while the agent asks something: the prompt would answer it', () => {
    const asks: Partial<SendTarget>[] = [
      { status: 'approval' },
      { status: 'input' },
      { status: 'working', pendingRequest: { kind: 'permission' } },
      { status: 'working', pendingRequest: { kind: 'question' } },
      { status: 'waiting', pendingRequest: { kind: 'plan' } },
    ];
    for (const target of asks) {
      expect(isAsking(session(target))).toBe(true);
      expect(plan(item(), target)).toEqual({ kind: 'refuse', reason: ASKING });
      expect(plan(chain({ execState: 'main' }), target)).toEqual({ kind: 'refuse', reason: ASKING });
    }
    expect(isAsking(session())).toBe(false);
  });

  it('names the agent it is about, or none', () => {
    expect(plan(item(), { status: 'input', cliSource: 'codex' })).toMatchObject({ reason: 'Codex is asking you something. Answer it first' });
    expect(plan(item(), { status: 'input', cliSource: undefined })).toMatchObject({ reason: 'The agent is asking you something. Answer it first' });
  });

  it('sends a plain prompt that is switched off (a central adds them so, to be looked at first), paused queue or not', () => {
    expect(plan(item({ disabled: true }))).toEqual({ kind: 'now' });
    expect(plan(item(), {}, { paused: true })).toEqual({ kind: 'now' });
  });

  it('a chain, loop or schedule needs its switch and the queue on: its later steps go by themselves', () => {
    const off = { kind: 'refuse', reason: 'This prompt is switched off. Turn it on first' };
    const paused = { kind: 'refuse', reason: 'This session’s queue is paused. Resume it first' };
    for (const it_ of [chain(), item({ type: 'loop', intervalMs: 60_000 }), item({ type: 'schedule', runAt: 5 })]) {
      expect(plan({ ...it_, disabled: true })).toEqual(off);
      expect(plan(it_, {}, { paused: true })).toEqual(paused);
    }
    // It would wait for a queue that sends nothing.
    expect(plan(item({ text: '/effort high' }), { status: 'working' }, { paused: true })).toEqual(paused);
  });

  it('sends nothing to an agent that never reported its start, until the person says it is ready', () => {
    const quiet = session({ status: 'idle', startHeard: false });
    expect(sendPlan(item(), DEFAULT_AUTOMATION, quiet)).toEqual({
      kind: 'refuse', reason: 'Claude hasn’t reported that it started. If its terminal shows a question, answer it there',
    });
    expect(sendPlan(item(), DEFAULT_AUTOMATION, quiet, true)).toEqual({ kind: 'now' });
    // Closed since: the Mac says so.
    expect(plan(item(), { status: 'ended', startHeard: false })).toEqual({ kind: 'now' });
  });
});

describe('what a row says', () => {
  const send = (state: 'sending' | 'not-taken' | 'photo') => item({ send: { id: 'a', state, at: 1 } });

  it('names the button after what it does now', () => {
    expect(sendLabel(item(), true)).toBe('Send');
    expect(sendLabel(send('sending'), true)).toBe('Sending…');
    expect(sendLabel(send('not-taken'), true)).toBe('Send again');
    expect(sendLabel(send('photo'), true)).toBe('Try again');
    // Auto-Enter off: it is only typed, for the person to send.
    expect(sendLabel(item(), false)).toBe('Insert');
  });

  it('says how the last try went', () => {
    expect(queueItemStatus(item(), 'Claude')).toBeNull();
    expect(queueItemStatus(send('sending'), 'Claude')).toEqual({ tone: 'plain', text: 'Sending… waiting for Claude to take it' });
    expect(queueItemStatus(send('not-taken'), 'Claude')).toEqual({ tone: 'warning', text: 'Typed, but Claude hasn’t taken it' });
    expect(queueItemStatus(send('photo'), 'Claude')).toEqual({ tone: 'error', text: 'A photo didn’t upload, so nothing was sent' });
    expect(queueItemStatus(item({ forceStart: true }), null)).toEqual({ tone: 'plain', text: 'Goes as soon as the agent is free' });
  });

  it('explains a Send that does more than send one prompt', () => {
    expect(sendHint(item(), true)).toBeUndefined();
    expect(sendHint(item(), false)).toBe('Typed in the terminal. You press Enter');
    expect(sendHint(chain(), true)).toBe('Sends 3 steps, one after another');
    expect(sendHint(chain({ execState: 'main' }), true)).toBe('Sends step 2 of 3');
    expect(sendHint(item({ type: 'loop', intervalMs: 600_000 }), true)).toBe('Sends it now, then every 10m');
    expect(sendHint(item({ type: 'schedule', runAt: 5 }), true)).toBe('Sends it now, not at its time');
  });
});

describe('sendQueueItem', () => {
  let mac: FakeMac;
  const ask = (it_: QueueItem, target: Partial<SendTarget> = {}, opts: { enter?: boolean; released?: boolean } = {}) =>
    sendQueueItem(session(target), it_, { enter: true, ...opts });

  beforeEach(() => {
    mac = createFakeMac();
    mac.agentTakes = false;
    vi.stubGlobal('fetch', mac.fetch);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks the Mac; the row says so, and leaves once the agent took it', async () => {
    mac.change(S, [item()]);
    await ask(item());
    expect(mac.asked).toMatchObject([{ sessionId: S, itemId: 1, enter: true, released: false }]);
    expect(list()[0].send?.state).toBe('sending');
    mac.end('taken');
    expect(list()).toEqual([]);
    expect(said()).toEqual([]);
  });

  it('passes on Auto-Enter, and that the person said the agent is ready', async () => {
    mac.change(S, [item()]);
    await ask(item(), { startHeard: false }, { enter: false, released: true });
    expect(mac.asked).toMatchObject([{ enter: false, released: true }]);
  });

  it('sends the step a chain is parked on, and leaves its place alone', async () => {
    const parked = chain({ execState: 'after', execStepIdx: 0 });
    mac.change(S, [parked]);
    await ask(parked);
    expect(mac.typed()).toEqual(['then that']);
  });

  it('a second press while the Mac is asked sends nothing twice, and the row says so from the first', async () => {
    mac.change(S, [item({ send: { id: 'old', state: 'not-taken', at: 1 } })]);
    const shown = () => asShown(list()[0], useQueueAskStore.getState().asked).send?.state;
    const presses = Promise.all([ask(item()), ask(item())]);
    expect(shown()).toBe('sending');
    await presses;
    expect(mac.asked).toHaveLength(1);
    expect(useQueueAskStore.getState().asked.size).toBe(0);
    expect(shown()).toBe('sending');
  });

  it('leaves what must wait to the queue: it goes once the agent is free', async () => {
    const step = item({ text: '/model sonnet', disabled: true });
    mac.change(S, [step]);
    await ask(step, { status: 'working' });
    expect(mac.asked).toEqual([]);
    expect(list()[0]).toMatchObject({ forceStart: true });
    expect(list()[0].disabled).toBeUndefined();
  });

  it('says why nothing was sent, and keeps the prompt', async () => {
    mac.change(S, [item()]);
    await ask(item(), { status: 'approval' });
    expect(mac.asked).toEqual([]);
    mac.refusal = { status: 409, body: { code: 'AGENT_NOT_RUNNING' } };
    await ask(item());
    expect(said()).toEqual([ASKING, 'Claude isn’t running in this session’s terminal']);
    expect(list()).toHaveLength(1);
  });

  it('says when nothing was typed after all: the row has nothing to show for it', async () => {
    mac.change(S, [item()]);
    await ask(item());
    mac.end('left');
    expect(said()).toEqual(['Nothing was sent. The prompt is still in the queue']);
    expect(list()).toHaveLength(1);
  });

  it('and names the question that was in the way', async () => {
    mac.change(S, [item()]);
    useSessionStore.setState({ sessions: new Map([[S, { ...session({ status: 'input' }) } as Session]]) });
    await ask(item());
    mac.end('left');
    expect(said()).toEqual([ASKING]);
  });

  it('says nothing about a prompt that was taken, marked, taken out by the person, or sent once more', async () => {
    for (const end of ['taken', 'in-box'] as const) {
      mac.change(S, [item()]);
      await ask(item());
      mac.end(end);
    }
    mac.change(S, [item()]);
    await ask(item());
    useQueueStore.getState().remove(S, 1);
    mac.change(S, [item({ id: 2 })]);
    await ask(item({ id: 2 }));
    mac.change(S, [item({ id: 2, send: { id: 'another-send', state: 'sending', at: 1 } })]);
    expect(said()).toEqual([]);
  });

  it('follows the prompt to the id its session has now', async () => {
    mac.change(S, [item()]);
    await ask(item());
    useQueueStore.getState().migrateSession(S, `${S}-cleared`);
    expect(said()).toEqual([]);
    const { queues } = useQueueStore.getState();
    useQueueStore.getState().setQueue(`${S}-cleared`, queues.get(`${S}-cleared`)!.map((it_) => ({ ...it_, send: undefined })));
    expect(said()).toEqual(['Nothing was sent. The prompt is still in the queue']);
  });

  it('says when the prompt had already left, or its step had been sent meanwhile', async () => {
    const parked = chain({ execState: 'main' });
    mac.change(S, [parked]);
    mac.changeUnheard(S, []);
    await ask(parked);
    expect(said()).toEqual(['This prompt had already left the queue']);
    mac.change(S, [parked]);
    mac.changeUnheard(S, [{ ...parked, execState: 'after', execStepIdx: 0 }]);
    await ask(parked);
    expect(said().at(-1)).toBe('The queue just changed. Check the prompt and press Send again');
    expect(mac.asked).toEqual([]);
  });

  it('a photo that didn’t upload is said on the prompt itself', async () => {
    mac.change(S, [item()]);
    const send = { id: 'x', state: 'photo', at: 9 };
    mac.refusal = { status: 409, body: { code: 'photo', change: { sessionId: S, itemId: 1, send, updatedAt: 9_000_000, prevUpdatedAt: 1 } } };
    await ask(item());
    expect(said()).toEqual([]);
  });
});
