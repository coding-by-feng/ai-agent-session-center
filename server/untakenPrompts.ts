/**
 * @module untakenPrompts
 * A message sent from the chat that the agent didn't take goes to the session's queue (Dec 24 2026).
 *
 * The phone's message box empties once the Mac has the message (202, promptRouter.ts). From then on it must not get lost:
 * not when a question is open in the terminal, when the agent stops, when the phone leaves the chat, or when AASC
 * restarts. So the Mac writes it down first and forgets it when the agent took it. Any other end puts it first in the
 * session's queue, marked `not-taken` with the reason, and a person sends it again or removes it.
 *
 * One that met a question is the exception: the person already said "send", so it goes out by itself once the question
 * is answered. The agent may take it on its own then (Claude keeps a message it asked about), so the Mac gives it a
 * moment first; that hook takes it out of the queue (queueItemSend.ts `takenAfterAll`).
 */
import type Database from 'better-sqlite3';
import type { QueueImageAttachment, QueueItem, QueueSendWhy } from '../src/types/queue.js';
import log from './logger.js';
import type { PromptResult } from './promptSubmit.js';
import type { QueueRow, QueueSendAnswer } from './queueItemSend.js';

/** A message as the phone sent it. */
export interface SentMessage {
  /** Its request key: the mark on the queued item carries it, so a chat knows its own. */
  key: string;
  sessionId: string;
  text: string;
  /** The ids of its photos on this Mac (queueImages.ts). */
  images: readonly string[];
  at: number;
}

export interface SentMessageStore {
  put(message: SentMessage): void;
  remove(key: string): void;
  all(): SentMessage[];
}

export interface UntakenPromptsDeps {
  store(): SentMessageStore;
  /** The id a session goes by now, or null when it is gone. */
  resolveSessionId(sessionId: string): string | null;
  readQueue(sessionId: string): QueueRow | null;
  writeQueue(sessionId: string, items: unknown[], automation: unknown | null): QueueRow;
  tellQueue(sessionId: string, row: QueueRow): void;
  /** An uploaded photo as the queue keeps one, or null once its file is gone. */
  readImage(id: string): QueueImageAttachment | null;
  /** Is a question open in the session's terminal? */
  isAsked(sessionId: string): boolean;
  /** Send an item of the queue, as its Send button does. */
  sendItem(sessionId: string, itemId: number): Promise<QueueSendAnswer>;
  now?(): number;
  wait?(ms: number): Promise<void>;
}

export interface UntakenPrompts {
  /** The Mac has this message now. */
  accepted(message: SentMessage): void;
  /** Its send ended. True: the agent didn't take it, and it is in the queue. */
  ended(key: string, result: PromptResult): boolean;
  /** A session moved on: a hook came, or a question opened or closed. */
  look(sessionId: string): void;
  /** At startup: the messages a restart cut off. */
  sweep(): void;
}

/** After the question is gone, how long the agent has to take the message by itself. */
export const AFTER_ANSWER_MS = 3_000;
/** A message the queue couldn't take (the database is locked, the disk full) is tried again after these waits. */
export const QUEUE_AGAIN_MS: readonly number[] = [1_000, 5_000, 15_000, 60_000];

interface Row { key: string; session_id: string; text: string; images: string; at: number }

