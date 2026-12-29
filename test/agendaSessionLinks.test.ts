// A task's linked sessions (Dec 2 2026): what a link or unlink writes, the column, and what a remote device may read.
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { Database } from 'better-sqlite3';
import {
  remoteLinkProblem,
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

// Another paired computer's session (Dec 8 2026): a link names its computer, and the same session id on two
// computers is two links.
describe('links to another computer\'s session', () => {
  const AIR = '0b1c2d3e-0000-4000-8000-00000000a1a1';

  it('keeps the computer, and tells it apart from this computer\'s session with the same id', () => {
    const one = applyAgendaUpdate(base, { linkSession: { sessionId: 's1', title: 'Here' } }, 'then');
    const two = applyAgendaUpdate(one, { linkSession: { sessionId: 's1', title: 'There', computerId: AIR, computer: 'MacBook-Air' } }, NOW);
    expect(two.sessions).toEqual([
      { sessionId: 's1', title: 'Here', linkedAt: 'then' },
      { sessionId: 's1', title: 'There', computerId: AIR, computer: 'MacBook-Air', linkedAt: NOW },
    ]);
    // Linking it again renames that one only.
    expect(applyAgendaUpdate(two, { linkSession: { sessionId: 's1', title: 'Renamed', computerId: AIR, computer: 'Air' } }, NOW).sessions)
      .toEqual([two.sessions![0], { ...two.sessions![1], title: 'Renamed', computer: 'Air' }]);
  });

  it('unlinks the one named: a bare id is this computer\'s, { sessionId, computerId } the other\'s', () => {
    const t = { ...base, sessions: [
      { sessionId: 's1', title: 'Here', linkedAt: 'x' },
      { sessionId: 's1', title: 'There', computerId: AIR, computer: 'Air', linkedAt: 'y' },
    ] };
    expect(applyAgendaUpdate(t, { unlinkSession: 's1' }, NOW).sessions).toEqual([t.sessions[1]]);
    expect(applyAgendaUpdate(t, { unlinkSession: { sessionId: 's1', computerId: AIR } }, NOW).sessions).toEqual([t.sessions[0]]);
  });

  it('reads back from the column with its computer; a computer name without an id is dropped', () => {
    expect(parseAgendaSessions(JSON.stringify([{ sessionId: 's1', title: 'T', computerId: AIR, computer: 'Air', linkedAt: 'x' }])))
      .toEqual([{ sessionId: 's1', title: 'T', computerId: AIR, computer: 'Air', linkedAt: 'x' }]);
    expect(parseAgendaSessions(JSON.stringify([{ sessionId: 's1', title: 'T', computer: 'Air', linkedAt: 'x' }])))
      .toEqual([{ sessionId: 's1', title: 'T', linkedAt: 'x' }]);
  });

  it('is never sent to a remote device, even when a session there has the same id', () => {
    const t = { ...base, sessions: [{ sessionId: 'shared', title: 'There', computerId: AIR, computer: 'Air', linkedAt: 'x' }] };
    expect(agendaForClient([t], false, () => true)[0]).not.toHaveProperty('sessions');
    expect(agendaForClient([t], true, () => false)).toEqual([t]);
  });
});

// Dec 19 2026: the phone's Link, ✕ and "Queue in a session…" answered 403 for every remote device. A remote device may
// now change a link only to a session of this computer that it may see; anything else is a 404 (hidden is 404).
describe('remoteLinkProblem', () => {
  const canSee = (id: string) => id === 'shared';

  it('lets a remote device link and unlink a session it may see', () => {
    expect(remoteLinkProblem({ linkSession: { sessionId: 'shared', title: 'S' } }, canSee)).toBeNull();
    expect(remoteLinkProblem({ unlinkSession: 'shared' }, canSee)).toBeNull();
    expect(remoteLinkProblem({ unlinkSession: { sessionId: 'shared' } }, canSee)).toBeNull();
  });

  it('answers 404 for a session it may not see, linking or unlinking', () => {
    expect(remoteLinkProblem({ linkSession: { sessionId: 'hidden', title: 'H' } }, canSee)?.status).toBe(404);
    expect(remoteLinkProblem({ unlinkSession: 'hidden' }, canSee)?.status).toBe(404);
  });

  it('refuses a link to another computer\'s session: those are this computer\'s own notes', () => {
    expect(remoteLinkProblem({ linkSession: { sessionId: 'shared', title: 'S', computerId: 'c1' } }, canSee)?.status).toBe(404);
    expect(remoteLinkProblem({ unlinkSession: { sessionId: 'shared', computerId: 'c1' } }, canSee)?.status).toBe(404);
  });

  // Security review, Dec 19 2026: adding past the limit drops the oldest link, which a phone may not see.
  it('refuses a new link on a full task (409), so a phone can never push out links it can\'t see', () => {
    const full = Array.from({ length: MAX_AGENDA_SESSION_LINKS }, (_, i) => ({ sessionId: `h${i}`, title: 'H', linkedAt: NOW }));
    expect(remoteLinkProblem({ linkSession: { sessionId: 'shared', title: 'S' } }, canSee, full)?.status).toBe(409);
    // Relinking one already there adds nothing, so it may.
    const withShared = [...full.slice(1), { sessionId: 'shared', title: 'S', linkedAt: NOW }];
    expect(remoteLinkProblem({ linkSession: { sessionId: 'shared', title: 'S2' } }, canSee, withShared)).toBeNull();
    expect(remoteLinkProblem({ unlinkSession: 'shared' }, canSee, withShared)).toBeNull();
  });

  it('has nothing to say about an edit that names no session', () => {
    expect(remoteLinkProblem({ title: 'x' }, canSee)).toBeNull();
  });
});

describe('agendaForClient: a session’s note (Dec 29 2026)', () => {
  const link = (sessionId: string, computerId?: string) => ({ sessionId, title: sessionId, linkedAt: 'x', ...(computerId ? { computerId, computer: 'Mini' } : {}) });
  const noteFor = (sessions: ReturnType<typeof link>[] | undefined, local = false) =>
    agendaForClient([{ ...base, startedAt: 's', statusNote: 'which plan?', ...(sessions ? { sessions } : {}) }], local, (id) => id === 'shared')[0].statusNote;
  it('reaches a remote device only when it may see every linked session', () => {
    expect(noteFor([link('shared')])).toBe('which plan?');
    expect(noteFor([link('shared'), link('hidden')])).toBeUndefined();
    expect(noteFor([link('hidden')])).toBeUndefined();
    expect(noteFor([link('shared'), link('shared', 'c1')])).toBeUndefined();
    expect(noteFor(undefined)).toBeUndefined();
    expect(noteFor([link('hidden')], true)).toBe('which plan?');
  });
});
