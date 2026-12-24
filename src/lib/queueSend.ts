/**
 * queueSend.ts — ask the Mac to send one item of a session's queue (Dec 24 2026).
 *
 * The Mac types it, presses Enter and looks whether the agent took it; meanwhile the item says how that goes (`send`,
 * server/queueItemSend.ts). The window that fires the queue asks this way, and so do a person's Send button and the
 * phone's Send now: one way in, so two prompts never mix in one input box.
 *
 * The Mac sends from its own copy of the queue, so what this window has changed is saved first. A list the Mac can't
 * store (the photos in it are over what one queue may save) is no reason to hold it back: the item itself goes along.
 */
import {
  queueIdNow, useQueueStore, type QueueAutomationConfig, type QueueItem, type QueueItemMark, type QueueItemSend,
} from '@/stores/queueStore';
import { withMark } from '@/lib/queueMerge';
import { stepOf } from '@/lib/queueStep';

/** Why the Mac didn't take the item. Nothing was typed; it stays in the queue as it was (`photo`: marked). */
export type SendRefusal =
  | 'question' | 'no-agent' | 'not-ready' | 'busy' | 'photo' | 'too-large' | 'too-long'
  | 'rate-limited' | 'not-recognised' | 'old-server' | 'unreachable' | 'failed';

export type SendAnswer =
  /** The Mac has it; the item says how it goes. */
  | { state: 'sending'; sendId: string }
  /** Its step held nothing to type, so it has moved on. */
  | { state: 'passed' }
  /** This window was behind: the queue changed, or the item has gone. */
  | { state: 'changed' }
  | { state: 'refused'; why: SendRefusal };

export interface SendAsk {
  /** False: only type it, for the person to send (Auto-Enter off). */
  enter: boolean;
  /** The person said the agent is ready (the queue's hold banner), though no hook ever confirmed its start. */
  released?: boolean;
  /** The list the item was picked from: when saving it brings in another one, the pick has to be made again. */
  pickedFrom?: readonly QueueItem[];
}

/** Longest wait for the Mac to answer: long enough to carry a prompt's photos over a slow link. */
export const SEND_ANSWER_TIMEOUT_MS = 60_000;

/** A refusal, for the person. `agent` starts a sentence: "Claude", "Codex", or "The agent". */
export function refusalWords(why: SendRefusal, agent = 'The agent'): string {
  switch (why) {
    case 'question': return `${agent} is asking you something. Answer it first`;
    case 'no-agent': return `${agent} isn’t running in this session’s terminal`;
    case 'not-ready': return `${agent} is still starting`;
    case 'busy': return 'Another prompt is being typed here. Try again in a moment';
    case 'photo': return PHOTO_WORDS;
    case 'too-large': return 'This prompt’s photos are too large to send. Remove some';
    case 'too-long': return 'This prompt is too long to send. Split it into parts';
    case 'rate-limited': return 'Too many prompts from this device. Wait a moment';
    case 'not-recognised': return 'The Mac didn’t recognise this device. Reload the page and try again';
    case 'old-server': return 'That computer runs an older AASC. Update it to send queued prompts';
    case 'unreachable': return 'Can’t reach AASC. The prompt stays in the queue';
    case 'failed': return 'The prompt couldn’t be sent. It stays in the queue';
  }
}

const PHOTO_WORDS = 'A photo didn’t upload, so nothing was sent';

/** What became of an item's last try, for the person. `agent` is inside a sentence: "Claude", "Codex", or "the agent". */
export function sendWords(send: Pick<QueueItemSend, 'state' | 'why'>, agent = 'the agent'): string {
  if (send.state === 'sending') return `Sending… waiting for ${agent} to take it`;
  if (send.state === 'photo') return PHOTO_WORDS;
  switch (send.why) {
    case 'question': return `Not sent: ${agent} is asking something. Answer it first`;
    case 'not-typed': return `Not sent: ${agent} wasn’t ready for it`;
    case 'photo-gone': return 'Not sent: a photo of it is gone. Add it again';
    case 'unknown-command': return `Not sent: ${agent} has no such command or skill`;
    case 'restarted': return `AASC restarted while sending. Check the chat before you send it again`;
    case 'terminal': return `The terminal closed before ${agent} took it`;
    default: return `Typed, but ${agent} hasn’t taken it`;
  }
}

