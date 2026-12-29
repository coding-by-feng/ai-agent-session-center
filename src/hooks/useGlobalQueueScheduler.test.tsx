/**
 * The queue scheduler's decisions, driven through the real hook with a 1 s fake-timer tick and the real queue store.
 * Only the Mac is pretend (fakeMac.fixtures.ts): it types what it is asked to, and says how that went.
 *
 * Two things reach `waiting` — the queue's "turn finished" signal — without the turn being finished, and neither may
 * send the next prompt:
 *   - the user stopped the turn with Esc (the server reads it from the CLI's transcript, ends the turn as `waiting`
 *     exactly like a clean finish, and marks `userCancelledAt`);
 *   - subagents still running after the main agent's Stop (`subagentCount`).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';

const baton = vi.hoisted(() => ({ mine: true }));
vi.mock('@/stores/presenceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/presenceStore')>()),
  firesQueue: () => baton.mine,
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import { holdForContinue, releaseContinue } from '@/lib/continuingSessions';
import { useGlobalQueueScheduler } from './useGlobalQueueScheduler';
import { AGENT_TAKES_MS, createFakeMac, type FakeMac } from './fakeMac.fixtures';
import { showToast } from '@/components/ui/ToastContainer';
import { useSessionStore } from '@/stores/sessionStore';
import { saveQueueEdit } from '@/lib/queueEdit';
import { sendQueueItem } from '@/lib/sendQueueItem';
import { useQueueAskStore } from '@/stores/queueAskStore';
import { useQueueBlockStore } from '@/stores/queueBlockStore';
import { useQueueStore, DEFAULT_AUTOMATION, type QueueAutomationConfig, type QueueItem } from '@/stores/queueStore';
import { isReleaseWindow, useStartReleaseStore } from '@/stores/startReleaseStore';
import type { Session } from '@/types';

const T0 = 1_800_000_000_000;
const toast = vi.mocked(showToast);
let mac: FakeMac;
/** Each test has its own session: the store keeps a record per session of what the Mac holds. */
let S = '';
let sessions = 0;

function Harness() {
  useGlobalQueueScheduler();
  return null;
}

/** Set or change the session, as an update from the server does. */
function setSession(over: Partial<Session>, id = S) {
  const prev = useSessionStore.getState().sessions.get(id);
  const session = {
    sessionId: id, title: 'SMS Fixing', status: 'waiting', terminalId: 'term-1', lastActivityAt: T0, events: [],
    interruption: null, subagentCount: 0, userCancelledAt: null, ...prev, ...over,
  } as unknown as Session;
  useSessionStore.setState({ sessions: new Map([[id, session]]) } as never);
}

/** The session changes while the queue runs: every hook also moves its last activity. */
const hook = (over: Partial<Session>, id = S) => act(() => { setSession({ lastActivityAt: Date.now(), ...over }, id); });

const mk = (id: number, text: string, over: Partial<QueueItem> = {}): QueueItem =>
  ({ id, sessionId: S, text, position: id - 1, createdAt: T0 + id, type: 'once', ...over });
const queue = (...items: QueueItem[]) => mac.change(S, items);
const automation = (over: Partial<QueueAutomationConfig>) =>
  useQueueStore.setState({ automation: new Map([[S, { ...DEFAULT_AUTOMATION, ...over }]]) });
const list = (id = S) => useQueueStore.getState().queues.get(id) ?? [];
const block = () => useQueueBlockStore.getState().blocks.get(S)?.why ?? null;
const errors = () => toast.mock.calls.filter((c) => c[1] === 'error').map((c) => String(c[0]));
const notes = () => toast.mock.calls.filter((c) => c[1] === 'info').map((c) => String(c[0]));

/** Advance the fake clock in small steps, so answers settle between ticks. */
async function advance(ms: number) {
  for (let t = 0; t < ms; t += 100) await act(async () => { await vi.advanceTimersByTimeAsync(100); });
}

/** Run a turn: the prompt is taken, the agent works, and stops. */
async function turn() {
  hook({ status: 'working' });
  await advance(1500);
  hook({ status: 'waiting' });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  S = `s${++sessions}`;
  mac = createFakeMac();
  vi.stubGlobal('fetch', mac.fetch);
  toast.mockClear();
  baton.mine = true;
  useSessionStore.setState({ sessions: new Map() } as never);
  useQueueBlockStore.setState({ blocks: new Map() });
  useStartReleaseStore.setState({ released: new Set(), releaseWindow: false });
});

