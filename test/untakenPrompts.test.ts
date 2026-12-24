// test/untakenPrompts.test.ts — a chat message the agent didn't take ends up first in the queue (Dec 24 2026).
import Database from 'better-sqlite3';
import { beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { createUntakenPrompts, sqliteSentMessageStore, type SentMessage, type SentMessageStore, type UntakenPromptsDeps } from '../server/untakenPrompts.js';
import type { QueueRow, QueueSendAnswer } from '../server/queueItemSend.js';
import type { PromptResult } from '../server/promptSubmit.js';
import type { QueueItem } from '../src/types/queue.js';

const S = 's1';
const KEY = 'phone-abc';
const PHOTO = { name: 'queue-img-1-a.png', dataUrl: 'data:image/png;base64,QUJD' };

let queues: Map<string, QueueRow>;
let moved: Map<string, string | null>;
let asked: boolean;
let clock: number;
let told: string[];
let photos: Record<string, typeof PHOTO>;
let sent: Array<[string, number]>;
let answer: QueueSendAnswer;
let store: SentMessageStore;
let waits: Array<() => void>;

const message = (extra: Partial<SentMessage> = {}): SentMessage => ({ key: KEY, sessionId: S, text: 'fix the login', images: [], at: 1, ...extra });
const items = (id = S): QueueItem[] => (queues.get(id)?.items ?? []) as QueueItem[];
const brief = (id = S) => items(id).map((i) => `${i.position}:${i.text}${i.send ? `:${i.send.state}:${i.send.why ?? ''}` : ''}`);
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

function untaken(over: Partial<UntakenPromptsDeps> = {}) {
  return createUntakenPrompts({
    store: () => store,
    resolveSessionId: (id) => (moved.has(id) ? moved.get(id)! : id),
    readQueue: (id) => queues.get(id) ?? null,
    writeQueue: (id, list, automation) => {
      const row = { items: list, automation, updatedAt: (queues.get(id)?.updatedAt ?? 0) + 1 };
      queues.set(id, row);
      return row;
    },
    tellQueue: (id) => { told.push(id); },
    readImage: (id) => photos[id] ?? null,
    isAsked: () => asked,
    sendItem: async (id, itemId) => { sent.push([id, itemId]); return answer; },
    now: () => clock,
    wait: () => new Promise((resolve) => { waits.push(resolve); }),
    ...over,
  });
}

const QUESTION: PromptResult = { outcome: 'gave-up', typed: true, why: 'question' };

beforeEach(() => {
  queues = new Map();
  moved = new Map();
  asked = false;
  clock = 5_000;
  told = [];
  photos = { 'queue-img-1-a.png': PHOTO };
  sent = [];
  waits = [];
  answer = { state: 'sending', change: { sessionId: S, itemId: 5_000, send: null, updatedAt: 9, prevUpdatedAt: 8 } };
  store = sqliteSentMessageStore(new Database(':memory:'));
});

describe('a message is written down until its send ends', () => {
  it('is forgotten once the agent took it, and the queue is left alone', () => {
    const u = untaken();
    u.accepted(message());
    expect(store.all()).toEqual([message()]);
    expect(u.ended(KEY, { outcome: 'submitted', typed: true })).toBe(false);
    expect(store.all()).toEqual([]);
    expect(items()).toEqual([]);
  });

  it('goes first in the queue when it was not taken, with its photos and why', () => {
    queues.set(S, { items: [{ id: 9_000, text: 'second', position: 1 }, { id: 8_000, text: 'first', position: 0 }], automation: { autoSend: true }, updatedAt: 3 });
    const u = untaken();
    u.accepted(message({ images: ['queue-img-1-a.png'] }));
    expect(u.ended(KEY, { outcome: 'gave-up', typed: true, why: 'in-box' })).toBe(true);
    expect(brief()).toEqual(['0:fix the login:not-taken:in-box', '1:first', '2:second']);
    expect(items()[0]).toMatchObject({ id: 9_001, sessionId: S, type: 'once', images: [PHOTO], send: { id: KEY, at: 5_000 } });
    expect(queues.get(S)!.automation).toEqual({ autoSend: true });
    expect(told).toEqual([S]);
    expect(store.all()).toEqual([]);
  });

  it('says why in every case', () => {
    const ends: Array<[PromptResult, string]> = [
      [{ outcome: 'gave-up', typed: true }, ''],
      [{ outcome: 'gave-up', typed: true, why: 'not-shown' }, 'not-shown'],
      [{ outcome: 'unknown-command', typed: true }, 'unknown-command'],
      [{ outcome: 'failed', typed: true }, 'terminal'],
      [{ outcome: 'failed', typed: false }, 'not-typed'],
      [{ outcome: 'stopped', typed: false }, 'not-typed'],
      [{ outcome: 'stopped', typed: false, why: 'no-agent' }, 'terminal'],
      [{ outcome: 'stopped', typed: false, why: 'question' }, 'question'],
    ];
    for (const [result, why] of ends) {
      queues.clear();
      const u = untaken();
      u.accepted(message());
      u.ended(KEY, result);
      expect(brief()).toEqual([`0:fix the login:not-taken:${why}`]);
    }
  });

  it('names a photo whose file is gone', () => {
    const u = untaken();
    u.accepted(message({ images: ['queue-img-1-a.png', 'queue-img-2-b.png'] }));
    u.ended(KEY, { outcome: 'gave-up', typed: true, why: 'in-box' });
    expect(brief()).toEqual(['0:fix the login:not-taken:photo-gone']);
    expect(items()[0].images).toEqual([PHOTO]);
  });

  it('follows the session to its new id, and is let go when the session is gone', () => {
    moved.set(S, 's2');
    const u = untaken();
    u.accepted(message());
    expect(u.ended(KEY, { outcome: 'gave-up', typed: true })).toBe(true);
    expect(brief('s2')).toEqual(['0:fix the login:not-taken:']);
    moved.set(S, null);
    u.accepted(message({ key: 'phone-def' }));
    expect(u.ended('phone-def', { outcome: 'gave-up', typed: true })).toBe(false);
    expect(store.all()).toEqual([]);
  });

  it('knows nothing of a prompt it was not told of', () => {
    expect(untaken().ended('phone-other', { outcome: 'gave-up', typed: true })).toBe(false);
    expect(items()).toEqual([]);
  });

  it('still queues it when the disk refuses to keep it', () => {
    const u = untaken({ store: () => { throw new Error('disk full'); } });
    u.accepted(message());
    expect(u.ended(KEY, { outcome: 'gave-up', typed: true })).toBe(true);
    expect(brief()).toHaveLength(1);
  });

  it('stays on the disk while the queue can not be stored, and goes in when it can', async () => {
    let full = true;
    const u = untaken({ writeQueue: (id, list, automation) => {
      if (full) throw new Error('disk full');
      const row = { items: list, automation, updatedAt: 1 };
      queues.set(id, row);
      return row;
    } });
    u.accepted(message());
    expect(u.ended(KEY, { outcome: 'gave-up', typed: true, why: 'in-box' })).toBe(true);
    expect(store.all()).toEqual([message()]);
    full = false;
    waits.shift()!();
    await flush();
    expect(brief()).toEqual(['0:fix the login:not-taken:in-box']);
    expect(store.all()).toEqual([]);
  });
});

describe('a restart', () => {
  it('puts what it cut off first in the queue, once, also before the session is back', () => {
    store.put(message());
    store.put(message({ key: 'phone-2', sessionId: 'later', text: 'other', at: 2 }));
    untaken().sweep();
    expect(brief()).toEqual(['0:fix the login:not-taken:restarted']);
    expect(brief('later')).toEqual(['0:other:not-taken:restarted']);
    expect(store.all()).toEqual([]);
    store.put(message());
    untaken().sweep();
    expect(brief()).toHaveLength(1);
  });
});

describe('a restart that meets a message it can not queue', () => {
  it('still brings back the others, and keeps that one', () => {
    store.put(message({ sessionId: 'bad' }));
    store.put(message({ key: 'phone-2', text: 'other', at: 2 }));
    const read = (id: string) => { if (id === 'bad') throw new Error('broken row'); return queues.get(id) ?? null; };
    untaken({ readQueue: read }).sweep();
    expect(brief()).toEqual(['0:other:not-taken:restarted']);
    expect(store.all().map((m) => m.sessionId)).toEqual(['bad']);
  });
});

describe('a message that met a question', () => {
  it('goes out by itself once the question is answered', async () => {
    const u = untaken();
    u.accepted(message());
    asked = true;
    u.ended(KEY, QUESTION);
    u.look(S);
    await flush();
    expect(waits).toHaveLength(0);
    asked = false;
    u.look('another');
    expect(waits).toHaveLength(0);
    u.look(S);
    u.look(S);
    expect(waits).toHaveLength(1);
    expect(sent).toEqual([]);
    waits[0]();
    await flush();
    expect(sent).toEqual([[S, 5_000]]);
    u.look(S);
    expect(waits).toHaveLength(1);
  });

  it('counts a dialog the hooks reported while it was being typed', async () => {
    const u = untaken();
    u.accepted(message());
    asked = true;
    u.ended(KEY, { outcome: 'stopped', typed: false });
    expect(brief()).toEqual(['0:fix the login:not-taken:question']);
    asked = false;
    u.look(S);
    expect(waits).toHaveLength(1);
  });

  it('does not go out twice when the agent took it by itself, or a person changed it', async () => {
    const u = untaken();
    u.accepted(message());
    u.ended(KEY, QUESTION);
    u.look(S);
    queues.set(S, { items: [], automation: null, updatedAt: 9 });
    waits[0]();
    await flush();
    expect(sent).toEqual([]);

    u.accepted(message());
    u.ended(KEY, QUESTION);
    u.look(S);
    const [mine] = items();
    queues.set(S, { items: [{ ...mine, text: 'other words', send: undefined }], automation: null, updatedAt: 9 });
    waits[1]();
    await flush();
    expect(sent).toEqual([]);
  });

  it('waits again when another question follows', async () => {
    const u = untaken();
    u.accepted(message());
    u.ended(KEY, QUESTION);
    u.look(S);
    asked = true;
    waits[0]();
    await flush();
    expect(sent).toEqual([]);
    asked = false;
    u.look(S);
    answer = { state: 'in-the-way', why: 'question' };
    waits[1]();
    await flush();
    expect(sent).toHaveLength(1);
    u.look(S);
    answer = { state: 'busy' };
    waits[2]();
    await flush();
    expect(sent).toHaveLength(2);
    // Anything else is a person's to decide: it stays in the queue, marked.
    u.look(S);
    expect(waits).toHaveLength(3);
    expect(brief()).toEqual(['0:fix the login:not-taken:question']);
  });
});