/** The photos of a stored message; none when the row can't be read, so its text still comes back. */
function idsIn(images: string): string[] {
  try {
    const ids: unknown = JSON.parse(images);
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** On disk, so a restart can't lose a message the phone no longer has. */
export function sqliteSentMessageStore(db: Database.Database): SentMessageStore {
  db.exec(`CREATE TABLE IF NOT EXISTS sent_messages (
    key TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    images TEXT NOT NULL,
    at INTEGER NOT NULL
  )`);
  const put = db.prepare('INSERT OR REPLACE INTO sent_messages (key, session_id, text, images, at) VALUES (?, ?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM sent_messages WHERE key = ?');
  const all = db.prepare('SELECT * FROM sent_messages ORDER BY at');
  return {
    put: (m) => { put.run(m.key, m.sessionId, m.text, JSON.stringify(m.images), m.at); },
    remove: (key) => { remove.run(key); },
    all: () => (all.all() as Row[]).map((r) => ({ key: r.key, sessionId: r.session_id, text: r.text, images: idsIn(r.images), at: r.at })),
  };
}

const isTaken = (result: PromptResult): boolean => result.outcome === 'submitted' || result.outcome === 'unconfirmed';

function whyOf(result: PromptResult, asked: boolean): QueueSendWhy | undefined {
  if (result.outcome === 'unknown-command') return 'unknown-command';
  if (result.why === 'question' || (result.outcome === 'stopped' && !result.why && asked)) return 'question';
  if (result.why === 'no-agent' || (result.outcome === 'failed' && result.typed)) return 'terminal';
  return result.typed ? result.why : 'not-typed';
}

const numberOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const isItem = (entry: unknown): entry is QueueItem => typeof entry === 'object' && entry !== null;

export function createUntakenPrompts(deps: UntakenPromptsDeps): UntakenPrompts {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); }));
  /** Being sent now, by key. */
  const underWay = new Map<string, SentMessage>();
  /** Queued because a question was open, by key: they go out once it is answered. */
  const afterAnswer = new Map<string, { sessionId: string; itemId: number }>();

  const onDisk = (what: string, act: (store: SentMessageStore) => void): void => {
    try {
      act(deps.store());
    } catch (err: unknown) {
      log.error('prompt', `${what} a sent message failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** Put the message first in this session's queue. */
  function queueFirst(sessionId: string, message: SentMessage, why: QueueSendWhy | undefined): { sessionId: string; itemId: number } {
    const row = deps.readQueue(sessionId) ?? { items: [], automation: null, updatedAt: 0 };
    const there = row.items.filter(isItem).find((it) => it.send?.id === message.key);
    if (there) return { sessionId, itemId: there.id };
    const images = message.images.map((id) => deps.readImage(id));
    const kept = images.filter((image) => image !== null);
    const item: QueueItem = {
      id: Math.max(now(), ...row.items.filter(isItem).map((it) => numberOf(it.id) + 1)),
      sessionId, text: message.text, position: 0, createdAt: now(), type: 'once', nextFireAt: 0,
      ...(kept.length > 0 ? { images: kept } : {}),
      send: { id: message.key, state: 'not-taken', at: now(), ...(kept.length < images.length ? { why: 'photo-gone' } : why ? { why } : {}) },
    };
    const rest = [...row.items].sort((a, b) => numberOf((a as QueueItem)?.position) - numberOf((b as QueueItem)?.position));
    const items = [item, ...rest].map((entry, position) => (isItem(entry) ? { ...entry, position } : entry));
    deps.tellQueue(sessionId, deps.writeQueue(sessionId, items, row.automation));
    return { sessionId, itemId: item.id };
  }

  /**
   * Into the queue, and only then off the disk. While the queue can't take it, it stays there and is tried again; the
   * next start of AASC finds what is left. False: its session is gone.
   */
  function moveToQueue(message: SentMessage, why: QueueSendWhy | undefined, outcome: string, tries = 0): boolean {
    try {
      const sessionId = deps.resolveSessionId(message.sessionId);
      const place = sessionId ? queueFirst(sessionId, message, why) : null;
      if (place && why === 'question') afterAnswer.set(message.key, place);
      log.info('prompt', `A message for ${message.sessionId.slice(0, 8)} wasn't taken (${why ?? outcome}): ${place ? 'first in its queue' : 'its session is gone'}`);
      onDisk('Forgetting', (store) => store.remove(message.key));
      return place !== null;
    } catch (err: unknown) {
      log.error('prompt', `Queueing a message for ${message.sessionId.slice(0, 8)} failed: ${err instanceof Error ? err.message : String(err)}`);
      const again = QUEUE_AGAIN_MS[tries];
      if (again !== undefined) void wait(again).then(() => moveToQueue(message, why, outcome, tries + 1));
      return true;
    }
  }

  function ended(key: string, result: PromptResult): boolean {
    const message = underWay.get(key);
    if (!message) return false;
    underWay.delete(key);
    if (!isTaken(result)) {
      const why = whyOf(result, deps.isAsked(message.sessionId));
      return moveToQueue(message, why, result.outcome);
    }
    onDisk('Forgetting', (store) => store.remove(key));
    return false;
  }

  /** Its item, while nobody changed, sent or removed it. */
  function stillWaiting(key: string, place: { sessionId: string; itemId: number }): string | null {
    const sessionId = deps.resolveSessionId(place.sessionId);
    const item = sessionId ? deps.readQueue(sessionId)?.items.filter(isItem).find((it) => it.id === place.itemId) : undefined;
    return item?.send?.id === key ? sessionId : null;
  }

  async function sendAfterAnswer(key: string, place: { sessionId: string; itemId: number }): Promise<void> {
    await wait(AFTER_ANSWER_MS);
    const sessionId = stillWaiting(key, place);
    if (!sessionId) return;
    if (deps.isAsked(sessionId)) {
      afterAnswer.set(key, place);
      return;
    }
    const answer = await deps.sendItem(sessionId, place.itemId);
    if (answer.state === 'in-the-way' && answer.why === 'question') afterAnswer.set(key, place);
    else log.info('prompt', `The message that waited for an answer in ${sessionId.slice(0, 8)}: ${answer.state}`);
  }

  return {
    accepted(message) {
      underWay.set(message.key, message);
      onDisk('Keeping', (store) => store.put(message));
    },
    ended,
    look(sessionId) {
      if (afterAnswer.size === 0 || deps.isAsked(sessionId)) return;
      for (const [key, place] of [...afterAnswer]) {
        if (place.sessionId !== sessionId && deps.resolveSessionId(place.sessionId) !== sessionId) continue;
        afterAnswer.delete(key);
        sendAfterAnswer(key, place).catch((err: unknown) => {
          log.error('prompt', `Sending a message after its question failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    },
    sweep() {
      onDisk('Finding', (store) => {
        for (const message of store.all()) {
          // Its session may only come back later: its queue is stored under the id either way.
          onDisk('Queueing', () => {
            queueFirst(deps.resolveSessionId(message.sessionId) ?? message.sessionId, message, 'restarted');
            store.remove(message.key);
          });
        }
      });
    },
  };
}
