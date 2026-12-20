// test/mcp/tools.agendaRooms.test.ts — agenda tasks filed by room (Dec 18 2026): a room central reaches only its room
// tree's tasks, adds are filed under the caller's room, a plain session links only itself, and agenda_list shows each
// task's room and linked sessions (status only for sessions in scope). tools/agendaReach.ts, agendaLinks.ts.
import { describe, expect, it, vi } from 'vitest';
import { makeCentral, makeCtx, makeRoom, makeSession, ok, run, runRefused } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const answer = (data: unknown) => ok({ ok: true, data });
const ex = makeRoom('ex', ['s-ex'], 'Exmouth');
const dep = { ...makeRoom('dep', ['s-dep'], 'Deploy'), parentId: 'ex' };
const other = makeRoom('aasc', ['s-aasc'], 'AASC');
const rooms = [ex, dep, other];
const sessions = [
  makeSession('s-ex', { title: 'Exmouth work', status: 'working', terminalId: 't-ex' }),
  makeSession('s-dep', { title: 'Deploy run', status: 'idle', terminalId: 't-dep' }),
  makeSession('s-aasc', { title: 'AASC work', status: 'waiting', terminalId: 't-aasc' }),
];
const task = (id: string, room?: unknown, extra: Record<string, unknown> = {}) => ({
  id, title: id, priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u', ...(room ? { room } : {}), ...extra,
});
const TASKS = [
  task('t-dep', { id: 'dep', name: 'Deploy', ancestors: [{ id: 'ex', name: 'Exmouth' }] }, {
    sessions: [{ sessionId: 's-dep', title: 'Deploy run', linkedAt: 'x' }, { sessionId: 's-aasc', title: 'AASC work', linkedAt: 'y' }],
  }),
  task('t-aasc', { id: 'aasc', name: 'AASC' }),
  task('t-loose'),
];
const roomCentral = makeCentral('room', 'ex');
const selfSeat = (terminal: string) => makeCentral('self', terminal);

describe('a room central and the agenda', () => {
  it('lists only its room tree’s tasks, each with its room path', async () => {
    const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
    const data = (await run('agenda_list', {}, h.ctx)).data as { tasks: Array<{ id: string; room: string | null }> };
    expect(data.tasks.map((t) => [t.id, t.room])).toEqual([['t-dep', 'Exmouth › Deploy']]);
  });

  it('shows a linked session’s status only when that session is in its scope', async () => {
    const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
    const data = (await run('agenda_list', {}, h.ctx)).data as { tasks: Array<{ sessions: Array<{ sessionId: string; status: string | null; room: string | null }> }> };
    expect(data.tasks[0].sessions.map((l) => [l.sessionId, l.status, l.room])).toEqual([
      ['s-dep', 'idle', 'Exmouth › Deploy'],
      ['s-aasc', null, null],
    ]);
  });

  it('a task in another room is NOT_FOUND for every write, and nothing is sent', async () => {
    for (const [tool, args] of [
      ['agenda_update', { id: 't-aasc', priority: 'high' }],
      ['agenda_toggle', { id: 't-aasc' }],
      ['agenda_set_status', { id: 't-aasc', status: 'done' }],
      ['agenda_link_session', { id: 't-aasc', session: 's-ex' }],
    ] as const) {
      const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
      expect((await runRefused(tool, args, h.ctx)).code).toBe('NOT_FOUND');
      expect(h.client.calls.every((c) => c.method === 'GET')).toBe(true);
    }
  });

  it('files a new task under its own room, or a sub-room it names; never outside', async () => {
    const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'POST /agenda': answer(task('n')) } });
    await run('agenda_add', { title: 'A' }, h.ctx);
    await run('agenda_add', { title: 'B', roomId: 'dep' }, h.ctx);
    expect(h.client.calls.map((c) => (c.body as { roomId?: string }).roomId)).toEqual(['ex', 'dep']);
    // Outside its tree reads as unknown (INVALID), the same as a made-up id: no yes/no about other rooms.
    expect((await runRefused('agenda_add', { title: 'C', roomId: 'aasc' }, h.ctx)).code).toBe('INVALID');
    expect((await runRefused('agenda_add', { title: 'D', roomId: 'nope' }, h.ctx)).code).toBe('INVALID');
  });

  it('cannot move a task to Ungrouped (out of its own reach)', async () => {
    const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
    expect((await runRefused('agenda_update', { id: 't-dep', roomId: null }, h.ctx)).code).toBe('NOT_IN_SCOPE');
  });
});