afterEach(() => {
  // While the timers are still pretend: emptying the store starts a save, which must not land in the next test.
  useQueueStore.setState({ queues: new Map(), automation: new Map() });
  useQueueAskStore.setState({ asked: new Set(), askedByQueue: new Set() });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useGlobalQueueScheduler — what counts as "turn finished"', () => {
  it('a normally finished turn sends the next queued prompt, once, and it leaves the queue when the agent took it', async () => {
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(2000);
    expect(mac.asked).toEqual([expect.objectContaining({ sessionId: S, itemId: 1, text: 'next prompt', enter: true, released: false })]);
    expect(list()[0].send?.state).toBe('sending');
    await advance(4000);
    expect(list()).toHaveLength(0);
    expect(mac.asked).toHaveLength(1);
    expect(notes()).toEqual(['[SMS Fixing] Auto-sent queued prompt']);
  });

  it('with Auto-Enter off it asks for the prompt to be typed only', async () => {
    setSession({});
    queue(mk(1, 'next prompt'));
    automation({ autoEnter: false });
    render(<Harness />);
    await advance(2000);
    expect(mac.asked).toEqual([expect.objectContaining({ text: 'next prompt', enter: false })]);
  });

  it('after an Esc-cancel (ended as waiting), nothing sends', async () => {
    setSession({ userCancelledAt: T0 });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(5000);
    expect(mac.typed()).toEqual([]);
  });

  it('Resume (the cancel mark cleared) lets the queue continue', async () => {
    setSession({ userCancelledAt: T0 });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    expect(mac.typed()).toEqual([]);
    act(() => { setSession({ userCancelledAt: null }); });
    await advance(3000);
    expect(mac.typed()).toEqual(['next prompt']);
  });

  it('holds while subagents are still running, and sends once they finish', async () => {
    setSession({ subagentCount: 2 });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(4000);
    expect(mac.typed()).toEqual([]);
    hook({ subagentCount: 0 });
    await advance(3000);
    expect(mac.typed()).toEqual(['next prompt']);
  });

  it('waits for a session that is about to go on after a restart, unless ⚡ is pressed', async () => {
    holdForContinue('term-1');
    try {
      setSession({});
      queue(mk(1, 'next prompt'));
      render(<Harness />);
      await advance(4000);
      expect(mac.typed()).toEqual([]);
      act(() => useQueueStore.getState().updateItem(S, 1, { forceStart: true }));
      await advance(3000);
      expect(mac.typed()).toEqual(['next prompt']);
    } finally {
      releaseContinue('term-1');
    }
  });

  it('while held, ⚡ NOW sends the item you forced — not the stopped chain\'s next step', async () => {
    setSession({ userCancelledAt: T0 });
    queue(mk(1, 'main step', { execState: 'main', afterChain: [{ id: 9, text: 'after step' }] }), mk(2, 'forced prompt', { forceStart: true }));
    render(<Harness />);
    await advance(6000);
    expect(mac.typed()).toEqual(['forced prompt']);
  });

  it('a ⚡-forced /model waits for the turn to end (Claude declines it mid-turn), then goes', async () => {
    setSession({ status: 'working' });
    queue(mk(3, '/model sonnet', { forceStart: true }));
    render(<Harness />);
    await advance(4000);
    expect(mac.typed()).toEqual([]);
    hook({ status: 'waiting' });
    await advance(4000);
    expect(mac.typed()).toEqual(['/model sonnet']);
  });

  it('a ⚡-forced ordinary prompt still goes while Claude works', async () => {
    setSession({ status: 'working' });
    queue(mk(4, 'forced prompt', { forceStart: true }));
    render(<Harness />);
    await advance(4000);
    expect(mac.typed()).toEqual(['forced prompt']);
  });

  it.each(['approval', 'input'] as const)('nothing goes while the agent asks something (%s), not even a ⚡: it would answer the question', async (status) => {
    setSession({ status });
    queue(mk(1, 'next prompt'), mk(2, 'forced prompt', { forceStart: true }), mk(3, 'every hour', { type: 'loop', intervalMs: 3_600_000, nextFireAt: T0 }));
    automation({ idleGuard: false });
    render(<Harness />);
    await advance(5000);
    expect(mac.typed()).toEqual([]);
    hook({ status: 'working' });
    await advance(2000);
    expect(mac.typed()).toEqual(['forced prompt']);
  });

  it('a whole turn landing between two ticks still waits out the settle', async () => {
    // Held by subagents while `waiting` settles. Then, inside one tick gap, the subagents finish and a new turn ends
    // (same status, newer activity), and the cancel mark follows 600 ms later.
    setSession({ subagentCount: 1 });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3900); // ticks at +1 s, +2 s, +3 s; the next is at +4 s
    expect(mac.typed()).toEqual([]);
    hook({ subagentCount: 0 });
    await advance(600);
    act(() => { setSession({ userCancelledAt: Date.now() }); });
    await advance(4000);
    expect(mac.typed()).toEqual([]);
  });

  it('the race: Stop lands first and the cancel mark a moment later — still nothing sends', async () => {
    setSession({ status: 'prompting' });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(1500);
    hook({ status: 'waiting' }); // the Stop from Esc
    await advance(600); // a scheduler tick sees `waiting` in here
    act(() => { setSession({ userCancelledAt: Date.now() }); }); // the cancel line, just after
    await advance(4000);
    expect(mac.typed()).toEqual([]);
  });

  // Rulings P4-35, P4-41: the connecting timeout turned the card idle before its CLI sent a hook; it may be
  // showing its folder-trust prompt, where a typed prompt and its Enter would answer it.
  it('a queued item is not sent to a card that went idle by the connecting timeout, nor a ⚡ (a central can press it)', async () => {
    setSession({ status: 'idle', startHeard: false });
    queue(mk(1, 'next prompt'), mk(2, 'forced prompt', { forceStart: true }));
    render(<Harness />);
    await advance(5000);
    expect(mac.typed()).toEqual([]);
    // Its first hook clears the marker: the queue goes on.
    hook({ startHeard: undefined });
    await advance(3000);
    expect(mac.typed()).toEqual(['forced prompt']);
  });

  // Ruling P4-54: the person's "It is ready — send anyway" releases the hold for that card in this window.
  it('the person releasing a card that never reported lets its queue send; a replaced card is held again', async () => {
    setSession({ status: 'idle', startHeard: false });
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    expect(mac.typed()).toEqual([]);

    act(() => { useStartReleaseStore.getState().release({ sessionId: S, terminalId: 'term-1' }); });
    await advance(3000);
    expect(mac.asked).toEqual([expect.objectContaining({ text: 'next prompt', released: true })]);

    // The card is replaced (a restart gives it a new terminal): the hold is back for the next item.
    act(() => {
      setSession({ terminalId: 'term-2', status: 'idle', startHeard: false });
      queue(mk(2, 'again'));
    });
    await advance(8000);
    expect(mac.asked).toHaveLength(1);
  });
});

