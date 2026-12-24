// test/queuePutVersion.test.ts — PUT /sessions/:id/queue refuses a list built on an old copy.
//
// The shared queue is stored whole, so a device that missed an update (a phone whose socket died
// while it slept) and then saves an edit puts back everything it last saw. On Nov 7 2026 that
// brought back a prompt the Mac's queue had already sent, and it waited to be sent a second time.
// A save now names the version it was built on (`baseUpdatedAt`); a stale one gets 409 and the
// current list, and changes nothing.
import express from 'express';
import { createServer, type Server } from 'http';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

const mem = vi.hoisted(() => ({
  queues: new Map<string, { items: unknown[]; automation: unknown; updatedAt: number }>(),
  clock: 1000,
  /** What moving a session's queue to its new id finds there (db.ts `migrateSessionId`). */
  joined: null as null | { sessionId: string; items: unknown[]; automation: unknown; updatedAt: number },
}));

vi.mock('../server/db.js', async () => {
  const { nextQueueVersion } = await import('../server/sessionQueueCodec.js');
  return {
    upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
    updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(() => mem.joined), getPromptsForSession: vi.fn(() => []),
    insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
    deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []),
    dbHandle: () => null,
    getSessionQueue: (id: string) => {
      const q = mem.queues.get(id);
      return q ? { sessionId: id, ...q } : null;
    },
    upsertSessionQueue: (id: string, items: unknown[], automation: unknown) => {
      const updatedAt = nextQueueVersion(mem.queues.get(id)?.updatedAt, mem.clock);
      mem.queues.set(id, { items, automation, updatedAt });
      return { sessionId: id, items, automation, updatedAt };
    },
    replaceSessionQueue: (id: string, from: string[], items: unknown[], automation: unknown) => {
      const updatedAt = nextQueueVersion(mem.queues.get(id)?.updatedAt, mem.clock);
      for (const other of from) mem.queues.delete(other);
      mem.queues.set(id, { items, automation, updatedAt });
      return { sessionId: id, items, automation, updatedAt };
    },
    default: {},
  };
});

vi.mock('../server/queueSent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/queueSent.js')>();
  return { ...actual, sqliteQueueSentStore: () => actual.memoryQueueSentStore() };
});

let server: Server;
let base = '';

async function put(sessionId: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/sessions/${sessionId}/queue`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const item = (id: number) => ({ id, sessionId: 'qv', text: `prompt ${id}`, position: id - 1, createdAt: 1 });

beforeAll(async () => {
  const store = await import('../server/sessionStore.js');
  await store.createTerminalSession('qv', { host: 'localhost', workingDir: '/tmp/qv', command: 'claude' });
  const { default: apiRouter } = await import('../server/apiRouter.js');
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = addr && typeof addr === 'object' ? `http://127.0.0.1:${addr.port}` : '';
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  mem.queues.clear();
  mem.clock = 1000;
});

describe('PUT /sessions/:id/queue with a base version', () => {
  it('writes when the base is the stored version, and answers with the new one', async () => {
    mem.queues.set('qv', { items: [item(1), item(2)], automation: null, updatedAt: 1000 });
    const res = await put('qv', { items: [item(2)], automation: null, originClientId: 'phone:1', baseUpdatedAt: 1000 });
    expect(res.status).toBe(200);
    expect(res.json.updatedAt).toBe(1001);
    expect(mem.queues.get('qv')!.items).toEqual([item(2)]);
  });

  it('refuses a list built on an older version: 409, the current list, nothing written', async () => {
    // The Mac's queue sent prompt 1 and saved [2, 3]; the phone still holds [1, 2, 3] from version 900.
    mem.queues.set('qv', { items: [item(2), item(3)], automation: { autoSend: true }, updatedAt: 1000 });
    const res = await put('qv', { items: [item(1), item(2)], automation: null, originClientId: 'phone:1', baseUpdatedAt: 900 });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      success: false,
      code: 'stale',
      queue: { items: [item(2), item(3)], automation: { autoSend: true }, updatedAt: 1000 },
    });
    expect(mem.queues.get('qv')!.items).toEqual([item(2), item(3)]);
  });

  it('a refused stale save does not hold back the central queue tools', async () => {
    // The refusal mark means "this window holds a list the server lacks"; a stale save is the
    // opposite, and a closing window's last save is never followed by one that would clear it.
    const { lastQueuePutRefused } = await import('../server/mcp/queuePutRefusals.js');
    mem.queues.set('qv', { items: [item(2)], automation: null, updatedAt: 1000 });
    const res = await put('qv', { items: [item(1), item(2)], automation: null, originClientId: 'phone:closing', baseUpdatedAt: 900 });
    expect(res.status).toBe(409);
    expect(lastQueuePutRefused('qv')).toBe(false);
  });

  it('writes as before when the save names no version', async () => {
    mem.queues.set('qv', { items: [item(1)], automation: null, updatedAt: 1000 });
    const res = await put('qv', { items: [item(9)], automation: null, originClientId: 'old:1' });
    expect(res.status).toBe(200);
    expect(mem.queues.get('qv')!.items).toEqual([item(9)]);
  });

  it('writes the first record whatever base it names', async () => {
    const res = await put('qv', { items: [item(1)], automation: null, originClientId: 'phone:1', baseUpdatedAt: 5 });
    expect(res.status).toBe(200);
    expect(mem.queues.get('qv')!.items).toEqual([item(1)]);
  });

  it('refuses a base that is not a whole number', async () => {
    const res = await put('qv', { items: [], automation: null, originClientId: 'phone:1', baseUpdatedAt: 'yesterday' });
    expect(res.status).toBe(400);
  });
});

