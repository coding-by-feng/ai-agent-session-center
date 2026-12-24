// queueItemSend.ts — the Mac sends one item of a session's queue, and moves the item on once the agent took it
// (Dec 24 2026).
//
// The AASC window that fires the queue decides when an item goes and which one (src/lib/queueRunner.ts). It used
// to type the item itself, take it off the queue the moment the text was written, and press Enter again by the clock. So
// a prompt the agent never took was gone, a photo that failed to upload was left out without a word, and two senders
// could type into each other. Now the window asks, and this module:
//   - types through the server's one sender (promptSubmit.ts), in line with the phone's prompts and a central's;
//   - keeps the item in the queue, marked `sending`, until the agent took it; then it goes, or moves to its next step,
//     or to its next time (queueStep.ts);
//   - marks it `not-taken` when its text was typed and the agent didn't take it, and `photo` when a photo couldn't be
//     saved (then nothing was typed). Nothing sends a marked item again until a person says so;
//   - leaves it as it was when nothing was typed (a question is open, the session ended): the window tries again.
//
// The marks live in the stored item, so every window and phone shows the same. A window saves its queue as a whole
// list, and may have built that list before a mark or a removal reached it. So this module remembers what is being sent
// and how recent sends ended, and `heal` puts a saved list right before it is stored: a prompt that was taken never
// comes back, and one being sent keeps its mark.
//
// Its book is in memory. An item still marked `sending` when AASC starts was cut off by the restart: `sweep` marks it
// `not-taken`, because nobody can say whether the agent took it.

import { randomUUID } from 'node:crypto';
import { MAX_QUEUE_IMAGES } from '../src/lib/queueImageLimits.js';
import { advanceAfterFire, cutOffMark, getActiveStep, isExecuting, isSending, itemType, stepOf } from '../src/lib/queueStep.js';
import { namesPhoto, samePrompt } from '../src/lib/samePrompt.js';
import type { QueueImageAttachment, QueueItem, QueueItemSend, QueueSendWhy } from '../src/types/queue.js';
import log from './logger.js';
import type { PromptProblem, PromptRequest, PromptResult, PromptSubmitter } from './promptSubmit.js';
import { queuedPromptText } from './promptText.js';
import { isStaleQueueWrite } from './sessionQueueCodec.js';

/** One session's stored queue. */
export interface QueueRow {
  items: unknown[];
  automation: unknown | null;
  updatedAt: number;
}

/** A mark set or taken off, told to every window: small, where the whole list may carry megabytes of photos. */
export interface QueueItemChange {
  sessionId: string;
  itemId: number;
  /** The item's mark now; null when it has none. */
  send: QueueItemSend | null;
  /** The version the queue has with this change, and the one it had before: a window that is not at `prevUpdatedAt` missed something. */
  updatedAt: number;
  prevUpdatedAt: number;
}

export interface QueueItemSenderDeps {
  readQueue(sessionId: string): QueueRow | null;
  /** Store a session's queue as a new version. */
  writeQueue(sessionId: string, items: unknown[], automation: unknown | null): QueueRow;
  /** The id a session goes by now (term-* → the CLI's id, a /clear), or null when it is gone. */
  resolveSessionId(sessionId: string): string | null;
  /** Save an item's photos for the agent to read: each one's path, or null when it couldn't be saved. */
  saveImages(images: readonly QueueImageAttachment[]): (string | null)[];
  submitter: Pick<PromptSubmitter, 'submit' | 'hasRoom' | 'inTheWay'>;
  /** The CONVERSATION badge record (queueSent.ts): the queue sent this prompt. */
  recordSent(sessionId: string, text: string, sentAt: number): void;
  tellItem(change: QueueItemChange): void;
  tellQueue(sessionId: string, row: QueueRow): void;
  now?(): number;
  newId?(): string;
}

/** How to send it, as the route worked it out (queueItemRouter.ts). */
export interface QueueSendRequest {
  sessionId: string;
  terminalId: string;
  itemId: number;
  /** The version of the queue the window decided on; a queue that changed since is refused as stale. */
  baseUpdatedAt?: number;
  /**
   * The item itself, from a window whose list the Mac couldn't store (the photos in it are over what one queue may
   * save). It joins the stored queue, and goes from there like any other.
   */
  item?: QueueItem;
  /** False: type it only (Auto-Enter off). */
  enter: boolean;
  mayDrive?: PromptRequest['mayDrive'];
  behind?: PromptRequest['behind'];
  /**
   * May the caller have the session (the control baton)? Asked last, once nothing else is in the way: a request that
   * goes nowhere must not count as a person's input.
   */
  claim?(): boolean;
}

