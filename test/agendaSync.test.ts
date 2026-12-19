// Agenda cloud sync (Dec 8 2026): the engine against an in-memory /v1/agenda that follows the backend's contract
// (versions, version_conflict with the current record, tombstones, a sequence cursor). No network, no real DB.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import { createAgendaSync, mergeAgendaBodies, AGENDA_PUSH_DELAY_MS, type AgendaSync } from '../server/cloud/agendaSync.js';
import { createAgendaSyncStore, type AgendaSyncStore } from '../server/cloud/agendaSyncStore.js';
import { CloudError } from '../server/cloud/types.js';
import { taskToBody, type AgendaRecord, type AgendaSyncConflict, type AgendaTaskBody } from '../src/types/agendaSync.js';
import type { AgendaTask } from '../src/types/agenda.js';
import type { CloudStatus } from '../src/types/cloud.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = '2026-12-08T00:00:00.000Z';
const T1 = '2026-12-08T01:00:00.000Z';
const T2 = '2026-12-08T02:00:00.000Z';
const ORIGIN = 'https://cloud.example.test';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';

const task = (n: number, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id: ID(n), title: `Task ${n}`, priority: 'medium', tags: [], completed: false, createdAt: T0, updatedAt: T0, ...over,
});

/** The backend's agenda service, reduced to its contract. */
function fakeBackend() {
  const records = new Map<string, AgendaRecord & { seq: number }>();
  let seq = 0;
  let stamp = 0;
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  let failNext: CloudError | null = null;
  let cursorEpoch = 0;
  let gate: Promise<void> | null = null;
  const write = (id: string, deleted: boolean, body: AgendaTaskBody | null, version: number) => {
    const r = { id, version, deleted, task: body, updatedAt: new Date(Date.parse(T2) + ++stamp * 1000).toISOString(), seq: ++seq };
    records.set(id, r);
    return r;
  };
  const strip = ({ seq: _s, ...r }: AgendaRecord & { seq: number }): AgendaRecord => r;
  return {
    records,
    calls,
    failWith(err: CloudError) { failNext = err; },
    restore() { cursorEpoch++; },
    /** A backup: what the records were at this point. */
    snapshot() { return new Map([...records].map(([k, v]) => [k, { ...v }])); },
    /** The account restored from a backup: its history and cursor key change. */
    restoreTo(snap: Map<string, AgendaRecord & { seq: number }>) {
      records.clear();
      for (const [k, v] of snap) records.set(k, { ...v });
      cursorEpoch++;
    },
    /** Holds every request until the returned function is called. */
    hold(): () => void {
      let release = () => {};
      gate = new Promise<void>((resolve) => { release = () => { gate = null; resolve(); }; });
      return release;
    },
    /** Another computer writes. */
    put(id: string, body: AgendaTaskBody | null) {
      const cur = records.get(id);
      return strip(write(id, body === null, body, (cur?.version ?? 0) + 1));
    },
    async request(method: string, path: string, body?: unknown): Promise<unknown> {
      calls.push({ method, path, body });
      if (gate) await gate;
      if (failNext) { const e = failNext; failNext = null; throw e; }
      if (method === 'GET') {
        const q = new URL(path, ORIGIN).searchParams;
        const since = q.get('since');
        let after = 0;
        if (since) {
          const [epoch, n] = since.split(':').map(Number);
          if (epoch !== cursorEpoch) throw new CloudError('invalid_cursor', 'history changed', 400);
          after = n;
        }
        const limit = Number(q.get('limit') ?? 100);
        const changed = [...records.values()].filter((r) => r.seq > after).sort((a, b) => a.seq - b.seq);
        const page = changed.slice(0, limit);
        const last = page.length ? page[page.length - 1].seq : after;
        return { records: page.map(strip), cursor: `${cursorEpoch}:${last}`, hasMore: changed.length > limit };
      }
      const { ops } = body as { ops: Array<{ mutationId: string; id: string; baseVersion: number | null; task?: AgendaTaskBody; delete?: true }> };
      return {
        results: ops.map((op) => {
          const cur = records.get(op.id);
          const conflict = () => ({ mutationId: op.mutationId, error: { code: 'version_conflict', message: 'stale' }, ...(cur ? { current: strip(cur) } : {}) });
          if (op.baseVersion === null) {
            if (cur) return conflict();
            return { mutationId: op.mutationId, record: strip(write(op.id, !!op.delete, op.task ?? null, 1)) };
          }
          if (!cur || cur.version !== op.baseVersion) return conflict();
          return { mutationId: op.mutationId, record: strip(write(op.id, !!op.delete, op.delete ? null : op.task!, cur.version + 1)) };
        }),
      };
    },
  };
}

