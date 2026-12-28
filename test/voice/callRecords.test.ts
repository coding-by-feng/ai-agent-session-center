import { describe, it, expect } from 'vitest';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import type { AddressInfo } from 'node:net';
import { CALLS_MAX, KEEP_DAYS, callLinesOf, createCallRecords, moveCallRecords, type NewCallRecord } from '../../server/voice/callRecords.js';
import { createCallRecordsRouter } from '../../server/voice/callRecordsRouter.js';
import type { SqlDatabase } from '../../server/mcp/activity.js';

const DAY = 86_400_000;

function store(start = 1_000_000) {
  let t = start;
  const records = createCallRecords({ db: () => new DatabaseSync(':memory:') as unknown as SqlDatabase, now: () => t });
  return { records, at: (ms: number) => { t = ms; } };
}

const call = (id: string, over: Partial<NewCallRecord> = {}): NewCallRecord => ({
  id, sessionId: 's1', title: 'build-fix', isLocal: true, ownerKey: '', startedAt: 1_000, endedAt: 61_000, endReason: 'close_requested',
  lines: [{ role: 'you', text: 'how is the build' }, { role: 'aasc', text: 'tests pass' }], ...over,
});

describe('call records (Dec 15 2026)', () => {
  it('saves a call with its lines, lists newest first, marks reviewed and deletes', () => {
    const { records } = store();
    records.save(call('c1', { startedAt: 1_000 }));
    records.save(call('c2', { startedAt: 2_000, sessionId: null, title: 'AASC' }));
    expect(records.list().map((r) => r.id)).toEqual(['c2', 'c1']);
    expect(records.list({ sessionId: 's1' }).map((r) => r.id)).toEqual(['c1']);
    expect(records.list({ sessionId: null }).map((r) => r.id)).toEqual(['c2']);
    expect(records.get('c1')?.lines).toEqual([{ role: 'you', text: 'how is the build' }, { role: 'aasc', text: 'tests pass' }]);
    expect(records.markReviewed('c1')).toBe(true);
    expect(records.get('c1')?.reviewedAt).not.toBeNull();
    expect(records.remove('c1')).toBe(true);
    expect(records.get('c1')).toBeNull();
  });

  it('move with a session that gets a new id, and need no table to be there yet', () => {
    const db = new DatabaseSync(':memory:') as unknown as SqlDatabase;
    expect(() => moveCallRecords(db, 's1', 's2')).not.toThrow();
    const records = createCallRecords({ db: () => db, now: () => 1_000_000 });
    records.save(call('c1'));
    records.save(call('c2', { sessionId: 'other' }));
    moveCallRecords(db, 's1', 's2');
    expect(records.list({ sessionId: 's2' }).map((r) => r.id)).toEqual(['c1']);
    expect(records.list({ sessionId: 's1' })).toEqual([]);
    expect(records.list({ sessionId: 'other' }).map((r) => r.id)).toEqual(['c2']);
  });

  it('skips a call nobody spoke in, and keeps only the newest and the recent', () => {
    const { records, at } = store(KEEP_DAYS * DAY + 10_000);
    records.save(call('empty', { lines: [{ role: 'you', text: '  ' }] }));
    expect(records.list()).toEqual([]);
    records.save(call('old', { startedAt: 1 }));
    expect(records.get('old')).toBeNull();
    at(KEEP_DAYS * DAY);
    for (let i = 0; i < CALLS_MAX + 3; i += 1) records.save(call(`c${i}`, { startedAt: KEEP_DAYS * DAY - 1_000 + i }));
    expect(records.list()).toHaveLength(CALLS_MAX);
    expect(records.get('c0')).toBeNull();
  });

  it("orders the voice's lines and the central's replies as they were said", () => {
    const lines = callLinesOf(
      [{ role: 'user', text: 'start the release', startMs: 0 }, { role: 'assistant', text: 'asking it', startMs: 2_000 }],
      [{ at: 1_000 + 1_000, text: 'Release started' }],
      1_000,
    );
    expect(lines.map((l) => l.role)).toEqual(['you', 'central', 'aasc']);
  });
});

describe('the review routes', () => {
  async function serve(local: boolean, key = '', shared: (id: string) => boolean = () => true) {
    const { records } = store();
    records.save(call('c-shared', { sessionId: 's-shared', isLocal: false, ownerKey: 'phone-1' }));
    records.save(call('c-hidden', { sessionId: 's-hidden', isLocal: false, ownerKey: 'phone-1' }));
    records.save(call('c-mac', { sessionId: 's-shared' }));
    records.save(call('c-mine', { sessionId: null, ownerKey: 'phone-1', isLocal: false }));
    records.save(call('c-other', { sessionId: null, ownerKey: 'phone-2', isLocal: false }));
    const app = express();
    app.use(createCallRecordsRouter({ isLocal: () => local, callerKey: () => key, records: () => records, sharedSession: shared }));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (path: string, init?: RequestInit) => {
      const res = await fetch(`${base}${path}`, init);
      return { status: res.status, json: (await res.json()) as { data?: { calls?: { id: string; ownerKey?: string }[]; call?: { lines: unknown[] } } } };
    };
    return { get, close: () => server.close(), records };
  }

  it('this Mac sees every call, and never whose sign-in made one', async () => {
    const s = await serve(true);
    const all = await s.get('/voice/calls');
    expect(all.json.data?.calls?.map((c) => c.id).sort()).toEqual(['c-hidden', 'c-mac', 'c-mine', 'c-other', 'c-shared']);
    expect(all.json.data?.calls?.every((c) => c.ownerKey === undefined)).toBe(true);
    s.close();
  });

  // Security review (Dec 15 2026): a Mac call's lines name what the Mac sees, so another device reads only its own calls.
  it('another device sees only the calls it made, a session’s only while still shared; the rest is 404', async () => {
    const s = await serve(false, 'phone-1', (id) => id === 's-shared');
    expect((await s.get('/voice/calls')).json.data?.calls?.map((c) => c.id).sort()).toEqual(['c-mine', 'c-shared']);
    expect((await s.get('/voice/calls/c-hidden')).status).toBe(404);
    expect((await s.get('/voice/calls/c-other')).status).toBe(404);
    expect((await s.get('/voice/calls/c-mac')).status).toBe(404);
    expect((await s.get('/voice/calls/c-mac', { method: 'DELETE' })).status).toBe(404);
    expect(s.records.get('c-mac')).not.toBeNull();
    expect((await s.get('/voice/calls/c-shared')).json.data?.call?.lines).toHaveLength(2);
    expect((await s.get('/voice/calls/c-hidden', { method: 'DELETE' })).status).toBe(404);
    expect(s.records.get('c-hidden')).not.toBeNull();
    s.close();
  });

  it('marks reviewed and deletes; a bad id is 400', async () => {
    const s = await serve(true);
    expect((await s.get('/voice/calls/c-shared/reviewed', { method: 'POST' })).status).toBe(200);
    expect(s.records.get('c-shared')?.reviewedAt).not.toBeNull();
    expect((await s.get('/voice/calls/c-shared', { method: 'DELETE' })).status).toBe(200);
    expect(s.records.get('c-shared')).toBeNull();
    expect((await s.get('/voice/calls/bad%20id')).status).toBe(400);
    expect((await s.get('/voice/calls?sessionId=central')).json.data?.calls?.map((c) => c.id).sort()).toEqual(['c-mine', 'c-other']);
    s.close();
    const noSignIn = await serve(false, '');
    expect((await noSignIn.get('/voice/calls')).json.data?.calls).toEqual([]);
    noSignIn.close();
    return;
    s.close();
  });
});