export type QueueSendAnswer =
  | { state: 'sending'; change: QueueItemChange }
  /** The queue changed since the window decided. */
  | { state: 'stale'; row: QueueRow }
  | { state: 'gone' }
  | { state: 'busy' }
  /** A photo couldn't be saved; the item says so. */
  | { state: 'photo'; change: QueueItemChange }
  /** Nothing was typed: a question is open there, or no agent. */
  | { state: 'in-the-way'; why: PromptProblem }
  /** More than one prompt may carry. */
  | { state: 'too-large'; what: 'text' | 'photos' }
  /** `claim` said no. */
  | { state: 'held' };

export interface QueueItemSender {
  /** Send one item. Answers once it is under way; how it ends shows in the item. */
  send(req: QueueSendRequest): Promise<QueueSendAnswer>;
  /** A saved list, put right by what was sent since it was built. `current`: it was built on the newest stored version. */
  heal(sessionId: string, items: readonly unknown[], current: boolean): { items: unknown[]; changed: boolean };
  /** Is this item being sent now? */
  isSending(sessionId: string, itemId: number): boolean;
  /** The agent took this prompt just now: an item marked `not-taken` with the same words moves on. */
  takenAfterAll(sessionId: string, prompt: string): boolean;
  /** At startup: the items a restart cut off. */
  sweep(rows: readonly { sessionId: string; items: unknown[]; automation: unknown | null }[]): void;
}

/** Ended sends remembered, for lists saved late. */
export const FINISHED_MAX = 300;
/** How a send ended is stored again after these waits, when the database can't take it (locked, or a full disk). */
export const STORE_AGAIN_MS: readonly number[] = [1_000, 5_000, 15_000, 60_000];
/**
 * The longest text one step may type. The pause before its Enter grows with it (submitTiming.ts: 76 s here), and nothing
 * else reaches that terminal meanwhile.
 */
export const MAX_QUEUED_TEXT = 500_000;

/** Where an item stood when it was sent: a saved list that still has it there was built before the send ended. */
interface Cursor {
  itemId: number;
  createdAt: number | undefined;
  step: string;
}

interface Active {
  sessionId: string;
  cursor: Cursor;
  mark: QueueItemSend;
  /** The mark it had before: it is back when nothing was typed. */
  before: QueueItemSend | undefined;
  /** The person took the item out of the queue: no more keystrokes. */
  cancelled: boolean;
}

/** How a send ended: the agent took it, it didn't, or nothing was typed. */
type End =
  | { kind: 'taken'; at: number }
  | { kind: 'marked'; at: number; mark: QueueItemSend }
  | { kind: 'left'; before: QueueItemSend | undefined };

interface Finished {
  sessionId: string;
  cursor: Cursor;
  sendId: string;
  end: End;
}

const cursorOf = (item: QueueItem): Cursor => ({ itemId: item.id, createdAt: item.createdAt, step: stepOf(item) });

const sameCursor = (a: Cursor, b: Cursor): boolean => a.itemId === b.itemId && a.createdAt === b.createdAt && a.step === b.step;

/** A stored entry as an item, or null for anything else a client may have saved. */
function asItem(entry: unknown): QueueItem | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const { id, text } = entry as { id?: unknown; text?: unknown };
  return typeof id === 'number' && Number.isFinite(id) && typeof text === 'string' ? (entry as QueueItem) : null;
}

/** `item` with `patch` applied; a field patched to undefined goes. */
function withPatch(item: QueueItem, patch: Partial<QueueItem>): QueueItem {
  return Object.fromEntries(Object.entries({ ...item, ...patch }).filter(([, value]) => value !== undefined)) as unknown as QueueItem;
}

/** The item once its send ended so: null when it is done and leaves the queue. */
function afterSend(item: QueueItem, end: End): QueueItem | null {
  if (end.kind === 'left') return withPatch(item, { send: end.before });
  if (end.kind === 'taken') {
    const advance = advanceAfterFire(item, end.at);
    return advance.action === 'remove' ? null : withPatch(item, { ...advance.patch, send: undefined });
  }
  // A loop tries again at its next time, still marked. Partway through its chain it waits at that step, like any chain.
  const again = itemType(item) === 'loop' && !isExecuting(item);
  const interval = Number.isFinite(item.intervalMs) && (item.intervalMs as number) > 0 ? (item.intervalMs as number) : 60_000;
  return withPatch(item, { send: end.mark, forceStart: undefined, ...(again ? { nextFireAt: end.at + interval } : {}) });
}

