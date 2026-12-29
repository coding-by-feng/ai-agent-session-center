/**
 * queueRunner.ts — fires the queues: once a second, for every session, from the one window that may.
 *
 * It decides when a queued prompt goes and which one. The Mac sends it and says how that went (queueSend.ts,
 * server/queueItemSend.ts); this window follows the send (queueWatch.ts) and holds the next prompt until that one's
 * turn is over. It looks at every session, not just the one on screen, so a loop in the background goes on time too.
 *
 * The switches are read per session on every tick (`QueueAutomationConfig`), so a click counts at once, and one
 * session's Auto-send never touches another's. With Auto-send off nothing goes by itself. Two things still do: what a
 * person starts (Send), and a chain already under way, which finishes what it began.
 *
 * Used by `useGlobalQueueScheduler`, one per window.
 */
import { isContinuing } from '@/lib/continuingSessions';
import { showToast } from '@/components/ui/ToastContainer';
import { sendPrompt } from '@/lib/promptApi';
import { askMacToSend, refusalWords, sendWords, type SendRefusal } from '@/lib/queueSend';
import {
  advanceAfterFire, advanceBlockedLoops, chainGateDecision, holdsForRest, isAskingStatus, isExecuting, isGateAtRest, isSendableStatus,
  itemType, noteRest, onceGateDecision, pickNext, pickWhileHeld, queueHoldReason, resolveNoWorkFallbackMs, statusSettled, trackStatus,
  type ChainGate, type OnceGate, type QueueHold, type StatusSeen,
} from '@/lib/queueScheduler';
import { sameValue } from '@/lib/queueMerge';
import { getActiveStep, isSending, stepOf } from '@/lib/queueStep';
import { gateAfter, sendEnd, sentWords, watchSend, type SendEnd, type SendWatch } from '@/lib/queueWatch';
import { decideResume, DEFAULT_RESUME_PROMPT, faultLabel, type WatchdogState } from '@/lib/resumeWatchdog';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { firesQueue } from '@/stores/presenceStore';
import { beginAsk, endAsk } from '@/stores/queueAskStore';
import { setQueueBlock } from '@/stores/queueBlockStore';
import { DEFAULT_AUTOMATION, useQueueStore, wasTakenOut, type QueueAutomationConfig, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { isStartReleased, setReleaseWindow } from '@/stores/startReleaseStore';
import type { Session } from '@/types';

/** After a prompt went, the next one waits at least this long: the session's status may still be from before it. */
const COOL_DOWN_MS = 800;
/** A send with no news for this long: read the queue from the Mac, in case its word got lost on the way. */
const NEWS_AFTER_MS = 60_000;
/** Nothing was typed after all (a question opened, the agent left): how soon to try again. */
const LEFT_AGAIN_MS = 5_000;
/** The Mac refused an auto-resume: how soon to try again. */
const RESUME_AGAIN_MS = 5_000;

/** How long the Mac's refusal of an item stands before this window asks again. */
const ASK_AGAIN_MS: Readonly<Record<SendRefusal, number>> = {
  busy: 3_000,
  question: 5_000,
  'not-ready': 5_000,
  'no-agent': 10_000,
  unreachable: 10_000,
  failed: 10_000,
  'rate-limited': 30_000,
  'not-recognised': 60_000,
  'old-server': 5 * 60_000,
  'too-large': 10 * 60_000,
  'too-long': 10 * 60_000,
  // The item says so and waits for a person: it isn't picked again.
  photo: 0,
};

/**
 * The Mac refuses these for what is in the prompt: only another prompt is worth asking for, whatever the session does.
 */
const ABOUT_THE_PROMPT: ReadonlySet<SendRefusal> = new Set(['too-large', 'too-long']);

/** Don't ask for this item again before `until`, unless it or the session changed, or a person asks for it (⚡). */
interface BackOff {
  until: number;
  item: QueueItem;
  /** The session as it was; null where the prompt itself is refused. */
  session: { status: string; activityAt: number } | null;
}

/** What this window remembers of one session between ticks. */
interface Lane {
  /** A question to the Mac is on its way: the session is left alone until it answers. */
  busy: boolean;
  coolDownUntil: number;
  /** When the session's status was first seen (STATUS_SETTLE_MS). */
  seen?: StatusSeen;
  /** Auto-resume's ledger, which caps how often a fault may be continued (resumeWatchdog.ts). */
  resume: WatchdogState | null;
  /** Holds the next step of a chain until the turn of the one before it is over. */
  chainGate?: ChainGate;
  /** The same for the next once item, so several go one at a time. */
  onceGate?: OnceGate;
  /** Sends under way: this window's, and a person's. */
  watches: SendWatch[];
  /** When this window last read the queue because a send went on for so long. */
  newsAt?: number;
  backOff?: BackOff;
}

export interface QueueRunner {
  /** Look at every session once. */
  tick(): void;
  stop(): void;
}

const queueOf = (sessionId: string): QueueItem[] => useQueueStore.getState().queues.get(sessionId) ?? [];
const configOf = (sessionId: string): QueueAutomationConfig => useQueueStore.getState().automation.get(sessionId) ?? DEFAULT_AUTOMATION;

/** What goes with Auto-send off, too: what a person started, and a chain under way. */
const goesAnyway = (item: QueueItem): boolean => !!item.forceStart || isExecuting(item);

/** Is this the item as it was refused: the same words at the same step, and no ⚡ pressed since? */
function isSamePrompt(was: QueueItem, item: QueueItem): boolean {
  return was.id === item.id && !!was.forceStart === !!item.forceStart && stepOf(was) === stepOf(item)
    && sameValue(getActiveStep(was), getActiveStep(item));
}

/** Every message names its session: it may not be the one on screen. */
function say(session: Session, words: string, tone: 'info' | 'error', ms: number): void {
  showToast(`[${sessionDisplayTitle(session)}] ${words}`, tone, ms);
}

export function createQueueRunner(): QueueRunner {
  const lanes = new Map<string, Lane>();
  let stopped = false;

  function laneOf(sessionId: string): Lane {
    let lane = lanes.get(sessionId);
    if (!lane) lanes.set(sessionId, (lane = { busy: false, coolDownUntil: 0, resume: null, watches: [] }));
    return lane;
  }

  /** The gates look for the turn they wait for to have begun: a busy moment must never be missed. */
  function noteWork(lane: Lane, status: string): void {
    if (isSendableStatus(status)) return;
    if (lane.chainGate && !lane.chainGate.sawWork) lane.chainGate = { ...lane.chainGate, sawWork: true };
    if (lane.onceGate && !lane.onceGate.sawWork) lane.onceGate = { ...lane.onceGate, sawWork: true };
    if (lane.watches.some((w) => !w.sawWork)) lane.watches = lane.watches.map((w) => ({ ...w, sawWork: true }));
  }

  /** And for its end, which can come long before the next prompt is queued (`noteRest`). */
  function noteEnd(lane: Lane, session: Session, now: number): void {
    const settled = !!lane.seen && statusSettled(lane.seen, now);
    if (lane.chainGate) lane.chainGate = noteRest(lane.chainGate, session, settled);
    if (lane.onceGate) lane.onceGate = noteRest(lane.onceGate, session, settled);
  }

  /** The watch on this send. A session can change its id meanwhile (/clear, a first prompt), so look at every lane. */
  function adoptWatch(sendId: string): SendWatch | null {
    for (const lane of lanes.values()) {
      const watch = lane.watches.find((w) => w.sendId === sendId);
      if (!watch) continue;
      lane.watches = lane.watches.filter((w) => w !== watch);
      return watch;
    }
    return null;
  }

  /** Nothing of this queue goes before the turn `gate` stands for is over: neither a once item nor a chain's next step. */
  function holdUntilTurnEnds(lane: Lane, gate: OnceGate, items: readonly QueueItem[]): void {
    lane.onceGate = gate;
    const chain = items.find(isExecuting);
    lane.chainGate = chain ? { ...gate, itemId: chain.id } : undefined;
  }

  /** A send has ended: tell the person, and hold the next prompt as this one needs. */
  function settle(session: Session, lane: Lane, watch: SendWatch, end: SendEnd, items: readonly QueueItem[], now: number): void {
    if (end === 'marked') {
      const send = items.find((it) => it.id === watch.item.id)?.send;
      if (send) say(session, sendWords(send), 'error', 8000);
      return;
    }
    if (end === 'left') {
      lane.backOff = { until: now + LEFT_AGAIN_MS, item: watch.item, session: seenIn(session) };
      return;
    }
    const gate = gateAfter(watch, end, session, now);
    if (!gate) return;
    const next = advanceAfterFire(watch.item, now);
    if (next.action === 'continue') lane.chainGate = { ...gate, itemId: watch.item.id };
    else holdUntilTurnEnds(lane, gate, items);
    lane.coolDownUntil = now + COOL_DOWN_MS;
    if (watch.mine && end === 'taken') say(session, sentWords(watch.item, next.action === 'continue'), 'info', 2000);
  }

  /** Watch each item the Mac is sending: this window's own, and a person's Send from any window or phone. */
  function noteSends(sessionId: string, items: readonly QueueItem[]): void {
    const session = useSessionStore.getState().sessions.get(sessionId);
    if (!session) return;
    const lane = laneOf(sessionId);
    const enter = configOf(sessionId).autoEnter;
    for (const item of items) {
      if (!item.send || !isSending(item) || lane.watches.some((w) => w.sendId === item.send?.id)) continue;
      const watch = adoptWatch(item.send.id) ?? watchSend(item, item.send.id, session, { enter, mine: false, now: Date.now() });
      lane.watches = [...lane.watches, watch];
    }
  }

  /** Follow what the Mac is sending here. True while something is: nothing else goes meanwhile. */
  function followSends(sessionId: string, session: Session, lane: Lane, now: number): boolean {
    const items = queueOf(sessionId);
    noteSends(sessionId, items);
    const under: SendWatch[] = [];
    for (const watch of lane.watches) {
      const end = sendEnd(watch, items, wasTakenOut(watch.sendId));
      if (end === 'going') under.push(watch);
      else settle(session, lane, watch, end, items, now);
    }
    lane.watches = under;
    if (under.length === 0) {
      lane.newsAt = undefined;
      return false;
    }
    if (now - (lane.newsAt ?? under[0].since) >= NEWS_AFTER_MS) {
      lane.newsAt = now;
      void useQueueStore.getState().pullQueue(sessionId);
    }
    return true;
  }

  /** Continue a turn that a passing fault ended (resumeWatchdog.ts). True when it used up this tick. */
  async function autoResume(sessionId: string, session: Session, lane: Lane, config: QueueAutomationConfig, now: number): Promise<boolean> {
    const { state, send, justExhausted } = decideResume(lane.resume, {
      interruption: session.interruption ?? null,
      status: session.status,
      now,
      enabled: config.autoResume,
      maxRetries: config.resumeMaxRetries,
      // A fresh spread each time, so sessions that faulted together in an outage don't all retry at once.
      jitter: Math.random(),
    });
    lane.resume = state;
    if (justExhausted) say(session, `Auto-resume gave up after ${config.resumeMaxRetries} attempts — needs you`, 'error', 8000);
    if (!send || !state) return false;

    lane.busy = true;
    try {
      const sent = await sendPrompt(sessionId, { text: config.resumePrompt.trim() || DEFAULT_RESUME_PROMPT, mode: 'now' });
      if (stopped) return true;
      if (!sent.ok) {
        // Nothing was typed, so it must not use up the budget.
        lane.resume = { ...state, phase: 'armed', attempts: state.attempts.slice(0, -1), nextAttemptAt: now + RESUME_AGAIN_MS };
        return true;
      }
      const at = Date.now();
      holdUntilTurnEnds(lane, { sawWork: false, openedAt: at, activityAtOpen: session.lastActivityAt }, queueOf(sessionId));
      lane.coolDownUntil = at + COOL_DOWN_MS;
      const reason = faultLabel(session.interruption?.kind ?? 'api_error');
      say(session, `Auto-resumed after ${reason} (${state.attempts.length}/${config.resumeMaxRetries})`, 'info', 4000);
      return true;
    } finally {
      lane.busy = false;
    }
  }

  /** May this item go, or does it wait for the turn of the prompt before it to be over? */
  function passesGate(session: Session, lane: Lane, pick: QueueItem, opts: { waiting: boolean; settled: boolean; enter: boolean; now: number }): boolean {
    const { waiting, settled, enter, now } = opts;
    const atRest = (gate: ChainGate | OnceGate | undefined) => isGateAtRest(session.status, settled, session.events, gate);
    const fallback = (gate: ChainGate | OnceGate | undefined) => resolveNoWorkFallbackMs(enter, gate?.localCommand);
    if (isExecuting(pick)) {
      const gate = lane.chainGate;
      // ⚡ on a chain already under way releases the gate for the step it is parked on. The idle guard still applies
      // (pickNext PRIORITY 0), so a busy session is not typed over.
      return chainGateDecision(gate, pick.id, atRest(gate), waiting, now, fallback(gate), session.lastActivityAt, !!pick.forceStart) === 'fire';
    }
    if (itemType(pick) === 'once') {
      const gate = lane.onceGate;
      if (onceGateDecision(gate, atRest(gate), waiting, now, fallback(gate), session.lastActivityAt) === 'hold') return false;
      lane.onceGate = undefined;
    }
    lane.chainGate = undefined;
    return true;
  }

  /** The item to send now, or null. */
  function choose(sessionId: string, session: Session, lane: Lane, config: QueueAutomationConfig, hold: QueueHold | null, now: number): QueueItem | null {
    const items = queueOf(sessionId);
    if (items.length === 0) {
      setQueueBlock(sessionId, null);
      return null;
    }
    const { autoSend } = config;
    if (!autoSend && !items.some((it) => !it.disabled && goesAnyway(it))) {
      setQueueBlock(sessionId, null);
      return null;
    }
    const { status } = session;
    // A question is open: whatever is typed now would answer it, forced or not.
    if (isAskingStatus(status)) return null;
    // Ready also means the status has held for a moment, so a cancel mark that lands just after its Stop is seen first.
    const settled = !!lane.seen && statusSettled(lane.seen, now);
    const waiting = isSendableStatus(status) && settled;

    // Held (queueHoldReason): only a row a person forces may go. Loops keep their times, as in a paused queue.
    const held = hold ? pickWhileHeld(items, hold) : null;
    if (hold && !held) return null;

    // A loop that comes due while it can't start loses that cycle. Never with Auto-send off: loops stand still then.
    const skipDueLoops = (): void => {
      if (!autoSend) return;
      for (const { id, patch } of advanceBlockedLoops(items, now)) useQueueStore.getState().updateItem(sessionId, id, patch);
    };
    const freshForce = items.some((it) => !it.disabled && it.forceStart && !isExecuting(it));
    if (config.skipWhenPrompting && status === 'prompting' && !freshForce) {
      skipDueLoops();
      return null;
    }
    // One chain at a time: the cycle under way ends before another begins.
    if (items.some(isExecuting)) skipDueLoops();

    const pick = held ?? pickNext(items, now, waiting, config.idleGuard, config.loopExcludeWindows);
    // The CLI declines a `/model` or `/effort` typed mid-turn, forced or not.
    if (!pick || holdsForRest(pick, waiting)) return null;
    if (!autoSend && !goesAnyway(pick)) return null;
    return passesGate(session, lane, pick, { waiting, settled, enter: config.autoEnter, now }) ? pick : null;
  }

  const seenIn = (session: Session) => ({ status: session.status, activityAt: session.lastActivityAt });

  function isBackedOff({ backOff }: Lane, item: QueueItem, session: Session, now: number): boolean {
    if (!backOff || now >= backOff.until || !isSamePrompt(backOff.item, item)) return false;
    return !backOff.session || (backOff.session.status === session.status && backOff.session.activityAt === session.lastActivityAt);
  }

  /** Ask the Mac to send this item, and follow it. */
  async function ask(sessionId: string, session: Session, lane: Lane, pick: QueueItem, enter: boolean, released: boolean): Promise<void> {
    // A person pressed its Send a moment ago.
    if (!beginAsk(pick.id, 'queue')) return;
    lane.busy = true;
    try {
      const answer = await askMacToSend(sessionId, pick.id, { enter, released, pickedFrom: useQueueStore.getState().queues.get(sessionId) });
      if (stopped) return;
      const now = Date.now();
      if (answer.state === 'refused') {
        lane.backOff = { until: now + ASK_AGAIN_MS[answer.why], item: pick, session: ABOUT_THE_PROMPT.has(answer.why) ? null : seenIn(session) };
        // A photo's failure is on the item itself.
        const news = setQueueBlock(sessionId, answer.why === 'photo' ? null : { itemId: pick.id, why: answer.why });
        // A person who pressed ⚡ hears it; the queue itself says it for the rest (QueueWaitNote).
        if (answer.why === 'photo' || (pick.forceStart && news)) say(session, refusalWords(answer.why), 'error', 8000);
        return;
      }
      lane.backOff = undefined;
      setQueueBlock(sessionId, null);
      if (answer.state === 'sending') {
        const mine = watchSend(pick, answer.sendId, session, { enter, mine: true, now });
        lane.watches = [...lane.watches.filter((w) => w.sendId !== answer.sendId), mine];
      }
    } finally {
      lane.busy = false;
      endAsk(pick.id, 'queue');
    }
  }

  async function evaluate(sessionId: string): Promise<void> {
    const session = useSessionStore.getState().sessions.get(sessionId);
    if (!session) return;
    const lane = laneOf(sessionId);
    const now = Date.now();
    const { terminalId } = session;
    // The person stopped the turn, or its subagents still run: both read as finished, and nothing automatic may go on
    // from there, an auto-resume included.
    const released = isStartReleased({ sessionId, terminalId });
    const hold = queueHoldReason({ ...session, startReleased: released }, now);
    // All before any early return, so nothing that happens on a skipped tick is missed. While subagents or a background
    // task still run, the turn may yet go on by itself.
    lane.seen = trackStatus(lane.seen, session.status, now, session.lastActivityAt);
    noteWork(lane, session.status);
    if (hold !== 'subagents' && hold !== 'background') noteEnd(lane, session, now);
    if (lane.busy) return;

    // This runs in every window that is open. Two that both fired would send the same item twice and spend the
    // auto-resume budget twice, so the server names one (the workspace writer, normally the Mac's own window).
    if (!firesQueue()) {
      lane.watches = [];
      return;
    }
    const config = configOf(sessionId);
    // Before the pause: a send already under way still ends, and its gate must stand once the queue goes on.
    if (followSends(sessionId, session, lane, now)) return;
    if (config.paused || !terminalId || now < lane.coolDownUntil) return;
    // Reopened after a restart and about to be told to go on: its queue follows that work. ⚡ still goes.
    if (isContinuing(terminalId) && !queueOf(sessionId).some((it) => !it.disabled && it.forceStart)) return;

    // A session an API error cut off needs rescuing whether or not it has a queue.
    if (!hold && (await autoResume(sessionId, session, lane, config, now))) return;

    const pick = choose(sessionId, session, lane, config, hold, now);
    if (pick && !isBackedOff(lane, pick, session, now)) await ask(sessionId, session, lane, pick, config.autoEnter, released);
  }

  // A person's Send can begin and end between two ticks: note it as it begins, or the next prompt would not wait for it.
  const unsubscribe = useQueueStore.subscribe((state, before) => {
    if (state.queues === before.queues || !firesQueue()) return;
    for (const [sessionId, items] of state.queues) {
      if (items !== before.queues.get(sessionId) && items.some(isSending)) noteSends(sessionId, items);
    }
  });

  return {
    tick() {
      if (stopped) return;
      // "It is ready — send anyway" is offered only where it works: a release lives in the window that fires the queue.
      setReleaseWindow(firesQueue());
      for (const sessionId of [...useSessionStore.getState().sessions.keys()]) void evaluate(sessionId);
    },
    stop() {
      stopped = true;
      unsubscribe();
      setReleaseWindow(false);
    },
  };
}