/**
 * The Mac types, presses Enter and looks whether the agent took it (server/promptSubmit.ts). Until it says so the item
 * stays in the queue and nothing else goes: that is what kept two prompts from mixing on Dec 24 2026.
 */
describe('useGlobalQueueScheduler — one prompt at a time', () => {
  it('waits for the agent to take the prompt, then for its turn, before the next one goes', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(30_000);
    expect(mac.typed()).toEqual(['first']);
    expect(list().map((it) => it.id)).toEqual([1, 2]);

    act(() => mac.end('taken'));
    await advance(1500);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('a prompt that was taken holds the next one until its turn is over, although the session still reads waiting', async () => {
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(20_000); // taken, but its hooks are late
    expect(mac.typed()).toEqual(['first']);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('a hook that lands while the prompt is still being sent counts: the turn may end before the Mac says it was taken', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    await turn();
    await advance(500);
    act(() => mac.end('taken'));
    await advance(4000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it.each([
    ['in-box', 'Typed, but the agent hasn’t taken it'],
    ['question', 'Not sent: the agent is asking something. Answer it first'],
  ] as const)('one the agent didn’t take (%s) stays first in the queue: it is said once, and nothing behind it goes', async (why, words) => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    act(() => mac.end(why));
    await advance(10 * 60_000);
    expect(mac.typed()).toEqual(['first']);
    expect(list().map((it) => it.send?.state)).toEqual(['not-taken', undefined]);
    expect(errors()).toEqual([`[SMS Fixing] ${words}`]);
    expect(notes()).toEqual([]);
  });

  it('a person starts it again with ⚡, and the queue goes on from there', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    act(() => mac.end('in-box'));
    await advance(5000);
    mac.agentTakes = true;
    act(() => { useQueueStore.getState().updateItem(S, 1, { forceStart: true }); });
    await advance(5000);
    expect(mac.typed()).toEqual(['first', 'first']);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'first', 'second']);
  });

  it('when nothing was typed after all, it tries again after a moment, without a word', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'));
    render(<Harness />);
    await advance(2000);
    act(() => mac.end('left'));
    await advance(4000);
    expect(mac.typed()).toEqual(['first']);
    await advance(4000);
    expect(mac.typed()).toEqual(['first', 'first']);
    expect(toast).not.toHaveBeenCalled();
  });

  it('a person’s Send from another device is waited for as well, even when it starts and ends between two ticks', async () => {
    setSession({ subagentCount: 1 }); // the queue itself is held
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(3100);
    act(() => { mac.personSends(S, 1); });
    act(() => { mac.end('taken'); });
    act(() => { setSession({ subagentCount: 0 }); });
    await advance(10_000); // its hooks are late: the session still reads as waiting
    expect(mac.typed()).toEqual([]);
    await turn();
    await advance(5000);
    expect(mac.typed()).toEqual(['second']);
    expect(notes()).toEqual(['[SMS Fixing] Auto-sent queued prompt']); // the person was told where they pressed Send
  });

  it('a person taking the prompt out while it is typed stops it: the next one goes', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    act(() => { useQueueStore.getState().remove(S, 1); });
    await advance(5000);
    expect(mac.typed()).toEqual(['first', 'second']);
    expect(notes()).toEqual([]);
  });

  it('the same from another window: its saved list says who took it out', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    act(() => { mac.change(S, [mk(2, 'second')], 'another-window'); });
    await advance(4000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('taken out, but the agent had it already: the next one waits for that turn', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    hook({ status: 'waiting' }); // its hooks came; the status has not caught up
    act(() => { useQueueStore.getState().remove(S, 1); });
    hook({ status: 'working' });
    await advance(5000);
    expect(mac.typed()).toEqual(['first']);
    hook({ status: 'waiting' });
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('news that got lost: after a minute it reads the queue from the Mac', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'));
    render(<Harness />);
    await advance(2000);
    mac.end('taken', true);
    await advance(50_000);
    expect(list()).toHaveLength(1);
    await advance(15_000);
    expect(list()).toHaveLength(0);
    expect(mac.reads).toBe(1);
  });

  it('a send that ends while the queue is paused still holds the next prompt once the queue goes on', async () => {
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(2000);
    act(() => { useQueueStore.getState().setPaused(S, true); });
    await advance(5000);
    act(() => { useQueueStore.getState().setPaused(S, false); });
    await advance(10_000);
    expect(mac.typed()).toEqual(['first']);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it.each<[string, () => void, () => void]>([
    ['the queue empty', () => {}, () => {}],
    ['Auto-send off', () => automation({ autoSend: false }), () => automation({ autoSend: true })],
    ['the queue paused', () => automation({ paused: true }), () => automation({ paused: false })],
  ])('a turn seen to end with %s is over: a prompt goes later, although the session has turned idle since', async (_what, before, after) => {
    setSession({});
    queue(mk(1, 'first'));
    render(<Harness />);
    await advance(4000);
    act(before);
    await turn();
    await advance(5 * 60_000);
    act(() => { setSession({ status: 'idle' }); }); // the server's own decay: no hook
    await advance(3000);
    act(() => { mac.change(S, [mk(2, 'second')]); });
    act(after);
    await advance(4000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('a turn whose subagents still run is not over: what they hand back is waited for', async () => {
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
    await advance(4000);
    hook({ status: 'working', subagentCount: 2 });
    await advance(1500);
    hook({ status: 'waiting' });
    await advance(5000);
    hook({ status: 'working', subagentCount: 0 });
    await advance(3000);
    act(() => { setSession({ status: 'idle' }); }); // a long silent think decays the same way
    await advance(5000);
    expect(mac.typed()).toEqual(['first']);
    hook({ status: 'waiting' });
    await advance(3000);
    expect(mac.typed()).toEqual(['first', 'second']);
  });

  it('with the idle guard off, a chain’s next step still never goes into a turn the person started', async () => {
    setSession({});
    automation({ idleGuard: false });
    queue(mk(1, 'main step', { afterChain: [{ id: 9, text: 'after step' }] }));
    render(<Harness />);
    await advance(4000);
    act(() => { automation({ idleGuard: false, paused: true }); });
    await turn();
    await advance(3000);
    hook({ status: 'working' }); // typed by hand
    act(() => { automation({ idleGuard: false }); });
    await advance(5000);
    expect(mac.typed()).toEqual(['main step']);
    hook({ status: 'waiting' });
    await advance(3000);
    expect(mac.typed()).toEqual(['main step', 'after step']);
  });

  it('a prompt behind a loop waits for the loop’s turn, like behind any other', async () => {
    setSession({});
    queue(mk(1, 'every hour', { type: 'loop', intervalMs: 3_600_000, nextFireAt: T0 }));
    render(<Harness />);
    await advance(2500);
    act(() => { useQueueStore.getState().add(S, mk(2, 'after it')); });
    await advance(8000); // its hooks are late
    expect(mac.typed()).toEqual(['every hour']);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['every hour', 'after it']);
  });

  it('a chain step that was taken out while it waited sends nothing in its place', async () => {
    setSession({});
    queue(mk(1, 'main step', { afterChain: [{ id: 9, text: 'after step' }] }));
    render(<Harness />);
    await advance(4000);
    hook({ status: 'working' });
    act(() => { useQueueStore.getState().updateItem(S, 1, { afterChain: undefined }); });
    await advance(1500);
    hook({ status: 'waiting' });
    await advance(5000);
    expect(mac.typed()).toEqual(['main step']);
    expect(list()).toEqual([]);
  });

  it('a window that doesn’t fire the queue sends nothing and follows nothing', async () => {
    baton.mine = false;
    setSession({});
    queue(mk(1, 'first'));
    render(<Harness />);
    await advance(3000);
    act(() => { mac.personSends(S, 1); });
    act(() => { mac.end('in-box'); });
    await advance(3000);
    expect(mac.typed()).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
  });
});

/** The Mac's answer takes a moment, over a real link: what a person does in that moment counts. */
describe('useGlobalQueueScheduler — while the Mac is asked', () => {
  /** Run until the queue has asked, with the answer still on its way. */
  async function untilAsked() {
    for (let i = 0; i < 40 && mac.asked.length === 0; i++) await advance(100);
    expect(mac.asked).toHaveLength(1);
  }

  beforeEach(() => {
    mac.answerAfter = 300;
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'first'), mk(2, 'second'));
    render(<Harness />);
  });

  it('an edit is not saved over it, and says so; the row says nothing yet, since the Mac may refuse', async () => {
    await untilAsked();
    let saved: boolean | null = null;
    act(() => { saved = saveQueueEdit(S, list()[0], { text: 'new words' }); });
    expect(saved).toBe(false);
    expect(toast).toHaveBeenCalledWith('Not saved: this prompt is being sent', 'warning', 3500);
    expect(useQueueAskStore.getState().asked.size).toBe(0);
    await advance(1000);
    act(() => mac.end('left'));
    act(() => { saved = saveQueueEdit(S, list()[0], { text: 'new words' }); });
    expect(saved).toBe(true);
  });

  it('it is neither merged into another nor moved to another session', async () => {
    await untilAsked();
    const { mergeItems, moveToSession } = useQueueStore.getState();
    expect(mergeItems(S, [1, 2], { text: 'both' }, list())).toBe(false);
    expect(moveToSession([1, 2], S, 'elsewhere')).toEqual([2]);
    expect(list().map((it) => it.id)).toEqual([1]);
  });

  it('taken out of the queue in that moment, it stops: the next one goes, and nothing says it was sent', async () => {
    await untilAsked();
    act(() => { useQueueStore.getState().remove(S, 1); });
    await advance(6000);
    expect(mac.typed()).toEqual(['first', 'second']);
    expect(notes()).toEqual([]);
  });

  it('a person’s Send of the same prompt meanwhile sends nothing twice', async () => {
    const target = useSessionStore.getState().sessions.get(S)!;
    mac.answerAfter = 1500;
    await act(async () => { void sendQueueItem(target, list()[0], { enter: true }); await vi.advanceTimersByTimeAsync(0); });
    expect(mac.asked).toHaveLength(1);
    await advance(4000);
    expect(mac.asked).toHaveLength(1);
  });
});

describe('useGlobalQueueScheduler — the Mac refuses', () => {
  const refuse = (status: number, code: string) => { mac.refusal = { status, body: { code } }; };
  const asks = () => mac.fetch.mock.calls.filter(([url]) => /\/send$/.test(url)).length;

  it.each([
    [409, 'awaiting_answer', 'question', 5_000],
    [409, 'AGENT_NOT_RUNNING', 'no-agent', 10_000],
    [429, 'rate_limited', 'rate-limited', 30_000],
  ] as const)('%i %s: the queue says why, and it asks again later, not every second', async (status, code, why, again) => {
    refuse(status, code);
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    expect(asks()).toBe(1);
    expect(block()).toBe(why);
    expect(toast).not.toHaveBeenCalled();
    await advance(again);
    expect(asks()).toBe(2);
    expect(list()[0]).not.toHaveProperty('send');
  });

  it('it asks at once when something happens in the session, and clears the reason once the Mac takes it', async () => {
    refuse(409, 'AGENT_NOT_RUNNING');
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    mac.refusal = null;
    hook({});
    await advance(3000);
    expect(mac.typed()).toEqual(['next prompt']);
    expect(block()).toBeNull();
  });

  it('a person who pressed ⚡ hears the reason, once', async () => {
    refuse(409, 'AGENT_NOT_RUNNING');
    setSession({});
    queue(mk(1, 'next prompt', { forceStart: true }));
    render(<Harness />);
    await advance(40_000);
    expect(asks()).toBeGreaterThan(2);
    expect(errors()).toEqual(['[SMS Fixing] The agent isn’t running in this session’s terminal']);
  });

  it('the reason goes with the prompts', async () => {
    refuse(409, 'AGENT_NOT_RUNNING');
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    act(() => { useQueueStore.getState().remove(S, 1); });
    await advance(2000);
    expect(block()).toBeNull();
  });

  it('the reason goes when Auto-send is switched off: nothing is asked for any more', async () => {
    refuse(409, 'AGENT_NOT_RUNNING');
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    expect(block()).toBe('no-agent');
    act(() => automation({ autoSend: false }));
    await advance(2000);
    expect(block()).toBeNull();
  });

  it('a prompt that is too long is asked for again once it is changed, not when the session is', async () => {
    refuse(413, 'too_long');
    setSession({});
    queue(mk(1, 'next prompt'));
    render(<Harness />);
    await advance(3000);
    expect(block()).toBe('too-long');
    await turn();
    await advance(60_000);
    expect(asks()).toBe(1);
    mac.refusal = null;
    act(() => { useQueueStore.getState().updateItem(S, 1, { text: 'shorter' }); });
    await advance(3000);
    expect(mac.typed()).toEqual(['shorter']);
  });

  it('a photo the Mac couldn’t save marks the prompt: it is said, and not tried again by itself', async () => {
    setSession({});
    queue(mk(1, 'look at this', { images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }] }));
    mac.fetch.mockImplementationOnce(async () => {
      mac.change(S, [{ ...list()[0], send: { id: 'x', state: 'photo', at: Date.now() } }]);
      return new Response(JSON.stringify({ code: 'photo' }), { status: 409 });
    });
    render(<Harness />);
    await advance(60_000);
    expect(asks()).toBe(1);
    expect(errors()).toEqual(['[SMS Fixing] A photo didn’t upload, so nothing was sent']);
    expect(block()).toBeNull();
    expect(list()).toHaveLength(1);
  });
});

describe('useGlobalQueueScheduler — loops', () => {
  it('sent again after a “not taken”, its next step waits for the turn: the old mark’s time says nothing about it', async () => {
    setSession({});
    queue(mk(1, 'main step', {
      type: 'loop', intervalMs: 3_600_000, nextFireAt: T0, afterChain: [{ id: 9, text: 'after step' }],
      send: { id: 'old', state: 'not-taken', at: T0 - 60_000, why: 'in-box' },
    }));
    render(<Harness />);
    await advance(10_000); // its hooks are late
    expect(mac.typed()).toEqual(['main step']);
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['main step', 'after step']);
  });

  it('a loop the agent didn’t take goes again at its next time', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, 'check the build', { type: 'loop', intervalMs: 60_000, nextFireAt: T0 }));
    render(<Harness />);
    await advance(2000);
    act(() => mac.end('in-box'));
    await advance(50_000);
    expect(mac.typed()).toHaveLength(1);
    mac.agentTakes = true;
    await advance(15_000);
    expect(mac.typed()).toHaveLength(2);
    expect(list()[0].send).toBeUndefined();
    expect(notes()).toEqual(['[SMS Fixing] Loop fired']);
  });

  it('with Auto-send off a due loop waits; a chain you started with ⚡ runs to its end', async () => {
    setSession({});
    queue(
      mk(1, 'every minute', { type: 'loop', intervalMs: 60_000, nextFireAt: T0 }),
      mk(2, 'do the work', { forceStart: true, afterChain: [{ id: 21, text: 'then this' }] }),
    );
    automation({ autoSend: false });
    render(<Harness />);
    await advance(4000);
    await turn();
    await advance(4000);
    await turn();
    await advance(5000);
    expect(mac.typed()).toEqual(['do the work', 'then this']);
    expect(notes()).toEqual(['[SMS Fixing] Chain main sent (1 / 2)', '[SMS Fixing] Auto-sent queued prompt']);
    expect(list()[0].nextFireAt).toBe(T0); // a stopped loop keeps its time
  });
});

