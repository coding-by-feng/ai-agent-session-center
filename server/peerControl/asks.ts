/**
 * Peer Control R2, "ask" (Dec 10 2026, docs/feature/server/peer-control.md): a paired computer's central asks one of
 * THIS computer's shared sessions a question, and later asks how far it got.
 *
 * The ask is typed by this computer's own prompt route (promptRouter.ts) as a central's prompt, so the same rails hold
 * (the write gate, no typing into a dialog, hands-off, a person driving, Esc). Its key is the prompt route's request key
 * too, which is what makes it go out once: a repeat replays the first answer instead of typing again.
 *
 *   queued ─► delivered (the CLI took it) ─► answered (the session's first answer after it)
 *                                        └─► superseded (someone prompted it again before it answered)
 *          └─► stopped / failed (the prompt route's outcome, or the session stopped being shared)
 *
 * Records live in memory: an ask outlives no restart, and the caller then hears that its record is gone.
 */
import type { Session } from '../../src/types/index.js';

export const ASK_TEXT_MAX = 4_000;
/** The caller's key: the prompt route's key shape, short enough to carry the computer's prefix. */
export const ASK_KEY_RE = /^[A-Za-z0-9._:-]{8,40}$/;
export const ASKS_MAX = 200;
export const ASK_TTL_MS = 24 * 60 * 60 * 1_000;
/** A prompt recorded this long before the ask was opened still counts as its own (clocks of one process; slack only). */
const ANCHOR_SLACK_MS = 2_000;

export const ASK_STATES = ['queued', 'delivered', 'answered', 'superseded', 'stopped', 'failed'] as const;
export type AskState = (typeof ASK_STATES)[number];

export interface AskRecord {
  key: string;
  computerId: string;
  sessionId: string;
  text: string;
  createdAt: number;
}

export interface AskProgress {
  state: AskState;
  /** When the session's CLI took it (its prompt entry), when known. */
  deliveredAt: number | null;
  answer: { text: string; at: number } | null;
  /** Why it stopped: the prompt route's state, or `not-shared`. */
  why: string | null;
}

/** The prompt route's states (promptRouter GET /sessions/:id/prompt/:key), or null when it has no such key. */
export type PromptState = 'pending' | 'submitted' | 'unconfirmed' | 'unknown-command' | 'stopped' | 'gave-up' | 'failed' | null;

/** The prompt route's key for an ask: one computer's keys never collide with another's or a central's. */
export function promptKeyOf(computerId: string, key: string): string {
  return `peer.${computerId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}.${key}`;
}

const cut = (text: string): string => (text.length > ASK_TEXT_MAX ? `${text.slice(0, ASK_TEXT_MAX - 1)}…` : text);
const same = (a: string, b: string): boolean => a.trim() === b.trim();

/**
 * How far one ask got. Pure. `session` is null when it is gone or no longer shared. Its own prompt is the first entry
 * of the session's prompt history with the ask's text, from the ask's opening on; the answer is the first answer
 * after that, unless another prompt came first.
 */
export function askProgress(rec: AskRecord, session: Session | null, prompt: PromptState): AskProgress {
  const none = { deliveredAt: null, answer: null };
  if (session === null) return { state: 'stopped', ...none, why: 'not-shared' };
  if (prompt === 'stopped') return { state: 'stopped', ...none, why: 'stopped' };
  if (prompt === 'failed' || prompt === 'gave-up' || prompt === 'unknown-command') return { state: 'failed', ...none, why: prompt };
  if (prompt === null) return { state: 'failed', ...none, why: 'lost' };
  if (prompt === 'pending') return { state: 'queued', ...none, why: null };

  const prompts = session.promptHistory ?? [];
  const mine = prompts.find((p) => p.timestamp >= rec.createdAt - ANCHOR_SLACK_MS && same(p.text, rec.text));
  if (!mine) return { state: 'delivered', ...none, why: null };
  const answer = (session.responseLog ?? []).find((r) => r.timestamp > mine.timestamp) ?? null;
  const next = prompts.find((p) => p.timestamp > mine.timestamp && p !== mine) ?? null;
  if (next && (!answer || next.timestamp < answer.timestamp)) {
    return { state: 'superseded', deliveredAt: mine.timestamp, answer: null, why: null };
  }
  if (!answer) return { state: 'delivered', deliveredAt: mine.timestamp, answer: null, why: null };
  return { state: 'answered', deliveredAt: mine.timestamp, answer: { text: cut(answer.text), at: answer.timestamp }, why: null };
}

export type AskOpen = { kind: 'new' | 'repeat'; record: AskRecord } | { kind: 'key-reused' };

export interface AskBook {
  /** Open an ask, or find the one this key already opened (a repeat); the same key for another ask is refused. */
  open(rec: AskRecord, now?: number): AskOpen;
  get(computerId: string, key: string, now?: number): AskRecord | null;
  /** The ask was refused before anything was typed: forget it, so a retry with the same key may send. */
  drop(computerId: string, key: string): void;
}

export function createAskBook(opts: { max?: number; ttlMs?: number } = {}): AskBook {
  const max = opts.max ?? ASKS_MAX;
  const ttl = opts.ttlMs ?? ASK_TTL_MS;
  const book = new Map<string, AskRecord>();
  const id = (computerId: string, key: string): string => `${computerId}\u0000${key}`;
  const sweep = (now: number): void => {
    for (const [k, r] of book) if (now - r.createdAt > ttl) book.delete(k);
    while (book.size > max) {
      const oldest = book.keys().next().value;
      if (oldest === undefined) break;
      book.delete(oldest);
    }
  };
  return {
    open(rec, now = rec.createdAt) {
      sweep(now);
      const found = book.get(id(rec.computerId, rec.key));
      if (found) return found.sessionId === rec.sessionId && same(found.text, rec.text) ? { kind: 'repeat', record: found } : { kind: 'key-reused' };
      const record = { ...rec };
      book.set(id(rec.computerId, rec.key), record);
      sweep(now);
      return { kind: 'new', record };
    },
    get(computerId, key, now = Date.now()) {
      sweep(now);
      return book.get(id(computerId, key)) ?? null;
    },
    drop(computerId, key) {
      book.delete(id(computerId, key));
    },
  };
}