const BY_CODE: Readonly<Record<string, SendRefusal>> = {
  awaiting_answer: 'question',
  AGENT_NOT_RUNNING: 'no-agent',
  agent_not_ready: 'not-ready',
  busy: 'busy',
  photo: 'photo',
  too_large: 'too-large',
  too_long: 'too-long',
  rate_limited: 'rate-limited',
  // A paired phone's own limit (server/mobile/phoneProfile.ts).
  PHONE_PROMPT_LIMIT: 'rate-limited',
  control_held: 'not-recognised',
};

/** The route's answer (server/queueItemRouter.ts). */
interface Reply {
  code?: unknown;
  data?: { change?: QueueItemMark };
  change?: QueueItemMark;
  queue?: { items?: unknown; automation?: unknown; updatedAt?: unknown };
}

const refused = (why: SendRefusal): SendAnswer => ({ state: 'refused', why });

/** `promise`, or `late` once `ms` pass first. */
function orLate<T>(promise: Promise<T>, late: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(late), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** One POST: the status and the answer, or null when the Mac couldn't be asked. */
async function post(sessionId: string, itemId: number, body: Record<string, unknown>): Promise<{ status: number; reply: Reply | null } | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SEND_ANSWER_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/queue/items/${itemId}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: stop.signal,
    });
    return { status: res.status, reply: (await res.json().catch(() => null)) as Reply | null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the Mac to send this item now. Never throws; a repeat for an item that is being sent sends nothing twice. */
export async function askMacToSend(sessionId: string, itemId: number, ask: SendAsk): Promise<SendAnswer> {
  const store = useQueueStore.getState();
  const saved = await orLate(store.saveNow(sessionId), { state: 'unreachable' }, SEND_ANSWER_TIMEOUT_MS);
  if (saved.state === 'unreachable') return refused('unreachable');
  // The session can take another id (a /clear) while either answer is on its way.
  const idNow = () => queueIdNow(sessionId);
  const list = useQueueStore.getState().queues.get(idNow()) ?? [];
  const item = list.find((it) => it.id === itemId);
  if (!item || (ask.pickedFrom && list !== ask.pickedFrom)) return { state: 'changed' };

  const answer = await post(idNow(), itemId, {
    enter: ask.enter,
    ...(ask.released ? { released: true } : {}),
    ...(saved.state === 'held' ? { baseUpdatedAt: saved.version } : { item: withMark(item, null) }),
  });
  if (!answer) return refused('unreachable');
  const { status, reply } = answer;

  if (status === 202 && reply?.data?.change) {
    const { change } = reply.data;
    if (!change.send) {
      await store.pullQueue(idNow());
      return { state: 'passed' };
    }
    store.applyRemoteItem(change);
    return { state: 'sending', sendId: change.send.id };
  }
  const code = typeof reply?.code === 'string' ? reply.code : '';
  if (code === 'stale' && Array.isArray(reply?.queue?.items) && typeof reply.queue.updatedAt === 'number') {
    const { items, automation, updatedAt } = reply.queue;
    store.applyRemoteQueue(idNow(), items as QueueItem[], (automation ?? null) as QueueAutomationConfig | null, null, updatedAt);
    return { state: 'changed' };
  }
  if (code === 'item_gone') {
    // The Mac had one this window handed over before, and the agent took it.
    if (saved.state === 'too-large') store.remove(idNow(), itemId);
    else await store.pullQueue(idNow());
    return { state: 'changed' };
  }
  if (code === 'photo' && reply?.change) store.applyRemoteItem(reply.change);
  // An unknown address answers a page, not JSON.
  if (status === 404 && !reply) return refused('old-server');
  return refused(BY_CODE[code] ?? 'failed');
}

/**
 * A person's Send. They chose the prompt, so a queue that changed meanwhile is no reason to refuse while the prompt is
 * still in it, at the step they saw: it is asked for once more, on the queue as it is now.
 */
export async function sendQueuedNow(sessionId: string, itemId: number, ask: Pick<SendAsk, 'enter' | 'released'>): Promise<SendAnswer> {
  const { enter, released } = ask;
  const step = (): string | null => {
    const item = useQueueStore.getState().queues.get(queueIdNow(sessionId))?.find((it) => it.id === itemId);
    return item ? stepOf(item) : null;
  };
  const chosen = step();
  const first = await askMacToSend(sessionId, itemId, { enter, released });
  if (first.state !== 'changed' || chosen === null || step() !== chosen) return first;
  return askMacToSend(queueIdNow(sessionId), itemId, { enter, released });
}