describe('useGlobalQueueScheduler — the prompt queued after /clear and /compact', () => {
  const ev = (type: string, timestamp: number) => ({ type, timestamp, detail: '' });

  it('/clear gives the session a new id: the queue follows, and the next prompt goes once it has started again', async () => {
    setSession({ events: [ev('Stop', T0)] });
    queue(mk(1, '/clear'), mk(2, 'if we wanna provide uninstallation for skills /rar'));
    render(<Harness />);
    await advance(2000);
    expect(mac.typed()).toEqual(['/clear']);

    // SessionEnd(clear): the old id is ended for a few seconds…
    hook({ status: 'ended' });
    await advance(4700);
    // …then SessionStart(clear) moves the card to the CLI's new id.
    const old = S;
    S = `${old}-new`;
    act(() => {
      mac.rekey(old, S);
      setSession({ status: 'idle', lastActivityAt: Date.now(), events: [ev('SessionStart', Date.now())] });
    });
    await advance(4000);
    expect(mac.typed()).toEqual(['/clear', 'if we wanna provide uninstallation for skills /rar']);
    expect(mac.asked[1].sessionId).toBe(S);
  });

  it('a /clear still being sent when its session gets the new id is followed there: the next prompt goes in seconds, not minutes', async () => {
    mac.agentTakes = false;
    setSession({ events: [ev('Stop', T0)] });
    queue(mk(1, '/clear'), mk(2, 'next'));
    render(<Harness />);
    await advance(2000);
    const old = S;
    S = `${old}-new`;
    act(() => {
      mac.rekey(old, S);
      setSession({ status: 'idle', lastActivityAt: Date.now(), events: [ev('SessionStart', Date.now())] });
    });
    await advance(3000);
    expect(mac.typed()).toEqual(['/clear']); // one at a time
    act(() => mac.end('taken'));
    mac.agentTakes = true;
    await advance(4000);
    expect(mac.typed()).toEqual(['/clear', 'next']);
  });

  // /compact keeps the session id and ends with SessionStart(source: compact), which the server maps to `idle`. There
  // is no Stop, so the status never reaches `waiting`.
  it('sends the next prompt once compaction finishes (SessionStart, status idle)', async () => {
    setSession({ events: [ev('Stop', T0)] });
    queue(mk(1, '/compact'), mk(2, 'carry on with the plan'));
    render(<Harness />);
    await advance(70_000); // it runs, with no hooks
    expect(mac.typed()).toEqual(['/compact']);
    hook({ status: 'idle', events: [ev('Stop', T0), ev('SessionStart', Date.now())] });
    await advance(3000);
    expect(mac.typed()).toEqual(['/compact', 'carry on with the plan']);
  });

  it('an automatic mid-turn compaction does not release the gate of an ordinary prompt', async () => {
    setSession({ events: [ev('Stop', T0)] });
    queue(mk(1, 'long task'), mk(2, 'next'));
    render(<Harness />);
    await advance(4000);
    expect(mac.typed()).toEqual(['long task']);
    // The long turn fills the context: Claude compacts by itself and carries on.
    hook({ status: 'working', events: [ev('Stop', T0), ev('UserPromptSubmit', Date.now())] });
    await advance(2000);
    hook({ status: 'idle', events: [ev('UserPromptSubmit', T0), ev('PreToolUse', T0), ev('SessionStart', Date.now())] });
    await advance(10_000); // the model thinks before its next tool call
    expect(mac.typed()).toEqual(['long task']);
  });

  it('a SessionStart from before the send does not release the gate', async () => {
    // Fresh session: idle, last event SessionStart. Auto-Enter off, so /compact sits unsent.
    setSession({ status: 'idle', events: [ev('SessionStart', T0)] });
    queue(mk(1, '/compact'), mk(2, 'next'));
    automation({ autoEnter: false });
    render(<Harness />);
    await advance(4000);
    // The idle-prompt Notification moves activity; the old SessionStart is still the latest start.
    hook({ events: [ev('SessionStart', T0), ev('Notification', Date.now())] });
    await advance(30_000);
    expect(mac.typed()).toEqual(['/compact']);
  });

  it('still holds when the session merely decayed to idle after real work', async () => {
    setSession({ events: [ev('Stop', T0)] });
    queue(mk(1, '/compact'), mk(2, 'next'));
    render(<Harness />);
    await advance(4000);
    // The CLI took the prompt (activity moved) and the status later decayed to idle, with no SessionStart: that is a
    // stuck turn, not a finished one.
    hook({ status: 'idle', events: [ev('Stop', T0), ev('PreToolUse', Date.now())] });
    await advance(30_000);
    expect(mac.typed()).toEqual(['/compact']);
  });
});

