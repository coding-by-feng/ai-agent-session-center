/**
 * The REAL SQLite storage path for the shared queue.
 *
 * The codec tests cover encode/decode in isolation; this covers that the
 * table, the prepared statements and the cascade actually work against a live
 * better-sqlite3 database — the integration the codec tests cannot reach.
 *
 * `APP_USER_DATA` is redirected to a throwaway directory BEFORE importing
 * db.ts, because db.ts resolves its path and opens the database at module
 * scope. Without that, this suite would read and write the user's real
 * sessions.db.
 *
 * The better-sqlite3 native binding is usually built for ELECTRON's ABI (any
 * `electron:build` leaves it that way), where it cannot load under system
 * Node. Like `test/dbMigrateSession.test.ts`, these skip in that case rather
 * than failing the run. To actually execute them:
 *
 *     npm rebuild better-sqlite3     # switch the binding to the Node ABI
 *     npx vitest run test/sessionQueueDb.test.ts
 *     npm run electron:rebuild       # put it back for the app
 *
 * Unlike the sibling suite, the catch below re-throws anything that is NOT an
 * ABI mismatch. A bare `catch { db = null }` silently converts ANY import
 * failure into a skip — including a typo in the import path, which is exactly
 * how an earlier revision of this file "passed" by skipping 8/8 forever.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const TMP = mkdtempSync(join(tmpdir(), 'aasc-queue-db-'));
process.env.APP_USER_DATA = TMP;

let db: typeof import('../server/db.js') | null = null;

const SID = 'queue-test-session';
const SID2 = 'queue-test-session-2';

beforeAll(async () => {
  try {
    db = await import('../server/db.js');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Only an ABI mismatch is an acceptable reason to skip.
    if (!/NODE_MODULE_VERSION|was compiled against a different Node\.js version/.test(msg)) {
      throw err;
    }
    db = null;
  }
});

afterAll(() => {
  db?.closeDb();
  rmSync(TMP, { recursive: true, force: true });
});

describe('sent_messages (live SQLite)', () => {
  it('a message under way follows its session to the new id', async (ctx) => {
    if (!db) return ctx.skip();
    const { sqliteSentMessageStore } = await import('../server/untakenPrompts.js');
    const store = sqliteSentMessageStore(db.dbHandle());
    store.put({ key: 'phone-move', sessionId: SID, text: 'hi', images: [], at: 1 });
    db.migrateSessionId(SID, SID2);
    expect(store.all().find((m) => m.key === 'phone-move')?.sessionId).toBe(SID2);
    store.remove('phone-move');
  });
});

describe('session_queues table (live SQLite)', () => {
  beforeEach(() => {
    if (!db) return;
    db.deleteSessionQueue(SID);
    db.deleteSessionQueue(SID2);
  });

  it('returns null for a session the server has never heard of', (ctx) => {
    if (!db) return ctx.skip();
    // Distinct from "an empty queue" — this is what makes the client seed
    // from its local IndexedDB instead of blanking a queue the user can see.
    expect(db.getSessionQueue(SID)).toBeNull();
  });

  it('persists and reads back a full queue item through SQLite', (ctx) => {
    if (!db) return ctx.skip();
    const item = {
      id: 42, sessionId: SID, text: 'run the tests', position: 0,
      createdAt: 1700000000000, type: 'loop', intervalMs: 300000,
      beforeChain: [{ id: 1, text: 'setup' }],
      images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,AAAA' }],
    };
    db.upsertSessionQueue(SID, [item], null);
    expect(db.getSessionQueue(SID)!.items).toEqual([item]);
  });

  it('persists automation alongside the items', (ctx) => {
    if (!db) return ctx.skip();
    const automation = { paused: true, autoSend: false, autoEnter: true };
    db.upsertSessionQueue(SID, [{ id: 1 }], automation);
    const got = db.getSessionQueue(SID)!;
    expect(got.automation).toEqual(automation);
    expect(got.items).toEqual([{ id: 1 }]);
  });

  it('upsert REPLACES rather than appending', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSessionQueue(SID, [{ id: 1 }, { id: 2 }], null);
    db.upsertSessionQueue(SID, [{ id: 3 }], null);
    expect(db.getSessionQueue(SID)!.items).toEqual([{ id: 3 }]);
  });

  it('stores an explicitly empty queue as a real record', (ctx) => {
    if (!db) return ctx.skip();
    // A clear on one device has to propagate; if this read back as null the
    // other device would re-seed and resurrect the deleted items.
    db.upsertSessionQueue(SID, [], null);
    expect(db.getSessionQueue(SID)!.items).toEqual([]);
  });

  it('keeps sessions independent', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSessionQueue(SID, [{ id: 1 }], null);
    db.upsertSessionQueue(SID2, [{ id: 2 }], null);
    expect(db.getSessionQueue(SID)!.items).toEqual([{ id: 1 }]);
    expect(db.getSessionQueue(SID2)!.items).toEqual([{ id: 2 }]);
  });

  it('getAllSessionQueues returns every queue, for one-shot boot hydration', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSessionQueue(SID, [{ id: 1 }], null);
    db.upsertSessionQueue(SID2, [{ id: 2 }], null);
    const ids = db.getAllSessionQueues().map((q) => q.sessionId);
    expect(ids).toContain(SID);
    expect(ids).toContain(SID2);
  });

  it('deleteSessionCascade drops the queue too', (ctx) => {
    if (!db) return ctx.skip();
    // session_queues has no FK to sessions (it can be written before the
    // session row exists), so without the explicit delete it would outlive
    // the session forever.
    db.upsertSessionQueue(SID, [{ id: 1 }], null);
    db.deleteSessionCascade(SID);
    expect(db.getSessionQueue(SID)).toBeNull();
  });

  it('follows its session to a new id, with its version, so the windows can go on saving', (ctx) => {
    if (!db) return ctx.skip();
    const { updatedAt } = db.upsertSessionQueue(SID, [{ id: 1 }], { autoSend: false });
    db.migrateSessionId(SID, SID2);
    expect(db.getSessionQueue(SID)).toBeNull();
    expect(db.getSessionQueue(SID2)).toEqual({ sessionId: SID2, items: [{ id: 1 }], automation: { autoSend: false }, updatedAt });
  });

  it('joins the queue already stored under the new id, as every window does, and says so', (ctx) => {
    if (!db) return ctx.skip();
    const before = db.upsertSessionQueue(SID2, [{ id: 2, position: 0 }, { id: 3, position: 1, text: 'as it was' }], { autoSend: false });
    db.upsertSessionQueue(SID, [{ id: 3, position: 0, text: 'edited since' }, { id: 1, position: 1 }], { autoSend: true });
    const joined = db.migrateSessionId(SID, SID2);
    expect(joined).toEqual({
      sessionId: SID2,
      items: [{ id: 2, position: 0 }, { id: 3, position: 1, text: 'edited since' }, { id: 1, position: 2 }],
      automation: { autoSend: false },
      updatedAt: expect.any(Number),
    });
    // Another list than either window copy: a save built on one of them is refused, and merged.
    expect(joined!.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(db.getSessionQueue(SID2)).toEqual(joined);
    expect(db.getSessionQueue(SID)).toBeNull();
  });

  it('tells the queue the new id had when the old one had none, and nothing when the new id had none', (ctx) => {
    if (!db) return ctx.skip();
    const there = db.upsertSessionQueue(SID2, [{ id: 2 }], null);
    expect(db.migrateSessionId(SID, SID2)).toEqual(there);
    db.deleteSessionQueue(SID2);
    db.upsertSessionQueue(SID, [{ id: 1 }], null);
    expect(db.migrateSessionId(SID, SID2)).toBeNull();
    expect(db.getSessionQueue(SID2)!.items).toEqual([{ id: 1 }]);
  });

  it('puts a restored queue under its new card and drops the copies it came from, in one step', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSessionQueue(SID, [{ id: 1 }, { id: 2 }], null);
    const record = db.replaceSessionQueue(SID2, [SID, 'never-heard-of', SID2], [{ id: 2 }], { autoSend: false });
    expect(record).toEqual({ sessionId: SID2, items: [{ id: 2 }], automation: { autoSend: false }, updatedAt: expect.any(Number) });
    expect(db.getSessionQueue(SID2)).toEqual(record);
    expect(db.getSessionQueue(SID)).toBeNull();
  });

  it('finds the queues with a prompt that was being sent when AASC stopped', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSessionQueue(SID, [{ id: 1, text: 'a', send: { id: 'x', state: 'sending', at: 1 } }], null);
    // The words in a prompt are no mark: JSON escapes their quotes.
    db.upsertSessionQueue(SID2, [{ id: 2, text: 'write {"state":"sending"} to the file', send: { id: 'y', state: 'not-taken', at: 1 } }], null);
    expect(db.getQueuesBeingSent().map((q) => q.sessionId)).toEqual([SID]);
  });
});
