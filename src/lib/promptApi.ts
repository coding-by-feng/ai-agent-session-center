/**
 * promptApi.ts — a prompt that isn't in the queue, sent by the Mac: the phone composer's (AASC-42), auto-resume's, the
 * after-restart reminder's, a switch of agent's.
 *
 * A window sends intent, not keystrokes: `POST /api/sessions/:id/prompt` with
 * the text, the ids of photos it uploaded first (`POST /api/queue-images`), the
 * mode (`now`, or `interrupt`: stop the turn first) and a request key. The Mac
 * types it, presses Enter, and presses it again until the CLI acknowledges the
 * prompt (server/promptSubmit.ts), so a phone that locks right after sending
 * never leaves a prompt typed but unsent. The phone then asks
 * `GET …/prompt/:key` what became of it, about once a second.
 *
 * The key makes a retry safe: the same key and prompt twice sends once. Every
 * refusal comes back as a code and a sentence a person can act on.
 * The client-id header rides on every same-origin fetch (presenceClient).
 */
import type { QueueImageAttachment } from '@/stores/queueStore';

export type PromptMode = 'now' | 'interrupt';

/** Where a prompt is on the Mac (server/promptRouter.ts). */
export type PromptState = 'pending' | 'submitted' | 'unconfirmed' | 'unknown-command' | 'stopped' | 'gave-up' | 'failed';

/** How waiting for a prompt ended: the Mac's word (`queued`: not taken, and first in the session's queue now), or why the phone stopped asking. */
export type PromptWaitResult = Exclude<PromptState, 'pending'> | 'queued' | 'timeout' | 'unknown' | 'aborted';

export type PromptErrorCode =
  | 'needs_argument'
  | 'image_not_found'
  | 'invalid'
  | 'not_found'
  | 'agent_not_running'
  | 'agent_not_ready'
  | 'awaiting_answer'
  | 'key_reused'
  | 'busy'
  | 'control_held'
  | 'rate_limited'
  | 'network'
  | 'failed';

export interface PromptDriver {
  label: string;
  online: boolean;
}

export interface PromptError {
  code: PromptErrorCode;
  message: string;
  /** control_held: who drives the session (null when nobody is named). */
  driver?: PromptDriver | null;
  /** rate_limited: seconds to wait. */
  retryAfter?: number;
}

export type PromptPostResult =
  /** `kept`: the Mac wrote it down. If the agent doesn't take it, it is first in the queue: never lost. */
  | { ok: true; key: string; kept?: boolean }
  | { ok: false; error: PromptError };

export interface PromptBody {
  text: string;
  images?: string[];
  mode: PromptMode;
  key: string;
  /** What becomes of it when the agent doesn't take it (server/untakenPrompts.ts). An older Mac ignores this. */
  ifNotTaken?: 'queue';
}

/**
 * Polling what became of a prompt. The Mac's own Enter retries end within about
 * 75 s, but it may hold an accepted prompt much longer before typing it: up to
 * 90 s behind an earlier prompt, and up to 15 min parked while the agent is busy
 * (server/promptSubmit.ts). So the phone asks once a second at first, then
 * every 5 s for 5 min (the Mac remembers the key for an hour, PROMPT_KEY_TTL_MS);
 * giving up sooner and putting the text back would invite a second send.
 */
export const PROMPT_POLL_INTERVAL_MS = 1_000;
export const PROMPT_FAST_POLL_MS = 90_000;
export const PROMPT_SLOW_POLL_INTERVAL_MS = 5_000;
export const PROMPT_POLL_TIMEOUT_MS = 5 * 60_000;
/** Photos per prompt, as the route allows (server/promptRouter.ts; 10 since Oct 21 2026, was 4). */
export const MAX_PROMPT_IMAGES = 10;

const NETWORK_MESSAGE = 'Couldn’t reach your Mac. Check the connection and try again.';

/** A fresh request key: what names this prompt for a retry and for its status. */
export function newPromptKey(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : Math.random().toString(36).slice(2, 14).padEnd(12, '0');
  return `phone-${Date.now().toString(36)}-${random}`;
}

interface ErrorReply {
  error?: unknown;
  code?: unknown;
  driver?: unknown;
  retryAfter?: unknown;
}

function readDriver(value: unknown): PromptDriver | null {
  if (!value || typeof value !== 'object') return null;
  const { label, online } = value as Record<string, unknown>;
  return typeof label === 'string' ? { label, online: online === true } : null;
}