describe('useGlobalQueueScheduler — a queued /effort or /model step', () => {
  // `/effort <level>` is answered by the TUI itself and fires no hook (probed on Claude Code 2.1.296: three commands,
  // zero events). The session stays `waiting` with an unmoved lastActivityAt, as after a prompt nobody took. The Mac
  // sees it leave the input box, so the queue knows it was taken and only gives the TUI a moment to answer.
  const chain = (before: string) =>
    mk(1, 'do the work', { beforeChain: [{ id: 10, text: before }], afterChain: [{ id: 11, text: '/effort high' }] });

  it.each(['/effort max', '/model opus'])('REGRESSION: the main prompt follows a before-step `%s` in seconds, not after the 5-minute fallback', async (command) => {
    setSession({});
    queue(chain(command));
    render(<Harness />);
    await advance(2000);
    expect(mac.typed()).toEqual([command]);
    await advance(8000);
    expect(mac.typed()).toEqual([command, 'do the work']);
    // The TUI had a moment to answer before the prompt was typed.
    expect(mac.asked[1].at - mac.asked[0].at).toBeGreaterThanOrEqual(AGENT_TAKES_MS + 3000);
  });

  it('two queued prompts, the first of them `/effort`: never on one line', async () => {
    mac.agentTakes = false;
    setSession({});
    queue(mk(1, '/effort xhigh'), mk(2, 'we can also group the sessions by rooms'));
    render(<Harness />);
    await advance(20_000); // its Enter was swallowed: the Mac still sees it in the input box
    expect(mac.typed()).toEqual(['/effort xhigh']);
    act(() => mac.end('taken'));
    await advance(5000);
    expect(mac.typed()).toEqual(['/effort xhigh', 'we can also group the sessions by rooms']);
  });

  it('runs the AFTER-chain `/effort` once the main turn has finished, then the chain is done', async () => {
    setSession({});
    queue(chain('/effort max'));
    render(<Harness />);
    await advance(10_000);
    expect(mac.typed()).toEqual(['/effort max', 'do the work']);
    await turn();
    await advance(5000);
    expect(mac.typed()).toEqual(['/effort max', 'do the work', '/effort high']);
    expect(list()).toHaveLength(0);
    expect(notes()).toEqual([
      '[SMS Fixing] Chain before-step 1 sent (1 / 3)', '[SMS Fixing] Chain main sent (2 / 3)', '[SMS Fixing] Auto-sent queued prompt',
    ]);
  });

  it.each(['/effort max', '/model haiku'])('with Auto-Enter off the long fallback stays after `%s`: it was only typed, never submitted', async (command) => {
    setSession({});
    queue(chain(command));
    automation({ autoEnter: false });
    render(<Harness />);
    await advance(10 * 60_000);
    expect(mac.typed()).toEqual([command]);
  });

  it('REGRESSION: turning Auto-Enter ON after an `/effort` was only typed does not release the next step onto the unsent line', async () => {
    // `/effort max` sits typed in the input, never submitted. The gate must remember THAT, not just that the text
    // looked like /effort: flipping Auto-Enter on later finds the 3 s long past, and typing "do the work" + Enter
    // right after it would submit `/effort maxdo the work`.
    setSession({});
    queue(chain('/effort max'));
    automation({ autoEnter: false });
    render(<Harness />);
    await advance(60_000);
    act(() => automation({ autoEnter: true }));
    await advance(10_000);
    expect(mac.typed()).toEqual(['/effort max']);
  });

  it.each([
    ['/context', 'another command waits for its own signal'],
    ['/effort turbo', 'a typo is an ordinary step'],
    ['/model', 'a bare /model opens the CLI’s picker, and nothing may be typed into that'],
  ])('`%s` gets no short release: %s', async (command) => {
    setSession({});
    queue(chain(command));
    render(<Harness />);
    await advance(60_000);
    expect(mac.typed()).toEqual([command]);
  });
});

