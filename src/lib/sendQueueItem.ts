/**
 * sendQueueItem.ts — a person's Send on a queued prompt: the queue's own button, the Lite Client's and the phone's
 * (Dec 24 2026).
 *
 *   goes now     any prompt, and the step a chain is parked on. The Mac sends it (queueSend.ts); the window that fires
 *                the queue follows, and sends the steps after it.
 *   goes later   a chain's next step while the agent works, or a `/model` or `/effort`, which the agent declines then.
 *   refused      the agent asks something, and whatever is typed would answer it; or the later steps would never go.
 *
 * A prompt sent while the agent works goes now: the agent queues it itself. The rows' words are here too, so that every
 * one of them says the same.
 */
import { showToast } from '@/components/ui/ToastContainer';
import { agentName } from '@/lib/cliDetect';
import {
  currentChainStep, formatInterval, hasChain, holdsForRest, isAskingStatus, isExecuting, itemType, totalChainSteps,
} from '@/lib/queueScheduler';
import { itemNow } from '@/lib/queueEdit';
import { refusalWords, sendQueuedNow, sendWords } from '@/lib/queueSend';
import { isSending } from '@/lib/queueStep';
import { asksInTerminal } from '@/lib/terminalQuestion';
import { sendEnd } from '@/lib/queueWatch';
import { beginAsk, endAsk } from '@/stores/queueAskStore';
import {
  DEFAULT_AUTOMATION, queueIdNow, useQueueStore, wasTakenOut, type QueueAutomationConfig, type QueueItem,
} from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { PendingRequest, Session } from '@/types';

/** The session a prompt goes to, as far as its Send needs to know it. */
export type SendTarget = { sessionId: string; status: string; pendingRequest?: Pick<PendingRequest, 'kind'> | null }
  & Partial<Pick<Session, 'terminalQuestion' | 'startHeard' | 'cliSource' | 'startupCommand' | 'sshCommand' | 'sshConfig' | 'model' | 'events'>>;

export type SendPlan = { kind: 'now' } | { kind: 'when-free' } | { kind: 'refuse'; reason: string };

/** Does the agent wait for an answer: to a permission, a question, a plan? */
export function isAsking(session: Pick<SendTarget, 'status' | 'pendingRequest' | 'terminalQuestion'>): boolean {
  return !!session.pendingRequest || isAskingStatus(session.status) || asksInTerminal(session);
}

const isBusy = (status: string): boolean => status === 'working' || status === 'prompting';
const refuse = (reason: string): SendPlan => ({ kind: 'refuse', reason });

/** What Send does with this item now. `released`: the person said the agent is ready, though it never reported in. */
export function sendPlan(
  item: QueueItem, automation: Pick<QueueAutomationConfig, 'paused'>, session: SendTarget, released = false,
): SendPlan {
  const agent = agentName(session) ?? 'The agent';
  if (isAsking(session)) return refuse(refusalWords('question', agent));
  if (session.startHeard === false && !released && session.status !== 'ended') {
    return refuse(`${agent} hasn’t reported that it started. If its terminal shows a question, answer it there`);
  }
  const waits = isBusy(session.status) && (isExecuting(item) || holdsForRest(item, false));
  // One plain prompt goes even when it is switched off: a central adds its prompts so, for a person to look at first.
  const plain = itemType(item) === 'once' && !hasChain(item);
  if (!plain && item.disabled) return refuse('This prompt is switched off. Turn it on first');
  if ((!plain || waits) && automation.paused) return refuse('This session’s queue is paused. Resume it first');
  return { kind: waits ? 'when-free' : 'now' };
}

/** A send is followed this long. The Mac ends every one sooner. */
const FOLLOW_MS = 10 * 60_000;

/**
 * Say so when nothing was typed after all: a question came up first, say, or somebody pressed Stop. Every other end
 * shows on the item, but this one leaves it just as it was.
 */