/** A refusal from the prompt route, in plain words. */
export function promptErrorFor(status: number, reply: ErrorReply | null): PromptError {
  const code = typeof reply?.code === 'string' ? reply.code : '';
  if (status === 400 && code === 'needs_argument') {
    return { code: 'needs_argument', message: 'This command opens a menu. Pick its choice first, like /model sonnet.' };
  }
  if (status === 400 && code === 'image_not_found') {
    return { code: 'image_not_found', message: 'A photo is no longer on your Mac. Attach it again.' };
  }
  if (status === 400) return { code: 'invalid', message: 'Your Mac couldn’t read that message. Check it and try again.' };
  if (status === 404) return { code: 'not_found', message: 'This session ended, or it isn’t shared with this phone any more.' };
  if (status === 409) {
    switch (code) {
      case 'AGENT_NOT_RUNNING':
        return { code: 'agent_not_running', message: 'The agent isn’t running in this session’s terminal.' };
      case 'agent_not_ready':
        return { code: 'agent_not_ready', message: 'The agent is still starting. Try again in a moment.' };
      case 'awaiting_answer':
        return { code: 'awaiting_answer', message: 'The agent is waiting for an answer. Answer it first.' };
      case 'key_reused':
        return { code: 'key_reused', message: 'That message clashed with another one. Send it again.' };
      case 'busy':
        return { code: 'busy', message: 'Another message is still being typed into this session. Try again in a moment.' };
      default:
        return { code: 'failed', message: 'Your Mac couldn’t send that right now. Try again.' };
    }
  }
  if (status === 423) {
    const driver = readDriver(reply?.driver);
    return {
      code: 'control_held',
      // No device holds a session any more (Oct 2026): a 423 only means the Mac didn't know this phone.
      message: 'Your Mac didn’t recognise this phone. Reload the app and try again.',
      driver,
    };
  }
  if (status === 429) {
    const retryAfter = typeof reply?.retryAfter === 'number' && reply.retryAfter > 0 ? Math.ceil(reply.retryAfter) : undefined;
    return {
      code: 'rate_limited',
      message: retryAfter ? `Too many messages from this phone. Try again in ${retryAfter} s.` : 'Too many messages from this phone. Wait a moment.',
      retryAfter,
    };
  }
  return { code: 'failed', message: 'Your Mac couldn’t send that right now. Try again.' };
}

/** One POST to the prompt route. Never throws. */
export async function postPrompt(sessionId: string, body: PromptBody): Promise<PromptPostResult> {
  const payload: PromptBody = { text: body.text, mode: body.mode, key: body.key };
  if (body.images && body.images.length > 0) payload.images = body.images;
  if (body.ifNotTaken) payload.ifNotTaken = body.ifNotTaken;
  let res: Response;
  try {
    res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, error: { code: 'network', message: NETWORK_MESSAGE } };
  }
  const reply = (await res.json().catch(() => null)) as (ErrorReply & { data?: { key?: unknown; kept?: unknown } }) | null;
  if (res.status === 202 || res.ok) {
    const key = typeof reply?.data?.key === 'string' ? reply.data.key : body.key;
    return { ok: true, key, ...(reply?.data?.kept === true ? { kept: true } : {}) };
  }
  return { ok: false, error: promptErrorFor(res.status, reply) };
}

/** Upload the composer's photos as queue images; their ids go in the prompt. Never throws. */
export async function uploadPromptImages(
  images: readonly QueueImageAttachment[],
): Promise<{ ok: true; ids: string[] } | { ok: false; error: PromptError }> {
  if (images.length === 0) return { ok: true, ids: [] };
  let res: Response;
  try {
    res = await fetch('/api/queue-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ images: images.map(({ name, dataUrl }) => ({ name, dataUrl })) }),
    });
  } catch {
    return { ok: false, error: { code: 'network', message: NETWORK_MESSAGE } };
  }
  const reply = (await res.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(reply?.ids) ? reply.ids.filter((id): id is string => typeof id === 'string') : [];
  if (!res.ok || ids.length !== images.length) {
    return { ok: false, error: { code: 'failed', message: 'Your Mac couldn’t take the photos. Try again, or send fewer.' } };
  }
  return { ok: true, ids };
}

export interface SendPromptInput {
  text: string;
  images?: readonly QueueImageAttachment[];
  mode: PromptMode;
  ifNotTaken?: 'queue';
}

/** A chat's message whose send hasn't been answered yet, or failed: the same message pressed again is the same request. */
interface OpenTry {
  key: string;
  /** Its photos on the Mac, once uploaded. */
  ids: string[] | null;
}
const openTries = new Map<string, { input: SendPromptInput; open: OpenTry }>();

/** The mode doesn't count: a card that closed since turns `interrupt` into `now`, and it is still the same message. */
function isSameInput(a: SendPromptInput, b: SendPromptInput): boolean {
  const [x, y] = [a.images ?? [], b.images ?? []];
  return a.text === b.text && x.length === y.length && x.every((image, i) => image.dataUrl === y[i].dataUrl);
}

/**
 * Upload the photos, then post the prompt. One retry each for what a retry can
 * fix: a dropped connection (same key, so the Mac sends it once), a clashing
 * key (a new one), and photos the Mac had already swept (uploaded again).
 *
 * A chat's message (`ifNotTaken`) stays in its box when this fails, and the answer may be all that got lost: pressing
 * Send again asks under the same key, so the Mac never sends it twice.
 */