describe('useGlobalQueueScheduler — auto-resume', () => {
  const interrupted = { kind: 'overloaded', line: 'API Error: 529 Overloaded', at: T0, detectedAt: T0 } as never;

  it('sends the resume prompt through the Mac, and the queue waits for that turn', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    setSession({ interruption: interrupted, subagentCount: 0 });
    queue(mk(1, 'next prompt'));
    automation({ autoSend: false });
    render(<Harness />);
    await advance(60_000);
    expect(mac.prompts).toHaveLength(1);
    expect(notes()).toEqual([expect.stringMatching(/^\[SMS Fixing\] Auto-resumed after .+ \(1\/\d+\)$/)]);
    act(() => automation({ autoSend: true }));
    await advance(10_000); // its hooks are late
    expect(mac.typed()).toEqual([]);
    hook({ interruption: null });
    await turn();
    await advance(3000);
    expect(mac.typed()).toEqual(['next prompt']);
  });

  it('a refusal uses up no attempt: it tries again soon', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mac.promptRefusal = { status: 409, body: { success: false, code: 'agent_not_ready', error: 'Not ready' } };
    setSession({ interruption: interrupted });
    queue();
    render(<Harness />);
    await advance(120_000);
    expect(toast).not.toHaveBeenCalled();
    mac.promptRefusal = null;
    await advance(10_000);
    expect(notes()).toEqual([expect.stringContaining('(1/')]);
  });
});

// Ruling P4-57: "send anyway" is offered only where the release can work — the window that fires the queue.
describe('useGlobalQueueScheduler — the release window', () => {
  it('is open while mounted and this device fires the queue, and closed again on unmount', async () => {
    const { unmount } = render(<Harness />);
    await advance(1100);
    expect(isReleaseWindow()).toBe(true);
    unmount();
    expect(isReleaseWindow()).toBe(false);
  });

  it('stays closed on a device that does not fire the queue, and follows the baton when it moves', async () => {
    baton.mine = false;
    render(<Harness />);
    await advance(2100);
    expect(isReleaseWindow()).toBe(false);
    baton.mine = true;
    await advance(1100);
    expect(isReleaseWindow()).toBe(true);
    baton.mine = false;
    await advance(1100);
    expect(isReleaseWindow()).toBe(false);
  });
});