function sayIfLeft(sessionId: string, item: QueueItem, sendId: string, agent: string): void {
  const look = () => {
    const { queues } = useQueueStore.getState();
    const end = sendEnd({ item, sendId }, queues.get(queueIdNow(sessionId)) ?? [], wasTakenOut(sendId));
    if (end === 'going') return;
    stop();
    const now = itemNow(queues, sessionId, item.id);
    if (end !== 'left' || (now && isSending(now))) return;
    const session = useSessionStore.getState().sessions.get(queueIdNow(sessionId));
    const asks = session !== undefined && isAsking(session);
    showToast(asks ? refusalWords('question', agent) : 'Nothing was sent. The prompt is still in the queue', 'warning', 5000);
  };
  const unsubscribe = useQueueStore.subscribe(look);
  const timer = setTimeout(unsubscribe, FOLLOW_MS);
  const stop = () => {
    unsubscribe();
    clearTimeout(timer);
  };
  look();
}

/** Send one item, as its plan says. What happened is on the item itself; what that can't show is said. Never throws. */
export async function sendQueueItem(session: SendTarget, item: QueueItem, opts: { enter: boolean; released?: boolean }): Promise<void> {
  const { sessionId } = session;
  const { automation, updateItem } = useQueueStore.getState();
  const plan = sendPlan(item, automation.get(sessionId) ?? DEFAULT_AUTOMATION, session, opts.released);
  if (plan.kind === 'refuse') {
    showToast(plan.reason, 'info');
    return;
  }
  if (plan.kind === 'when-free') {
    updateItem(sessionId, item.id, { forceStart: true, disabled: undefined });
    return;
  }
  if (!beginAsk(item.id)) return;
  const agent = agentName(session) ?? 'The agent';
  try {
    const answer = await sendQueuedNow(sessionId, item.id, opts);
    if (answer.state === 'sending') sayIfLeft(sessionId, item, answer.sendId, agent);
    // A photo that didn't upload is said on the item.
    if (answer.state === 'refused' && answer.why !== 'photo') showToast(refusalWords(answer.why, agent), 'error', 5000);
    if (answer.state === 'changed') {
      const there = itemNow(useQueueStore.getState().queues, sessionId, item.id);
      showToast(there ? 'The queue just changed. Check the prompt and press Send again' : 'This prompt had already left the queue', 'info', 5000);
    }
  } finally {
    endAsk(item.id);
  }
}

/** The button's name. With Auto-Enter off a prompt is only typed: the person presses Enter. */
export function sendLabel(item: Pick<QueueItem, 'send'>, enter: boolean): string {
  switch (item.send?.state) {
    case 'sending': return 'Sending…';
    case 'not-taken': return 'Send again';
    case 'photo': return 'Try again';
    default: return enter ? 'Send' : 'Insert';
  }
}

/** What Send does beyond sending this one prompt. */
export function sendHint(item: QueueItem, enter: boolean): string | undefined {
  const steps = totalChainSteps(item);
  if (isExecuting(item)) return `Sends step ${currentChainStep(item)} of ${steps}`;
  if (itemType(item) === 'loop') return `Sends it now, then every ${formatInterval(item.intervalMs ?? 0)}`;
  if (itemType(item) === 'schedule') return 'Sends it now, not at its time';
  if (steps > 1) return `Sends ${steps} steps, one after another`;
  return enter ? undefined : 'Typed in the terminal. You press Enter';
}

export interface QueueItemStatus {
  tone: 'plain' | 'warning' | 'error';
  text: string;
}

/** What is happening to an item, or what became of its last try. Null when there is nothing to say. */
export function queueItemStatus(item: Pick<QueueItem, 'send' | 'forceStart'>, agent: string | null): QueueItemStatus | null {
  const name = agent ?? 'the agent';
  if (item.send) {
    const tone = isSending(item) ? 'plain' : item.send.state === 'photo' ? 'error' : 'warning';
    return { tone, text: sendWords(item.send, name) };
  }
  return item.forceStart ? { tone: 'plain', text: `Goes as soon as ${name} is free` } : null;
}
