// peerAsks.test.ts — Peer Control R2 (Dec 10 2026): the receiving computer's record of one ask, and how far it got.
import { describe, it, expect } from 'vitest';
import { askProgress, createAskBook, promptKeyOf, ASK_TEXT_MAX } from '../server/peerControl/asks.js';
import type { Session } from '../src/types/index.js';

const T0 = 1_000_000;
const session = (over: Partial<Session> = {}): Session =>
  ({ sessionId: 's1', status: 'waiting', promptHistory: [], responseLog: [], ...over }) as unknown as Session;
const rec = { key: 'k-12345678', computerId: 'c1', sessionId: 's1', text: 'How is the release going?', createdAt: T0 };

describe('askProgress', () => {
  it('queued while AASC is still typing it', () => {
    expect(askProgress(rec, session(), 'pending').state).toBe('queued');
  });

  it('delivered once the CLI took it, with no answer yet', () => {
    const s = session({ status: 'working', promptHistory: [{ text: rec.text, timestamp: T0 + 500 }] });
    expect(askProgress(rec, s, 'submitted')).toMatchObject({ state: 'delivered', deliveredAt: T0 + 500, answer: null });
  });

  it('answered by the first answer after its own prompt, never an older one', () => {
    const s = session({
      promptHistory: [{ text: 'earlier', timestamp: T0 - 9_000 }, { text: rec.text, timestamp: T0 + 500 }],
      responseLog: [{ text: 'old answer', timestamp: T0 - 8_000 }, { text: 'Release is at step 3 of 5.', timestamp: T0 + 9_000 }],
    });
    expect(askProgress(rec, s, 'submitted')).toMatchObject({ state: 'answered', answer: { text: 'Release is at step 3 of 5.', at: T0 + 9_000 } });
  });

  it('superseded when someone prompts the session again before it answered', () => {
    const s = session({
      promptHistory: [{ text: rec.text, timestamp: T0 + 500 }, { text: 'actually, stop', timestamp: T0 + 2_000 }],
      responseLog: [{ text: 'Stopped.', timestamp: T0 + 3_000 }],
    });
    expect(askProgress(rec, s, 'submitted').state).toBe('superseded');
  });

  it('stopped or failed as the prompt route says, with why', () => {
    expect(askProgress(rec, session(), 'stopped')).toMatchObject({ state: 'stopped', why: 'stopped' });
    expect(askProgress(rec, session(), 'failed').state).toBe('failed');
    expect(askProgress(rec, session(), 'gave-up').state).toBe('failed');
    expect(askProgress(rec, null, 'submitted')).toMatchObject({ state: 'stopped', why: 'not-shared' });
  });

  it('caps a long answer', () => {
    const s = session({ promptHistory: [{ text: rec.text, timestamp: T0 + 1 }], responseLog: [{ text: 'x'.repeat(9_000), timestamp: T0 + 2 }] });
    expect(askProgress(rec, s, 'submitted').answer?.text.length).toBe(ASK_TEXT_MAX);
  });
});

describe('createAskBook', () => {
  it('keeps one record per computer and key; a repeat with the same ask is the same record, a different one is refused', () => {
    const book = createAskBook();
    expect(book.open({ ...rec }).kind).toBe('new');
    expect(book.open({ ...rec, createdAt: T0 + 5 }).kind).toBe('repeat');
    expect(book.open({ ...rec, text: 'Something else' }).kind).toBe('key-reused');
    expect(book.open({ ...rec, computerId: 'c2' }).kind).toBe('new');
    expect(book.get('c1', rec.key, T0)?.createdAt).toBe(T0);
    expect(book.get('c3', rec.key, T0)).toBeNull();
  });

  it('forgets the oldest past its cap and anything a day old', () => {
    const book = createAskBook({ max: 2, ttlMs: 1_000 });
    book.open({ ...rec, key: 'k-aaaaaaaa' }, T0);
    book.open({ ...rec, key: 'k-bbbbbbbb' }, T0);
    book.open({ ...rec, key: 'k-cccccccc' }, T0);
    expect(book.get('c1', 'k-aaaaaaaa', T0)).toBeNull();
    expect(book.get('c1', 'k-cccccccc', T0 + 2_000)).toBeNull();
  });

  it('a prompt key is the computer and the ask key, in the prompt route\'s shape', () => {
    expect(promptKeyOf('c1d2e3f4-aaaa-bbbb', 'k-12345678')).toMatch(/^peer\.[A-Za-z0-9]{8}\.k-12345678$/);
  });
});