// The Mac sends queue items itself (Dec 24 2026, queueItemSend.ts): a window's list may have been built before a prompt
// was marked, or before the agent took it.
describe('a window that still names the session by its old id (a /clear, a resume)', () => {
  const NOW = 'aaaaaaaa-1111-4222-8333-444444444444';
  beforeAll(async () => {
    const store = await import('../server/sessionStore.js');
    const hooks = await import('../server/hookProcessor.js');
    await store.createTerminalSession('term-old', { host: 'localhost', workingDir: '/tmp/qv-old', command: 'claude' });
    hooks.processHookEvent({ session_id: NOW, hook_event_name: 'SessionStart', agent_terminal_id: 'term-old', cwd: '/tmp/qv-old', tty_path: '/dev/ttys952' } as never);
    expect(store.getSession('term-old')?.sessionId).toBe(NOW);
  });
  beforeEach(() => { mem.queues.set(NOW, { items: [item(2)], automation: null, updatedAt: 500 }); });

  it('reads, and saves over, the queue the session has now', async () => {
    const read = await fetch(`${base}/api/sessions/term-old/queue`);
    expect(await read.json()).toMatchObject({ items: [item(2)], updatedAt: 500 });
    expect(await put('term-old', { items: [item(1), item(2)], automation: null, baseUpdatedAt: 400 })).toMatchObject({ status: 409, json: { code: 'stale' } });
    expect((await put('term-old', { items: [item(3)], automation: null, baseUpdatedAt: 500 })).status).toBe(200);
    expect(mem.queues.get(NOW)!.items).toEqual([item(3)]);
    expect(mem.queues.has('term-old')).toBe(false);
  });

  it('letting go of the old id empties nothing: a window from before this version saves an empty list there, naming no version', async () => {
    const res = await put('term-old', { items: [], automation: null, originClientId: 'mac:1' });
    expect(res.status).toBe(200);
    expect(mem.queues.get(NOW)!.items).toEqual([item(2)]);
    expect(mem.queues.has('term-old')).toBe(false);
  });

  it('removing the last prompt counts, before the window has heard the new id', async () => {
    expect((await put('term-old', { items: [], automation: null, originClientId: 'mac:1', baseUpdatedAt: 500 })).status).toBe(200);
    expect(mem.queues.get(NOW)!.items).toEqual([]);
  });

  it('a prompt shared to it joins that queue', async () => {
    const res = await fetch(`${base}/api/sessions/term-old/queue/items`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'from the share sheet' }),
    });
    expect(res.status).toBe(200);
    expect(mem.queues.get(NOW)!.items).toEqual([item(2), expect.objectContaining({ text: 'from the share sheet', disabled: true })]);
    expect(mem.queues.has('term-old')).toBe(false);
  });
});

describe('a queue a window or a phone was never told of', () => {
  afterEach(() => { vi.restoreAllMocks(); mem.joined = null; });
  const heard = async () => {
    const ws = await import('../server/wsManager.js');
    const spy = vi.spyOn(ws, 'broadcast').mockImplementation(() => {});
    return () => spy.mock.calls.map(([m]) => m as Record<string, unknown>).filter((m) => m.type === 'queue_update');
  };

  it('is told when a session takes the id it was stored under', async () => {
    const THREAD = 'cccccccc-1111-4222-8333-444444444444';
    mem.joined = { sessionId: THREAD, items: [item(1), item(2)], automation: null, updatedAt: 77 };
    const updates = await heard();
    const store = await import('../server/sessionStore.js');
    const hooks = await import('../server/hookProcessor.js');
    await store.createTerminalSession('term-join', { host: 'localhost', workingDir: '/tmp/qv-join', command: 'claude' });
    hooks.processHookEvent({ session_id: THREAD, hook_event_name: 'SessionStart', agent_terminal_id: 'term-join', cwd: '/tmp/qv-join', tty_path: '/dev/ttys953' } as never);
    await vi.waitFor(() => expect(updates()).toEqual([{ type: 'queue_update', ...mem.joined, originClientId: null }]));
  });

  it('is told when the person shares its session', async () => {
    mem.queues.set('qv', { items: [item(1)], automation: null, updatedAt: 1000 });
    const updates = await heard();
    const res = await fetch(`${base}/api/sessions/qv/remote-visible`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remoteVisible: true }),
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(updates()).toEqual([{ type: 'queue_update', sessionId: 'qv', items: [item(1)], automation: null, updatedAt: 1000, originClientId: null }]));
  });

  it('is told when the person shares every session, and an empty one isn’t worth telling', async () => {
    const store = await import('../server/sessionStore.js');
    await store.createTerminalSession('qv-empty', { host: 'localhost', workingDir: '/tmp/qv-e', command: 'claude' });
    store.setSessionRemoteVisible('qv', false);
    store.setSessionRemoteVisible('qv-empty', false);
    mem.queues.set('qv', { items: [item(1)], automation: null, updatedAt: 1000 });
    mem.queues.set('qv-empty', { items: [], automation: null, updatedAt: 1000 });
    const updates = await heard();
    expect((await fetch(`${base}/api/sessions/share-all`, { method: 'POST' })).status).toBe(200);
    expect(updates().map((m) => m.sessionId)).toEqual(['qv']);
  });
});