interface Rig {
  sync: AgendaSync;
  store: AgendaSyncStore;
  local: Map<string, AgendaTask>;
  backend: ReturnType<typeof fakeBackend>;
  status: { value: CloudStatus };
  changes: AgendaSyncConflict[][];
  timers: Array<{ fn: () => void; ms: number }>;
}

function rig(tasks: AgendaTask[] = []): Rig {
  const db = new DatabaseSync(':memory:') as unknown as Database;
  const store = createAgendaSyncStore(db);
  const local = new Map(tasks.map((t) => [t.id, t]));
  const backend = fakeBackend();
  const status = {
    value: {
      connection: { backendOrigin: ORIGIN, accountId: ACCOUNT, deviceId: ID(900), deviceName: 'Mac', generation: 1 },
      state: 'connected',
      lastError: null,
    } as CloudStatus,
  };
  const changes: AgendaSyncConflict[][] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  let n = 0;
  const sync = createAgendaSync({
    cloud: { client: { request: (m, p, b) => backend.request(m, p, b) as never }, status: () => status.value, onStop: () => () => {} },
    store,
    tasks: {
      get: (id) => local.get(id) ?? null,
      all: () => [...local.values()],
      upsert: (t) => void local.set(t.id, t),
      remove: (id) => void local.delete(id),
    },
    onChanged: (c) => void changes.push(c),
    log: { warn: () => {}, debug: () => {} },
    now: () => Date.parse(T2),
    newId: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++n).padStart(12, '0')}`,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return {}; },
    clearTimer: () => {},
  });
  return { sync, store, local, backend, status, changes, timers };
}

/** A local edit as the agenda routes make it: the row changes, then the hook. */
function edit(r: Rig, id: string, over: Partial<AgendaTask>): void {
  r.local.set(id, { ...r.local.get(id)!, ...over });
  r.sync.noteWrite(id);
}

describe('mergeAgendaBodies', () => {
  const b = (over: Partial<AgendaTaskBody> = {}): AgendaTaskBody => ({ ...taskToBody(task(1)), ...over });
  it('keeps each side\'s change to a different field', () => {
    const { merged, lost } = mergeAgendaBodies(b(), b({ title: 'Mine' }), b({ priority: 'high' }));
    expect(merged).toMatchObject({ title: 'Mine', priority: 'high' });
    expect(lost).toEqual({});
  });
  it('keeps the cloud\'s value for a field both changed and reports this Mac\'s', () => {
    const { merged, lost } = mergeAgendaBodies(b(), b({ title: 'Mine' }), b({ title: 'Theirs' }));
    expect(merged.title).toBe('Theirs');
    expect(lost).toEqual({ title: 'Mine' });
  });
  it('reports nothing for silent fields (order, focus) and takes the later updatedAt', () => {
    const { merged, lost } = mergeAgendaBodies(b(), b({ order: 1, updatedAt: T2 }), b({ order: 5, updatedAt: T1 }));
    expect(merged.order).toBe(5);
    expect(merged.updatedAt).toBe(T2);
    expect(lost).toEqual({});
  });
  it('a merged completed task holds no Focus or start', () => {
    const { merged } = mergeAgendaBodies(b(), b({ focusedAt: T1 }), b({ completed: true, completedAt: T1 }));
    expect(merged).toMatchObject({ completed: true, focusedAt: null, startedAt: null, completedAt: T1 });
  });
  it('without a base every difference keeps the cloud\'s value', () => {
    expect(mergeAgendaBodies(null, b({ title: 'Mine' }), b()).merged.title).toBe('Task 1');
  });
});

describe('agenda sync', () => {
  let r: Rig;
  beforeEach(() => { r = rig([task(1), task(2)]); });

  it('makes no request and keeps no state while off', async () => {
    r.sync.start();
    edit(r, ID(1), { title: 'x' });
    await r.sync.syncNow();
    expect(r.backend.calls).toEqual([]);
    expect(r.store.all()).toEqual([]);
    expect(r.timers).toEqual([]);
    expect(r.sync.status()).toMatchObject({ state: 'off', pending: 0 });
  });

  it('says whether this Mac is signed in, even while off (Dec 19 2026: AGENDA offers the switch)', async () => {
    expect(r.sync.status()).toMatchObject({ state: 'off', signedIn: true });
    r.status.value = { ...r.status.value, connection: null, state: 'disconnected' } as CloudStatus;
    expect(r.sync.status()).toMatchObject({ state: 'off', signedIn: false });
    r.status.value = { ...r.status.value, connection: { backendOrigin: ORIGIN, accountId: ACCOUNT, deviceId: ID(900), deviceName: 'Mac', generation: 1 }, state: 'revoked' } as CloudStatus;
    expect(r.sync.status().signedIn).toBe(false);
  });

  it('merge: uploads this Mac\'s tasks and adds the account\'s', async () => {
    r.backend.put(ID(3), taskToBody(task(3)));
    const status = await r.sync.enable('merge');
    expect([...r.local.keys()].sort()).toEqual([ID(1), ID(2), ID(3)]);
    expect([...r.backend.records.keys()].sort()).toEqual([ID(1), ID(2), ID(3)]);
    expect(status).toMatchObject({ state: 'synced', pending: 0, account: { backendOrigin: ORIGIN, accountId: ACCOUNT } });
  });

  it('merge: a newer copy here wins over the account\'s; an older one takes the account\'s', async () => {
    r.local.set(ID(1), task(1, { title: 'Newer here', updatedAt: '2026-12-09T00:00:00.000Z' }));
    r.backend.put(ID(1), taskToBody(task(1, { title: 'Cloud', updatedAt: T1 })));
    r.backend.put(ID(2), taskToBody(task(2, { title: 'Cloud 2', updatedAt: T1 })));
    await r.sync.enable('merge');
    expect(r.local.get(ID(1))!.title).toBe('Newer here');
    expect(r.backend.records.get(ID(1))!.task!.title).toBe('Newer here');
    expect(r.local.get(ID(2))!.title).toBe('Cloud 2');
  });

  it('account: takes the account\'s tasks and keeps this Mac\'s here without ever sending them', async () => {
    r.backend.put(ID(3), taskToBody(task(3)));
    await r.sync.enable('account');
    expect([...r.local.keys()].sort()).toEqual([ID(1), ID(2), ID(3)]);
    expect([...r.backend.records.keys()]).toEqual([ID(3)]);
    edit(r, ID(1), { title: 'Edited, still local' });
    await r.sync.syncNow();
    expect(r.backend.records.has(ID(1))).toBe(false);
    expect(r.sync.status().pending).toBe(0);
  });

  it('pushes a write about 2 s later against the version it was made on', async () => {
    await r.sync.enable('merge');
    r.sync.start();
    edit(r, ID(1), { title: 'Renamed' });
    expect(r.timers.at(-1)!.ms).toBe(AGENDA_PUSH_DELAY_MS);
    expect(r.sync.status()).toMatchObject({ state: 'pending', pending: 1 });
    r.backend.calls.length = 0;
    r.timers.at(-1)!.fn();
    await r.sync.syncNow();
    const batch = r.backend.calls.find((c) => c.method === 'POST')!.body as { ops: Array<{ baseVersion: number; task: AgendaTaskBody }> };
    expect(batch.ops[0]).toMatchObject({ baseVersion: 1, task: { title: 'Renamed' } });
    expect(r.backend.records.get(ID(1))!.version).toBe(2);
    expect(r.sync.status()).toMatchObject({ state: 'synced', pending: 0 });
  });

  it('a session-link-only change sends nothing, and links never leave the Mac', async () => {
    await r.sync.enable('merge');
    edit(r, ID(1), { sessions: [{ sessionId: 's1', title: 'S', linkedAt: T1 }] });
    r.backend.calls.length = 0;
    await r.sync.syncNow();
    expect(r.backend.calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect(JSON.stringify(r.backend.records.get(ID(1)))).not.toContain('s1');
  });

  it('pulls another computer\'s change, keeps this Mac\'s session links and announces it', async () => {
    r.local.set(ID(1), task(1, { sessions: [{ sessionId: 's1', title: 'S', linkedAt: T1 }] }));
    await r.sync.enable('merge');
    r.changes.length = 0;
    r.backend.put(ID(1), taskToBody(task(1, { title: 'From the Air', updatedAt: T1 })));
    await r.sync.syncNow();
    expect(r.local.get(ID(1))).toMatchObject({ title: 'From the Air', sessions: [{ sessionId: 's1' }] });
    expect(r.changes).toEqual([[]]);
  });

  it('merges a conflict field by field and offers the lost edit back', async () => {
    await r.sync.enable('merge');
    const cloud = r.backend.records.get(ID(1))!;
    r.backend.put(ID(1), { ...cloud.task!, title: 'Theirs', priority: 'urgent' });
    edit(r, ID(1), { title: 'Mine', tags: ['here'] });
    r.changes.length = 0;
    await r.sync.syncNow();
    expect(r.local.get(ID(1))).toMatchObject({ title: 'Theirs', priority: 'urgent', tags: ['here'] });
    expect(r.backend.records.get(ID(1))!.task).toMatchObject({ title: 'Theirs', priority: 'urgent', tags: ['here'] });
    expect(r.changes.flat()).toEqual([{ taskId: ID(1), title: 'Theirs', lost: { title: 'Mine' } }]);
    expect(r.sync.status().pending).toBe(0);
  });

  it('a delete is a tombstone until the cloud confirms it; another computer\'s delete removes the task here', async () => {
    await r.sync.enable('merge');
    r.local.delete(ID(1));
    r.sync.noteDelete(ID(1));
    expect(r.store.get(ID(1))).toMatchObject({ deleted: true, dirty: true });
    await r.sync.syncNow();
    expect(r.backend.records.get(ID(1))).toMatchObject({ deleted: true, task: null });
    expect(r.store.get(ID(1))).toBeNull();
    r.backend.put(ID(2), null);
    await r.sync.syncNow();
    expect(r.local.has(ID(2))).toBe(false);
  });

  it('an edit here beats a delete on another computer', async () => {
    await r.sync.enable('merge');
    r.backend.put(ID(1), null);
    edit(r, ID(1), { title: 'Still needed' });
    await r.sync.syncNow();
    expect(r.local.get(ID(1))!.title).toBe('Still needed');
    expect(r.backend.records.get(ID(1))).toMatchObject({ deleted: false, task: { title: 'Still needed' } });
  });

  it('an edit on another computer beats a delete here', async () => {
    await r.sync.enable('merge');
    const cloud = r.backend.records.get(ID(1))!;
    r.backend.put(ID(1), { ...cloud.task!, title: 'Edited there' });
    r.local.delete(ID(1));
    r.sync.noteDelete(ID(1));
    await r.sync.syncNow();
    expect(r.local.get(ID(1))!.title).toBe('Edited there');
    expect(r.backend.records.get(ID(1))!.deleted).toBe(false);
  });

  it('a write made while a push is out stays waiting, against the new version', async () => {
    await r.sync.enable('merge');
    edit(r, ID(1), { title: 'First' });
    const row = r.store.get(ID(1))!;
    r.sync.noteWrite(ID(1));
    r.store.settle(ID(1), row.gen, 2, { ...taskToBody(r.local.get(ID(1))!) });
    expect(r.store.get(ID(1))).toMatchObject({ dirty: true, version: 2 });
  });

  it('signed out: pauses, sends nothing, keeps queueing; back in the same account it sends', async () => {
    await r.sync.enable('merge');
    r.status.value = { connection: null, state: 'disconnected', lastError: null };
    edit(r, ID(1), { title: 'Offline edit' });
    r.backend.calls.length = 0;
    await r.sync.syncNow();
    expect(r.backend.calls).toEqual([]);
    expect(r.sync.status().state).toBe('paused');
    r.status.value = { connection: { backendOrigin: ORIGIN, accountId: ACCOUNT, deviceId: ID(900), deviceName: 'Mac', generation: 2 }, state: 'connected', lastError: null };
    await r.sync.syncNow();
    expect(r.backend.records.get(ID(1))!.task!.title).toBe('Offline edit');
  });

  it('a different account turns it off and sends that account nothing', async () => {
    await r.sync.enable('merge');
    r.status.value = { connection: { backendOrigin: ORIGIN, accountId: '22222222-2222-4222-8222-222222222222', deviceId: ID(900), deviceName: 'Mac', generation: 1 }, state: 'connected', lastError: null };
    edit(r, ID(1), { title: 'Not for them' });
    r.backend.calls.length = 0;
    await r.sync.syncNow();
    expect(r.backend.calls).toEqual([]);
    expect(r.sync.status()).toMatchObject({ state: 'off', accountChanged: true });
    expect(r.local.size).toBe(2);
  });

  it('403 asks for a new sign-in, 404 says the backend lacks it, anything else retries with backoff', async () => {
    r.backend.failWith(new CloudError('forbidden', 'no scope', 403));
    expect((await r.sync.enable('merge')).state).toBe('needs-sign-in');
    r.backend.failWith(new CloudError('not_found', 'no route', 404));
    expect((await r.sync.syncNow()).state).toBe('unsupported');
    r.sync.start();
    r.backend.failWith(new CloudError('offline', 'down', 502));
    expect((await r.sync.syncNow()).state).toBe('offline');
    expect(r.timers.at(-1)!.ms).toBe(5_000);
    expect((await r.sync.syncNow()).state).toBe('synced');
  });

  it('a lost cursor (restored account) reads everything again', async () => {
    await r.sync.enable('merge');
    r.backend.restore();
    r.backend.put(ID(4), taskToBody(task(4)));
    await r.sync.syncNow();
    expect(r.local.has(ID(4))).toBe(true);
    expect(r.sync.status().state).toBe('synced');
  });

  it('a task the cloud can\'t take (old id, uppercase id, too large) stays here and is counted', async () => {
    r.local.set('legacy-1', { ...task(9), id: 'legacy-1' });
    const upper = 'abcdef00-0000-4000-8000-000000000008'.toUpperCase();
    r.local.set(upper, { ...task(8), id: upper });
    r.local.set(ID(7), task(7, { description: '漢'.repeat(5000), title: '字'.repeat(500) }));
    const status = await r.sync.enable('merge');
    expect(r.backend.records.has(ID(7))).toBe(false);
    expect([...r.backend.records.keys()].some((k) => k === 'legacy-1' || k === upper)).toBe(false);
    expect(status).toMatchObject({ unsendable: 3, pending: 0 });
    expect(status.message).toMatch(/3 tasks can’t sync/);
  });

  it('signed out: keeps checking, so signing back in resumes without a write or a click', async () => {
    await r.sync.enable('merge');
    r.sync.start();
    r.status.value = { connection: null, state: 'disconnected', lastError: null };
    await r.sync.syncNow();
    expect(r.timers.at(-1)!.ms).toBe(60_000);
    r.backend.put(ID(1), taskToBody(task(1, { title: 'From the Air', updatedAt: T1 })));
    r.status.value = { connection: { backendOrigin: ORIGIN, accountId: ACCOUNT, deviceId: ID(900), deviceName: 'Mac', generation: 2 }, state: 'connected', lastError: null };
    r.timers.at(-1)!.fn();
    await vi.waitFor(() => expect(r.local.get(ID(1))!.title).toBe('From the Air'));
  });

  it('account: a task edited while the first read is still failing stays here too', async () => {
    r.backend.put(ID(3), taskToBody(task(3)));
    r.backend.failWith(new CloudError('offline', 'down', 502));
    expect((await r.sync.enable('account')).state).toBe('offline');
    edit(r, ID(1), { title: 'Edited before the first read' });
    await r.sync.syncNow();
    expect([...r.backend.records.keys()]).toEqual([ID(3)]);
    expect(r.store.get(ID(1))).toMatchObject({ localOnly: true });
  });

  it('a restore from an older backup keeps newer edits here and sends again what the cloud lost', async () => {
    await r.sync.enable('merge');
    const backup = r.backend.snapshot();
    edit(r, ID(1), { title: 'After the backup' });
    r.local.set(ID(5), task(5));
    r.sync.noteWrite(ID(5));
    await r.sync.syncNow();
    expect(r.backend.records.get(ID(1))!.version).toBe(2);
    r.backend.restoreTo(backup);
    await r.sync.syncNow();
    expect(r.local.get(ID(1))!.title).toBe('After the backup');
    expect(r.backend.records.get(ID(1))!.task!.title).toBe('After the backup');
    expect(r.backend.records.has(ID(5))).toBe(true);
    expect(r.sync.status()).toMatchObject({ state: 'synced', pending: 0 });
  });

  it('reads a record with a field it doesn\'t know, and skips one it can\'t take', async () => {
    await r.sync.enable('merge');
    const newer = { ...taskToBody(task(6)), colour: 'blue' } as AgendaTaskBody;
    r.backend.put(ID(6), newer);
    const upper = 'abcdef00-0000-4000-8000-000000000006'.toUpperCase();
    r.backend.put(upper, taskToBody(task(6, { title: 'Upper' })));
    await r.sync.syncNow();
    expect(r.local.get(ID(6))).toMatchObject({ title: 'Task 6' });
    expect(r.local.get(ID(6))).not.toHaveProperty('colour');
    expect(r.local.has(upper)).toBe(false);
    expect(r.sync.status().state).toBe('synced');
  });

  it('turning it off mid-round stops the round from writing anything more', async () => {
    await r.sync.enable('merge');
    r.backend.put(ID(1), taskToBody(task(1, { title: 'Arrives late', updatedAt: T1 })));
    const release = r.backend.hold();
    const round = r.sync.syncNow();
    r.sync.disable();
    release();
    await round;
    expect(r.local.get(ID(1))!.title).toBe('Task 1');
    expect(r.store.all()).toEqual([]);
    expect(r.store.cursor()).toBeNull();
    expect(r.sync.status().state).toBe('off');
  });

  it('turning it off clears its state and keeps every task', async () => {
    await r.sync.enable('merge');
    const status = r.sync.disable();
    expect(status.state).toBe('off');
    expect(r.store.all()).toEqual([]);
    expect(r.local.size).toBe(2);
  });
});