/** What the sender's answer means for the item. */
function endOf(result: PromptResult, { mark: { id: sendId }, before }: Active, at: number): End {
  if (result.outcome === 'submitted' || result.outcome === 'unconfirmed') return { kind: 'taken', at };
  if (!result.typed) return { kind: 'left', before };
  const why: QueueSendWhy | undefined = result.outcome === 'unknown-command' ? 'unknown-command'
    : result.outcome === 'failed' || result.why === 'no-agent' ? 'terminal'
      : result.why;
  return { kind: 'marked', at, mark: { id: sendId, state: 'not-taken', at, ...(why ? { why } : {}) } };
}

let server: QueueItemSender | null = null;

/** The live server's sender, set once it is wired (queueItemWiring.ts): what stores a window's queue asks it to `heal` the list. */
export function setServerQueueSender(sender: QueueItemSender | null): void {
  server = sender;
}

/** Null where nothing sends queue items (a test of another part of the server). */
export function serverQueueSender(): QueueItemSender | null {
  return server;
}

export function createQueueItemSender(deps: QueueItemSenderDeps): QueueItemSender {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  /** Sends under way, by send id. */
  const active = new Map<string, Active>();
  /** Sends that ended, oldest first, by send id. */
  const finished = new Map<string, Finished>();

  const currentId = (sessionId: string): string => deps.resolveSessionId(sessionId) ?? sessionId;
  /** The same session, also when one of the two ids is from before it changed? */
  const sameSession = (a: string, b: string): boolean => a === b || currentId(a) === currentId(b);

  function underWay(sessionId: string, itemId: number): Active | null {
    for (const entry of active.values()) {
      if (entry.cursor.itemId === itemId && sameSession(entry.sessionId, sessionId)) return entry;
    }
    return null;
  }

  /** Store one item's mark and tell the windows. `whole`: they don't have the item yet, so they hear the list. */
  function mark(sessionId: string, row: QueueRow, item: QueueItem, send: QueueItemSend | null, whole = false): QueueItemChange {
    const items = row.items.map((entry) => (entry === item ? withPatch(item, { send: send ?? undefined }) : entry));
    const saved = deps.writeQueue(sessionId, items, row.automation);
    const change = { sessionId, itemId: item.id, send, updatedAt: saved.updatedAt, prevUpdatedAt: row.updatedAt };
    if (whole) deps.tellQueue(sessionId, saved);
    else deps.tellItem(change);
    return change;
  }

  /** Store how a send ended. Until that worked the item counts as being sent; given up, `heal` puts the next saved list right. */
  function finish(entry: Active, end: End, tries = 0): void {
    try {
      storeEnd(entry, end);
    } catch (err: unknown) {
      const again = STORE_AGAIN_MS[tries];
      log.error('queue', `Settling a queued prompt for ${entry.sessionId.slice(0, 8)} failed${again === undefined ? '' : ', trying again'}: ${err instanceof Error ? err.message : String(err)}`);
      if (again !== undefined) {
        setTimeout(() => finish(entry, end, tries + 1), again);
        return;
      }
    }
    active.delete(entry.mark.id);
    finished.set(entry.mark.id, { sessionId: entry.sessionId, cursor: entry.cursor, sendId: entry.mark.id, end });
    while (finished.size > FINISHED_MAX) finished.delete(finished.keys().next().value as string);
  }

  function storeEnd(entry: Active, end: End): void {
    const sessionId = currentId(entry.sessionId);
    const row = deps.readQueue(sessionId);
    const item = row?.items.map(asItem).find((it) => it?.id === entry.cursor.itemId && it.createdAt === entry.cursor.createdAt);
    // Taken out meanwhile, or saved under a new id later: `heal` puts that list right.
    if (!row || !item || (item.send && item.send.id !== entry.mark.id)) return;
    const next = afterSend(item, end);
    // Only its mark changed: the small message says it all.
    if (end.kind === 'left') {
      mark(sessionId, row, item, end.before ?? null);
      return;
    }
    const items = next ? row.items.map((it) => (it === item ? next : it)) : row.items.filter((it) => it !== item);
    deps.tellQueue(sessionId, deps.writeQueue(sessionId, items, row.automation));
  }

  /** The item as it is stored now, if the window decided on this version of the queue. */
  function find(req: QueueSendRequest): { row: QueueRow; item: QueueItem } | Extract<QueueSendAnswer, { state: 'stale' | 'gone' }> {
    const row = deps.readQueue(req.sessionId);
    if (row && isStaleQueueWrite(row.updatedAt, req.baseUpdatedAt)) return { state: 'stale', row };
    const item = row?.items.map(asItem).find((it) => it?.id === req.itemId) ?? null;
    if (req.item) return join(req.sessionId, req.item, row, item);
    return row && item ? { row, item } : { state: 'gone' };
  }

  /** The stored queue with a window's own item in it, in place of an older copy. One the agent took is gone, whatever the window still shows. */
  function join(sessionId: string, given: QueueItem, row: QueueRow | null, older: QueueItem | null): { row: QueueRow; item: QueueItem } | { state: 'gone' } {
    const item = withPatch(given, { send: undefined });
    const cursor = cursorOf(item);
    for (const f of finished.values()) {
      if (f.end.kind === 'taken' && sameCursor(f.cursor, cursor) && sameSession(f.sessionId, sessionId)) return { state: 'gone' };
    }
    const { items, automation, updatedAt } = row ?? { items: [], automation: null, updatedAt: 0 };
    return { row: { items: older ? items.map((it) => (it === older ? item : it)) : [...items, item], automation, updatedAt }, item };
  }

  function alreadySending(req: QueueSendRequest): QueueSendAnswer | null {
    const entry = underWay(req.sessionId, req.itemId);
    if (!entry) return null;
    const updatedAt = deps.readQueue(req.sessionId)?.updatedAt ?? 0;
    return { state: 'sending', change: { sessionId: req.sessionId, itemId: req.itemId, send: entry.mark, updatedAt, prevUpdatedAt: updatedAt } };
  }

  /** A step with neither text nor a photo: nothing to type, so the item moves on as if it had been taken. */
  function skipEmpty(req: QueueSendRequest, row: QueueRow, item: QueueItem): QueueSendAnswer {
    const next = afterSend(item, { kind: 'taken', at: now() });
    const items = next ? row.items.map((it) => (it === item ? next : it)) : row.items.filter((it) => it !== item);
    const saved = deps.writeQueue(req.sessionId, items, row.automation);
    deps.tellQueue(req.sessionId, saved);
    return { state: 'sending', change: { sessionId: req.sessionId, itemId: item.id, send: null, updatedAt: saved.updatedAt, prevUpdatedAt: row.updatedAt } };
  }

  async function send(req: QueueSendRequest): Promise<QueueSendAnswer> {
    const again = alreadySending(req);
    if (again) return again;
    const first = find(req);
    if ('state' in first) return first;
    const problem = await deps.submitter.inTheWay({ terminalId: req.terminalId, behind: req.behind });
    if (problem) return { state: 'in-the-way', why: problem };

    // Looking at the screen took a moment: another window may have asked, or changed the queue.
    const meanwhile = alreadySending(req);
    if (meanwhile) return meanwhile;
    const found = find(req);
    if ('state' in found) return found;
    if (!deps.submitter.hasRoom(req.terminalId)) return { state: 'busy' };
    const { row, item } = found;
    const step = getActiveStep(item);
    const text = queuedPromptText(typeof step.text === 'string' ? step.text : '');
    const images = step.images ?? [];
    if (text.trim() === '' && images.length === 0) return skipEmpty(req, row, item);
    if (text.length > MAX_QUEUED_TEXT) return { state: 'too-large', what: 'text' };
    if (images.length > MAX_QUEUE_IMAGES) return { state: 'too-large', what: 'photos' };
    const paths = images.length > 0 ? deps.saveImages(images) : [];
    if (paths.some((path) => path === null)) {
      const end: End = { kind: 'marked', at: now(), mark: { id: newId(), state: 'photo', at: now() } };
      const saved = afterSend(item, end) as QueueItem;
      const written = deps.writeQueue(req.sessionId, row.items.map((it) => (it === item ? saved : it)), row.automation);
      deps.tellQueue(req.sessionId, written);
      log.warn('queue', `A photo of a queued prompt for ${req.sessionId.slice(0, 8)} couldn't be saved; nothing was typed`);
      return { state: 'photo', change: { sessionId: req.sessionId, itemId: item.id, send: end.mark, updatedAt: written.updatedAt, prevUpdatedAt: row.updatedAt } };
    }
    if (req.claim?.() === false) return { state: 'held' };

    const entry: Active = {
      sessionId: req.sessionId,
      cursor: cursorOf(item),
      mark: { id: newId(), state: 'sending', at: now() },
      before: item.send?.state === 'sending' ? undefined : item.send,
      cancelled: false,
    };
    active.set(entry.mark.id, entry);
    let change: QueueItemChange;
    try {
      change = mark(req.sessionId, row, item, entry.mark, !!req.item);
    } catch (err: unknown) {
      active.delete(entry.mark.id);
      throw err;
    }
    const mayDrive = (sessionId: string): boolean => !entry.cancelled && req.mayDrive?.(sessionId) !== false;
    void deps.submitter.submit({
      sessionId: req.sessionId, terminalId: req.terminalId, text, imagePaths: paths as string[], mode: 'now', enter: req.enter, mayDrive,
      ...(req.behind ? { behind: req.behind } : {}),
    }).catch((err: unknown): PromptResult => {
      log.error('queue', `Sending a queued prompt to ${req.sessionId.slice(0, 8)} failed: ${err instanceof Error ? err.message : String(err)}`);
      // Typed as far as anyone knows: it must not go out twice.
      return { outcome: 'failed', typed: true };
    }).then((result) => {
      const end = endOf(result, entry, now());
      finish(entry, end);
      if (end.kind === 'taken' && req.enter) deps.recordSent(currentId(req.sessionId), text, end.at);
      if (end.kind === 'marked') log.info('queue', `A queued prompt for ${req.sessionId.slice(0, 8)} wasn't taken${end.mark.why ? ` (${end.mark.why})` : ''}`);
    }).catch((err: unknown) => {
      log.error('queue', `Settling a queued prompt for ${req.sessionId.slice(0, 8)} failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    return { state: 'sending', change };
  }

  /** An item whose send nobody followed to its end: marked like one that wasn't taken, so a loop waits for its next time. */
  function cutOff(item: QueueItem, send: QueueItemSend): QueueItem {
    const at = now();
    return afterSend(item, { kind: 'marked', at, mark: cutOffMark(send, at) }) as QueueItem;
  }

  function heal(sessionId: string, items: readonly unknown[], current: boolean): { items: unknown[]; changed: boolean } {
    let changed = false;
    const here = new Set<string>();
    const out: unknown[] = [];
    for (const entry of items) {
      const item = asItem(entry);
      if (!item) {
        out.push(entry);
        continue;
      }
      const going = underWay(sessionId, item.id);
      if (going && going.cursor.createdAt === item.createdAt) {
        here.add(going.mark.id);
        if (item.send?.id !== going.mark.id) changed = true;
        out.push(item.send?.id === going.mark.id ? entry : withPatch(item, { send: going.mark }));
        continue;
      }
      const marked = item.send?.state === 'sending' ? item.send : null;
      // A list built before the send ended still has the item where it was; one built after it is the person's own.
      const ended = marked
        ? finished.get(marked.id) ?? null
        : current ? null : [...finished.values()].reverse().find((f) => sameCursor(f.cursor, cursorOf(item)) && sameSession(f.sessionId, sessionId)) ?? null;
      if (!marked && (!ended || ended.end.kind === 'left' || item.send?.id === ended.sendId)) {
        out.push(entry);
        continue;
      }
      changed = true;
      const next = ended ? afterSend(item, ended.end) : cutOff(item, marked!);
      if (next) out.push(next);
    }
    // Built on the newest version and without an item being sent: the person took it out.
    if (current) {
      for (const entry of active.values()) {
        if (!here.has(entry.mark.id) && sameSession(entry.sessionId, sessionId)) entry.cancelled = true;
      }
    }
    return { items: changed ? out : [...items], changed };
  }

  function takenAfterAll(sessionId: string, prompt: string): boolean {
    const row = deps.readQueue(sessionId);
    const isIt = (item: QueueItem): boolean => {
      const { text, images } = getActiveStep(item);
      return (text ?? '').trim() === '' ? (images?.length ?? 0) > 0 && namesPhoto(prompt) : samePrompt(text, prompt);
    };
    const item = row?.items.map(asItem).find((it) => it?.send?.state === 'not-taken' && isIt(it));
    if (!row || !item) return false;
    const next = afterSend(item, { kind: 'taken', at: now() });
    const items = next ? row.items.map((it) => (it === item ? next : it)) : row.items.filter((it) => it !== item);
    deps.tellQueue(sessionId, deps.writeQueue(sessionId, items, row.automation));
    deps.recordSent(sessionId, getActiveStep(item).text, now());
    return true;
  }

  function sweep(rows: readonly { sessionId: string; items: unknown[]; automation: unknown | null }[]): void {
    for (const row of rows) {
      const items = row.items.map((entry) => {
        const item = asItem(entry);
        return item?.send && isSending(item) ? cutOff(item, item.send) : entry;
      });
      if (items.some((entry, i) => entry !== row.items[i])) deps.writeQueue(row.sessionId, items, row.automation);
    }
  }

  return { send, heal, sweep, takenAfterAll, isSending: (sessionId, itemId) => underWay(sessionId, itemId) !== null };
}
