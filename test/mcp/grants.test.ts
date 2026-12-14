// test/mcp/grants.test.ts — "Always allow" (Dec 4 2026, server/mcp/grants.ts): the standing grant store and the
// card answer that saves one.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerCard, createGrantStore, grantableRisk } from '../../server/mcp/grants.js';
import { createConfirmBook } from '../../server/mcp/confirm.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aasc-grants-'));
  file = join(dir, 'central-grants.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the grant store', () => {
  it('saves a grant per central and tool, across a new store (a restart)', () => {
    const store = createGrantStore({ file: () => file, now: () => 1000 });
    expect(store.add({ centralId: 'c1', tool: 'session_close', risk: 'destructive', centralName: 'Global' })).toBe(true);
    expect(store.has('c1', 'session_close')).toBe(true);
    expect(store.has('c1', 'session_kill')).toBe(false);
    expect(store.has('c2', 'session_close')).toBe(false);
    const again = createGrantStore({ file: () => file });
    expect(again.list()).toEqual([{ centralId: 'c1', tool: 'session_close', centralName: 'Global', grantedAt: 1000 }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('never grants an outward tool', () => {
    const store = createGrantStore({ file: () => file });
    expect(grantableRisk('outward')).toBe(false);
    expect(store.add({ centralId: 'c1', tool: 'cloud_publish', risk: 'outward' })).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it('removes a grant, so the central asks again', () => {
    const store = createGrantStore({ file: () => file });
    store.add({ centralId: 'c1', tool: 'session_close', risk: 'destructive' });
    expect(store.remove('c1', 'session_close')).toBe(true);
    expect(store.remove('c1', 'session_close')).toBe(false);
    expect(createGrantStore({ file: () => file }).has('c1', 'session_close')).toBe(false);
  });

  it('ignores a malformed file and malformed rows', () => {
    writeFileSync(file, '{ not json');
    expect(createGrantStore({ file: () => file }).list()).toEqual([]);
    writeFileSync(file, JSON.stringify({ grants: [{ centralId: '', tool: 'x', grantedAt: 1 }, { centralId: 'c', tool: 't', grantedAt: 2 }] }));
    expect(createGrantStore({ file: () => file }).list()).toEqual([{ centralId: 'c', tool: 't', centralName: null, grantedAt: 2 }]);
  });
});

describe('answerCard', () => {
  const open = (book: ReturnType<typeof createConfirmBook>, risk: 'destructive' | 'outward') =>
    book.open({ centralId: 'c1', tool: risk === 'outward' ? 'cloud_publish' : 'session_close', risk, args: {}, summary: 'close it' });

  it('always = allow this card + save the grant', () => {
    const book = createConfirmBook();
    const store = createGrantStore({ file: () => file });
    const card = open(book, 'destructive');
    const result = answerCard(book, store, card.cardId, 'always', 'mac', () => 'Global');
    expect(typeof result === 'object' && result.state).toBe('allowed');
    expect(store.list()).toMatchObject([{ centralId: 'c1', tool: 'session_close', centralName: 'Global' }]);
    book.close();
  });

  it('allow once and deny save nothing', () => {
    const book = createConfirmBook();
    const store = createGrantStore({ file: () => file });
    answerCard(book, store, open(book, 'destructive').cardId, 'allow', 'mac', () => null);
    answerCard(book, store, open(book, 'destructive').cardId, 'deny', 'phone', () => null);
    expect(store.list()).toEqual([]);
    book.close();
  });

  it("refuses always on an outward tool's card and leaves it unanswered", () => {
    const book = createConfirmBook();
    const store = createGrantStore({ file: () => file });
    const card = open(book, 'outward');
    expect(answerCard(book, store, card.cardId, 'always', 'mac', () => null)).toBe('not-grantable');
    expect(book.pending().map((r) => r.cardId)).toContain(card.cardId);
    expect(store.list()).toEqual([]);
    expect(() => readFileSync(file)).toThrow();
    book.close();
  });
});