describe('a global central and the agenda', () => {
  it('sees every task, files where told, and links any session in scope', async () => {
    const h = makeCtx({ rooms, sessions, routes: { 'GET /agenda': answer(TASKS), 'PUT /agenda/t-loose': answer(task('t-loose')) } });
    const data = (await run('agenda_list', { roomId: 'ex' }, h.ctx)).data as { count: number; total: number };
    expect([data.count, data.total]).toEqual([1, 3]);
    await run('agenda_update', { id: 't-loose', roomId: 'aasc' }, h.ctx);
    await run('agenda_link_session', { id: 't-loose', session: 's-aasc' }, h.ctx);
    expect(h.client.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
      { roomId: 'aasc' },
      { linkSession: { sessionId: 's-aasc', title: 'AASC work' } },
    ]);
  });

  it('unlinks a session that has ended, by the id the task lists', async () => {
    const gone = [task('t-old', undefined, { sessions: [{ sessionId: 's-gone', title: 'Old', linkedAt: 'x' }] })];
    const h = makeCtx({ rooms, sessions, routes: { 'GET /agenda': answer(gone), 'PUT /agenda/t-old': answer(task('t-old')) } });
    await run('agenda_unlink_session', { id: 't-old', session: 's-gone' }, h.ctx);
    expect(h.client.calls.at(-1)).toMatchObject({ method: 'PUT', body: { unlinkSession: 's-gone' } });
    const list = (await run('agenda_list', {}, makeCtx({ rooms, sessions, routes: { 'GET /agenda': answer(gone) } }).ctx)).data as { tasks: Array<{ sessions: Array<{ status: string | null }> }> };
    expect(list.tasks[0].sessions[0].status).toBe('ended');
  });
});

describe('a plain session and the agenda (the /aasc-agenda skill)', () => {
  it('links itself, with no session named', async () => {
    const h = makeCtx({ central: selfSeat('t-dep'), rooms, sessions, routes: { 'PUT /agenda/t-dep': answer(task('t-dep')) } });
    const result = await run('agenda_link_session', { id: 't-dep' }, h.ctx);
    expect(h.client.calls).toEqual([{ method: 'PUT', path: '/agenda/t-dep', body: { linkSession: { sessionId: 's-dep', title: 'Deploy run' } } }]);
    expect(result.data).toMatchObject({ sessionId: 's-dep', linked: true });
  });

  it('never links or unlinks another session', async () => {
    const h = makeCtx({ central: selfSeat('t-dep'), rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
    expect((await runRefused('agenda_link_session', { id: 't-dep', session: 's-aasc' }, h.ctx)).code).toBe('NOT_IN_SCOPE');
    expect((await runRefused('agenda_unlink_session', { id: 't-dep', session: 's-aasc' }, h.ctx)).code).toBe('NOT_IN_SCOPE');
    expect(h.client.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('files a task it adds under the room its own card is in', async () => {
    const h = makeCtx({ central: selfSeat('t-dep'), rooms, sessions, routes: { 'POST /agenda': answer(task('n')) } });
    await run('agenda_add', { title: 'Ship it' }, h.ctx);
    expect(h.client.calls[0].body).toEqual({ title: 'Ship it', roomId: 'dep' });
  });

  it('has the agenda tools the skill needs, and not agenda_delete', async () => {
    const { toolsFor } = await import('../../server/mcp/registry.js');
    const names = toolsFor(selfSeat('t-dep'), 6).map((t) => t.name).filter((n) => n.startsWith('agenda_')).sort();
    expect(names).toEqual(['agenda_add', 'agenda_link_session', 'agenda_list', 'agenda_set_status', 'agenda_toggle', 'agenda_unlink_session', 'agenda_update']);
  });
});

describe('room names stay within what the caller may see (review, Dec 18 2026)', () => {
  it('a plain session reads its own room\'s name, and "another room" for the rest', async () => {
    const h = makeCtx({ central: selfSeat('t-dep'), rooms, sessions, routes: { 'GET /agenda': answer(TASKS) } });
    const data = (await run('agenda_list', {}, h.ctx)).data as { tasks: Array<{ id: string; room: string | null; roomId: string | null }> };
    expect(data.tasks.map((t) => [t.id, t.room, t.roomId])).toEqual([
      ['t-dep', 'Deploy', 'dep'],
      ['t-aasc', 'another room', null],
      ['t-loose', null, null],
    ]);
  });

  it('a plain session cannot file into a room it cannot see, and learns nothing about it', async () => {
    const h = makeCtx({ central: selfSeat('t-dep'), rooms, sessions, routes: { 'POST /agenda': answer(task('n')) } });
    const hidden = await runRefused('agenda_add', { title: 'X', roomId: 'aasc' }, h.ctx);
    const madeUp = await runRefused('agenda_add', { title: 'X', roomId: 'nope' }, h.ctx);
    expect([hidden.code, hidden.message]).toEqual([madeUp.code, madeUp.message]);
  });

  it('an out-of-scope linked session reads null whether it is alive or gone', async () => {
    const gone = [task('t-dep', { id: 'dep', name: 'Deploy' }, { sessions: [{ sessionId: 's-gone', title: 'G', linkedAt: 'x' }, { sessionId: 's-aasc', title: 'A', linkedAt: 'y' }] })];
    const h = makeCtx({ central: roomCentral, rooms, sessions, routes: { 'GET /agenda': answer(gone) } });
    const data = (await run('agenda_list', {}, h.ctx)).data as { tasks: Array<{ sessions: Array<{ status: string | null }> }> };
    expect(data.tasks[0].sessions.map((l) => l.status)).toEqual([null, null]);
  });

  it('a room central whose own room is gone adds nothing it could not see again', async () => {
    const h = makeCtx({ central: makeCentral('room', 'gone-room'), rooms, sessions, routes: { 'POST /agenda': answer(task('n')) } });
    expect((await runRefused('agenda_add', { title: 'X' }, h.ctx)).code).toBe('NOT_IN_SCOPE');
  });
});