export async function sendPrompt(sessionId: string, input: SendPromptInput): Promise<PromptPostResult> {
  const images = input.images ?? [];
  const before = openTries.get(sessionId);
  let open: OpenTry = before && input.ifNotTaken && isSameInput(before.input, input) ? before.open : { key: newPromptKey(), ids: null };
  const change = (next: OpenTry): void => {
    open = next;
    if (input.ifNotTaken) openTries.set(sessionId, { input, open });
  };
  const upload = async (): Promise<PromptError | null> => {
    const uploaded = await uploadPromptImages(images);
    if (!uploaded.ok) return uploaded.error;
    change({ ...open, ids: uploaded.ids });
    return null;
  };
  const post = () => postPrompt(sessionId, {
    text: input.text, images: open.ids ?? [], mode: input.mode, key: open.key, ...(input.ifNotTaken ? { ifNotTaken: input.ifNotTaken } : {}),
  });
  change(open);
  if (!open.ids) {
    const error = await upload();
    if (error) return { ok: false, error };
  }
  let result = await post();
  if (!result.ok && result.error.code === 'network') result = await post();
  if (!result.ok && result.error.code === 'key_reused') {
    change({ ...open, key: newPromptKey() });
    result = await post();
  }
  if (!result.ok && result.error.code === 'image_not_found' && images.length > 0) {
    change({ key: newPromptKey(), ids: null });
    const error = await upload();
    if (error) return { ok: false, error };
    result = await post();
  }
  if (result.ok && openTries.get(sessionId)?.open === open) openTries.delete(sessionId);
  return result;
}

const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface WaitOptions {
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Called once when the fast phase is over and the prompt is still waiting on the Mac. */
  onSlow?: () => void;
  /** Injected in tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The prompt's state (`queued` when it wasn't taken), null for an unknown key, undefined when the Mac couldn't be asked. */
async function readPromptState(sessionId: string, key: string): Promise<PromptState | 'queued' | null | undefined> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/prompt/${encodeURIComponent(key)}`);
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    const reply = (await res.json().catch(() => null)) as { data?: { state?: unknown; queued?: unknown } } | null;
    if (reply?.data?.queued === true) return 'queued';
    const state = reply?.data?.state;
    return typeof state === 'string' ? (state as PromptState) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Ask the Mac what became of a prompt until it says (submitted, sent once, or
 * why not), the key is unknown (the Mac restarted or forgot it), `timeoutMs`
 * passes, or the signal aborts. Once a second for the first 90 s, then every
 * 5 s (`onSlow` hears the switch). A request that fails just waits for the next round.
 */
export async function waitForPrompt(sessionId: string, key: string, opts: WaitOptions = {}): Promise<PromptWaitResult> {
  const intervalMs = opts.intervalMs ?? PROMPT_POLL_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs ?? PROMPT_POLL_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? sleepFor;
  const start = now();
  let slow = false;
  for (;;) {
    if (opts.signal?.aborted) return 'aborted';
    const state = await readPromptState(sessionId, key);
    if (opts.signal?.aborted) return 'aborted';
    if (state === null) return 'unknown';
    if (state && state !== 'pending') return state;
    const waited = now() - start;
    if (waited >= timeoutMs) return 'timeout';
    if (!slow && waited >= PROMPT_FAST_POLL_MS) {
      slow = true;
      opts.onSlow?.();
    }
    await sleep(slow ? Math.max(intervalMs, PROMPT_SLOW_POLL_INTERVAL_MS) : intervalMs);
  }
}

export interface PromptOutcome {
  ok: boolean;
  message: string;
  /** The Mac may still send it (no word yet, or it forgot the key): never put the text back for a retry. */
  unsure: boolean;
}

/**
 * What to tell the person once the wait is over. `text` is what was sent, to name the command the
 * session's CLI said it does not have (`unknown-command`: it ran nothing and dropped the words after it).
 */
export function promptOutcome(result: PromptWaitResult, text?: string): PromptOutcome {
  switch (result) {
    case 'submitted':
    case 'unconfirmed':
      return { ok: true, message: 'Sent', unsure: false };
    case 'unknown-command': {
      const name = /^\s*(\/\S+)/.exec(text ?? '')?.[1];
      return { ok: false, message: `Not sent: this session has no ${name ?? 'such'} command or skill.`, unsure: false };
    }
    case 'stopped':
      return { ok: false, message: 'Not sent: the session changed before it could be typed (a question, a stop, or another device).', unsure: false };
    case 'gave-up':
      return { ok: false, message: 'Typed, but the agent never took it. Check the terminal.', unsure: false };
    case 'failed':
      return { ok: false, message: 'Not sent: the session’s terminal is gone.', unsure: false };
    case 'queued':
      return { ok: false, message: 'The agent didn’t take it. It is first in the queue.', unsure: true };
    case 'timeout':
      return { ok: false, message: 'No word from your Mac yet. Check the chat before sending it again.', unsure: true };
    case 'unknown':
      return { ok: false, message: 'Your Mac lost track of that message (did AASC restart?). Check the chat before sending it again.', unsure: true };
    case 'aborted':
      return { ok: false, message: 'Stopped waiting for that message.', unsure: true };
    default:
      return { ok: false, message: 'Not sent.', unsure: false };
  }
}
