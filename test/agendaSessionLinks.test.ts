// A task's linked sessions (Dec 2 2026): what a link or unlink writes, the column, and what a remote device may read.
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import {
  applyAgendaUpdate, addAgendaSessionsColumn, agendaForClient, parseAgendaSessions, MAX_AGENDA_SESSION_LINKS,
} from '../server/agendaTaskChanges.js';
import type { AgendaTask } from '../src/types/agenda.js';

const NOW = '2026-12-02T00:00:00.000Z';
const base: AgendaTask = { id: 'a', title: 'T', priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u' };

describe('linking a session', () => {
  it('adds the session with its title and when; like Focus, not a change to the task', () => {
    expect(applyAgendaUpdate(base, { linkSession: { sessionId: 's1', title: 'Fix chip' } }, NOW)).toMatchObject({
      sessions: [{ sessionId: 's1', title: 'Fix chip', linkedAt: NOW }],
      updatedAt: 'u',
    });
  });

  it('links a session once; linking it again keeps its place and takes the newer title', () => {
    const one = applyAgendaUpdate(base, { linkSession: { sessionId: 's1', title: 'Old' } }, 'then');
    const two = applyAgendaUpdate(one, { linkSession: { sessionId: 's2', title: 'B' } }, NOW);
    expect(applyAgendaUpdate(two, { linkSession: { sessionId: 's1', title: 'New' } }, NOW).sessions)
      .toEqual([{ sessionId: 's1', title: 'New', linkedAt: 'then' }, { sessionId: 's2', title: 'B', linkedAt: NOW }]);
  });

  it(`keeps the newest ${MAX_AGENDA_SESSION_LINKS}`, () => {
    let t = base;
    for (let i = 0; i <= MAX_AGENDA_SESSION_LINKS; i++) t = applyAgendaUpdate(t, { linkSession: { sessionId: `s${i}`, title: `S${i}` } }, NOW);
    expect(t.sessions).toHaveLength(MAX_AGENDA_SESSION_LINKS);
    expect(t.sessions?.[0].sessionId).toBe('s1');
  });

  it('unlinks one and leaves the others; the last one gone leaves no field', () => {
    const t = { ...base, sessions: [{ sessionId: 's1', title: 'A', linkedAt: 'x' }, { sessionId: 's2', title: 'B', linkedAt: 'y' }] };
    expect(applyAgendaUpdate(t, { unlinkSession: 's1' }, NOW).sessions).toEqual([{ sessionId: 's2', title: 'B', linkedAt: 'y' }]);
    expect(applyAgendaUpdate({ ...t, sessions: [t.sessions[0]] }, { unlinkSession: 's1' }, NOW)).not.toHaveProperty('sessions');
  });

  it('an edit that names no session leaves the links alone', () => {
    const t = { ...base, sessions: [{ sessionId: 's1', title: 'A', linkedAt: 'x' }] };
    expect(applyAgendaUpdate(t, { title: 'N' }, NOW).sessions).toEqual(t.sessions);
    expect(applyAgendaUpdate(t, { title: 'N' }, NOW)).not.toHaveProperty('linkSession');
  });
});

describe('the stored links', () => {
  it('read back from the column, and anything malformed reads as none', () => {
    expect(parseAgendaSessions('[{"sessionId":"s1","title":"A","linkedAt":"x"}]')).toEqual([{ sessionId: 's1', title: 'A', linkedAt: 'x' }]);
    for (const bad of [null, '', 'nope', '{}', '[1]', '[{"sessionId":2}]']) expect(parseAgendaSessions(bad)).toBeUndefined();
    expect(parseAgendaSessions('[]')).toBeUndefined();
  });

  it('the column is added to an old database once, keeping its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE agenda_tasks (id TEXT); INSERT INTO agenda_tasks VALUES ('a')");
    addAgendaSessionsColumn(db as unknown as Database);
    addAgendaSessionsColumn(db as unknown as Database);
    expect(db.prepare('SELECT * FROM agenda_tasks').all().map((r) => ({ ...r }))).toEqual([{ id: 'a', sessions: null }]);
  });
});

// A remote device sees only shared sessions (session-visibility.md): a link must not name one it may not see.
describe('agendaForClient', () => {
  const linked = { ...base, sessions: [{ sessionId: 'shared', title: 'Shared', linkedAt: 'x' }, { sessionId: 'hidden', title: 'Secret', linkedAt: 'y' }] };
  const seen = (id: string) => id === 'shared';

  it('this computer gets every link', () => {
    expect(agendaForClient([linked], true, seen)).toEqual([linked]);
  });

  it('a remote device gets only the links to sessions it may see', () => {
    expect(agendaForClient([linked], false, seen)[0].sessions).toEqual([{ sessionId: 'shared', title: 'Shared', linkedAt: 'x' }]);
    expect(agendaForClient([{ ...linked, sessions: [linked.sessions[1]] }], false, seen)[0]).not.toHaveProperty('sessions');
    expect(agendaForClient([base], false, seen)).toEqual([base]);
  });
});