describe('a restored workspace puts a session’s queue on its new card', () => {
  const OLD = 'bbbbbbbb-1111-4222-8333-444444444444';

  it('takes the copies under the ids it had in the same step, so none comes back when the agent takes one up again', async () => {
    mem.queues.set(OLD, { items: [item(1), item(2)], automation: null, updatedAt: 900 });
    const res = await put('qv', { items: [item(2)], automation: null, originClientId: 'mac:1', replaces: [OLD] });
    expect(res.status).toBe(200);
    expect(mem.queues.get('qv')!.items).toEqual([item(2)]);
    expect(mem.queues.has(OLD)).toBe(false);
  });

  it('leaves them alone when the save is refused, and its own when it names itself', async () => {
    mem.queues.set(OLD, { items: [item(1)], automation: null, updatedAt: 900 });
    mem.queues.set('qv', { items: [item(3)], automation: null, updatedAt: 1000 });
    expect((await put('qv', { items: [item(2)], automation: null, baseUpdatedAt: 5, replaces: [OLD] })).status).toBe(409);
    expect(mem.queues.has(OLD)).toBe(true);
    expect((await put('qv', { items: [item(2)], automation: null, replaces: ['qv'] })).status).toBe(200);
    expect(mem.queues.get('qv')!.items).toEqual([item(2)]);
  });
});

describe('PUT /sessions/:id/queue while the Mac sends from it', () => {
  const heard = async () => {
    const ws = await import('../server/wsManager.js');
    return vi.spyOn(ws, 'broadcast').mockImplementation(() => {});
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    (await import('../server/queueItemSend.js')).setServerQueueSender(null);
  });

  it('stores the list as the sender puts it right, and tells the window that saved it', async () => {
    const { setServerQueueSender } = await import('../server/queueItemSend.js');
    const heal = vi.fn((_id: string, items: readonly unknown[], _current: boolean) => ({ items: items.slice(1), changed: true }));
    setServerQueueSender({ heal } as never);
    const broadcast = await heard();
    mem.queues.set('qv', { items: [item(1), item(2)], automation: null, updatedAt: 1000 });
    const res = await put('qv', { items: [item(1), item(2)], automation: null, originClientId: 'mac:1', baseUpdatedAt: 1000 });
    expect(heal).toHaveBeenCalledWith('qv', [item(1), item(2)], true);
    expect(res.json).toMatchObject({ ok: true, items: [item(2)] });
    expect(mem.queues.get('qv')!.items).toEqual([item(2)]);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'queue_update', items: [item(2)], originClientId: null }));
  });

  it('leaves a list that needs nothing alone: its window ignores its own echo', async () => {
    const { setServerQueueSender } = await import('../server/queueItemSend.js');
    setServerQueueSender({ heal: (_id: string, items: readonly unknown[]) => ({ items: [...items], changed: false }) } as never);
    const broadcast = await heard();
    const res = await put('qv', { items: [item(1)], automation: null, originClientId: 'mac:1' });
    expect('items' in res.json).toBe(false);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: 'queue_update', originClientId: 'mac:1' }));
  });

  it('says when a list names no version, or none is stored: it may be an old one', async () => {
    const { setServerQueueSender } = await import('../server/queueItemSend.js');
    const heal = vi.fn((_id: string, items: readonly unknown[], _current: boolean) => ({ items: [...items], changed: false }));
    setServerQueueSender({ heal } as never);
    await put('qv', { items: [item(1)], automation: null, baseUpdatedAt: 5 });
    await put('qv', { items: [item(1)], automation: null });
    expect(heal.mock.calls.map(([, , current]) => current)).toEqual([false, false]);
  });
});
