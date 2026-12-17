import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Session } from '../src/types/session.js';

// Archive (Dec 17 2026): HISTORY's "Archived" lists only sessions archived on purpose (`archived_at`), with
// the room they came from; a plain kill (the old `archived` flag) lists with the rest, and a resume takes a
// session out of Archived. A temp APP_USER_DATA keeps this off the real sessions.db; a missing native
// binding skips (see dbMigrateSession.test.ts).
let tmpRoot: string;
let db: typeof import('../server/db.js') | null = null;

function makeSession(id: string, archived: number): Session {
  return {
    sessionId: id, projectPath: '/tmp/archive-proj', projectName: 'archive-proj', title: id,
    status: 'ended', animationState: 'idle', emote: null, startedAt: 1_000, lastActivityAt: 1_000, endedAt: 2_000,
    currentPrompt: '', promptHistory: [], toolUsage: {}, totalToolCalls: 0, events: [], archived,
  } as unknown as Session;
}

beforeAll(async () => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'aasc-db-archive-test-'));
  process.env.APP_USER_DATA = tmpRoot;
  try {
    db = await import('../server/db.js');
  } catch {
    db = null;
    return;
  }
  db.upsertSession(makeSession('plain-live', 0));
  db.upsertSession(makeSession('plain-killed', 1));
  db.upsertSession(makeSession('archived-room', 1));
  db.upsertSession(makeSession('archived-none', 1));
  db.markSessionArchive('archived-room', { id: 'r1', name: 'Backend', path: 'Exmouth › Backend' }, 5_000);
  db.markSessionArchive('archived-none', null, 6_000);
});

afterAll(() => {
  db?.closeDb();
  rmSync(tmpRoot, { recursive: true, force: true });
});

const ids = (archived?: string) => (db!.searchSessions(archived ? { archived } : {}).sessions.map((s) => s.id).sort());

describe('sessions archive_room', () => {
  it('Archived lists deliberate archives only, with their room', (ctx) => {
    if (!db) return ctx.skip();
    expect(ids('true')).toEqual(['archived-none', 'archived-room']);
    const row = db.getSessionRow('archived-room')!;
    expect(row.archived_at).toBe(5_000);
    expect(JSON.parse(row.archive_room!)).toEqual({ id: 'r1', name: 'Backend', path: 'Exmouth › Backend' });
    expect(db.getSessionRow('archived-none')!.archive_room).toBeNull();
  });

  it('a plain kill lists with the rest (not under Archived)', (ctx) => {
    if (!db) return ctx.skip();
    expect(ids()).toEqual(['plain-killed', 'plain-live']);
    expect(ids('all')).toHaveLength(4);
  });

  it('a later upsert of the session keeps the archive mark', (ctx) => {
    if (!db) return ctx.skip();
    db.upsertSession(makeSession('archived-room', 1));
    expect(db.getSessionRow('archived-room')!.archived_at).toBe(5_000);
  });

  it('a resume takes it out of Archived', (ctx) => {
    if (!db) return ctx.skip();
    db.clearSessionArchive('archived-none');
    expect(ids('true')).toEqual(['archived-room']);
    expect(ids()).toContain('archived-none');
  });
});
