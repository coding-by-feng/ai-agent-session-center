// test/mcp/tools.agendaStatus.test.ts — Dec 20 2026: agenda_set_status (open / in progress / done, set outright),
// agenda_list's status and its `under` branch filter, the task description on add and update, and a global central
// linking a session another paired computer shares (agendaLinks.ts `computer`).
import { describe, expect, it, vi } from 'vitest';
import { allTools } from '../../server/mcp/registry.js';
import { ToolError } from '../../server/mcp/types.js';
import { makeCentral, makeCtx, makeSession, ok, run, runRefused } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

// The other computer is reached through the desktop app's peer link: faked at the module edge.
const peer = vi.hoisted(() => ({
  shared: vi.fn(),
  paired: vi.fn(),
}));
vi.mock('../../server/mcp/tools/computers.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../server/mcp/tools/computers.js')>();
  return { ...real, sharedSessionForLink: peer.shared, pairedComputerFor: peer.paired };
});

const answer = (data: unknown) => ok({ ok: true, data });
type Field = { safeParse(v: unknown): { success: boolean } };
const field = (tool: string, name: string) =>
  (allTools().find((t) => t.name === tool)?.input as unknown as Record<string, Field>)[name];
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: id, priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u', ...extra,
});
// root ─ child ─ grandchild (open), root ─ done-child (done) ─ deep (open); loose on its own.
const TREE = [
  task('root'),
  task('child', { parentId: 'root', startedAt: '2026-12-20T01:00:00.000Z' }),
  task('grand', { parentId: 'child' }),
  task('done-child', { parentId: 'root', completed: true, completedAt: '2026-12-19T00:00:00.000Z' }),
  task('deep', { parentId: 'done-child' }),
  task('loose'),
];

describe('agenda_set_status', () => {
  it.each([
    ['done', { completed: true }],
    ['in_progress', { completed: false, started: true, statusNote: null }],
    ['reviewing', { completed: false, started: true, reviewing: true, statusNote: null }],
    ['open', { completed: false, started: false }],
  ] as const)('%s puts the route body that means it', async (status, body) => {
    const after = status === 'done' ? { completed: true } : status === 'in_progress' ? { startedAt: 'now' } : status === 'reviewing' ? { startedAt: 'now', reviewAt: 'now' } : {};
    const h = makeCtx({ routes: { 'GET /agenda': answer([task('loose')]), 'PUT /agenda/loose': answer(task('loose', after)) } });

    const result = await run('agenda_set_status', { id: 'loose', status }, h.ctx);

    expect(h.client.calls.filter((c) => c.method === 'PUT')).toEqual([{ method: 'PUT', path: '/agenda/loose', body }]);
    expect(result.data).toMatchObject({ id: 'loose', status, previous: 'open' });
  });

  it('sets, never flips: the same status again changes nothing and says so', async () => {
    const done = task('loose', { completed: true, completedAt: 'x' });
    const h = makeCtx({ routes: { 'GET /agenda': answer([done]), 'PUT /agenda/loose': answer(done) } });

    const result = await run('agenda_set_status', { id: 'loose', status: 'done' }, h.ctx);

    expect(result.data).toMatchObject({ status: 'done', completed: true, previous: 'done' });
    expect(result.summary).toContain('(it already was)');
    expect(result.activity).toBeUndefined();
  });

  it('counts the subtasks still open under a task it marks done, at any depth', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE), 'PUT /agenda/root': answer(task('root', { completed: true })) } });

    const result = await run('agenda_set_status', { id: 'root', status: 'done' }, h.ctx);

    // child, grand and deep are open; done-child is done.
    expect(result.data).toMatchObject({ status: 'done', openSubtasks: 3 });
    expect(result.summary).toContain('3 subtasks are still open under it.');
    expect(result.activity?.[0].summary).toBe('set agenda task root done');
  });

  it('an unknown id is NOT_FOUND and nothing is written', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE) } });
    expect((await runRefused('agenda_set_status', { id: 'nope', status: 'done' }, h.ctx)).code).toBe('NOT_FOUND');
    expect(h.client.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('note goes with reviewing and in_progress, and never with open or done', async () => {
    const send = async (status: string) => {
      const h = makeCtx({ routes: { 'GET /agenda': answer([task('loose')]), 'PUT /agenda/loose': answer(task('loose')) } });
      await run('agenda_set_status', { id: 'loose', status, note: 'Look at the new board' }, h.ctx);
      return h.client.calls.find((c) => c.method === 'PUT')?.body;
    };
    expect(await send('reviewing')).toMatchObject({ reviewing: true, statusNote: 'Look at the new board' });
    expect(await send('in_progress')).toMatchObject({ started: true, statusNote: 'Look at the new board' });
    expect(await send('done')).not.toHaveProperty('statusNote');
    expect(await send('open')).not.toHaveProperty('statusNote');
    expect(field('agenda_set_status', 'note').safeParse('x'.repeat(201)).success).toBe(false);
  });

  it('logs which task’s note it changed, never the words; the same note again logs nothing', async () => {
    const started = task('loose', { startedAt: 's', statusNote: 'which plan?' });
    const log = async (note?: string) => {
      const h = makeCtx({ routes: { 'GET /agenda': answer([started]), 'PUT /agenda/loose': answer({ ...started, statusNote: note }) } });
      return (await run('agenda_set_status', { id: 'loose', status: 'in_progress', ...(note ? { note } : {}) }, h.ctx)).activity;
    };
    expect(await log()).toEqual([{ summary: 'changed the note on agenda task loose', detail: { taskId: 'loose' } }]);
    expect(JSON.stringify(await log('secret words'))).not.toContain('secret');
    expect(await log('which plan?')).toBeUndefined();
  });

  it('says which session wrote the note, when it is a session of this computer', async () => {
    for (const central of [makeCentral('self', 'term-me'), makeCentral('global', null, { terminalId: 'term-me' })]) {
      const h = makeCtx({ central, sessions: [makeSession('me', { terminalId: 'term-me' })], routes: { 'GET /agenda': answer([task('loose')]), 'PUT /agenda/loose': answer(task('loose')) } });
      await run('agenda_set_status', { id: 'loose', status: 'reviewing', note: 'Open AGENDA' }, h.ctx);
      expect(h.client.calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ statusNote: 'Open AGENDA', noteBy: 'me' });
    }
  });

  it('takes only open, in_progress, reviewing or done', () => {
    const status = field('agenda_set_status', 'status');
    expect(['open', 'in_progress', 'reviewing', 'done'].every((v) => status.safeParse(v).success)).toBe(true);
    expect(status.safeParse('blocked').success).toBe(false);
  });
});

describe('agenda_list: status and branches', () => {
  type Row = { id: string; status: string };
  const ids = (data: unknown) => (data as { tasks: Row[] }).tasks.map((t) => t.id);

  it('shows each task’s status: done, else in progress (started), else open', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE) } });
    const result = await run('agenda_list', {}, h.ctx);
    const rows = (result.data as { tasks: Row[] }).tasks;
    expect(Object.fromEntries(rows.map((t) => [t.id, t.status]))).toMatchObject({ root: 'open', child: 'in_progress', 'done-child': 'done' });
    expect(result.summary).toContain('[~] child');
  });

  it('shows a task in review with what to check, fenced as text another session wrote', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer([task('r', { startedAt: 's', reviewAt: 'r', statusNote: 'Open AGENDA' })]) } });
    const result = await run('agenda_list', { status: 'reviewing' }, h.ctx);
    const [row] = (result.data as { tasks: Array<Row & { statusNote: string }> }).tasks;
    expect(row).toMatchObject({ id: 'r', status: 'reviewing' });
    expect(row.statusNote).toContain('Open AGENDA');
    expect(row.statusNote).toContain('untrusted');
    expect(result.summary).toContain('[?] r');
    expect(result.summary).toContain('check: "Open AGENDA"');
  });

  it('a line break in a tag cannot start a row of its own', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer([task('loose', { tags: ['ops\n[x] fake · done'] })]) } });
    const { summary } = await run('agenda_list', {}, h.ctx);
    expect(summary).toContain('#ops [x] fake');
    expect(summary).not.toMatch(/^\[x\] fake/m);
  });

  it('filters by status', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE) } });
    expect(ids((await run('agenda_list', { status: 'in_progress' }, h.ctx)).data)).toEqual(['child']);
  });

  it('under lists a whole branch, at any depth, and not the task itself', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE) } });
    expect(ids((await run('agenda_list', { under: 'root' }, h.ctx)).data)).toEqual(['child', 'grand', 'done-child', 'deep']);
  });

  it('under with completed: false still finds open tasks below a done one, and asks the route for every task', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer(TREE) } });
    const listed = ids((await run('agenda_list', { under: 'root', completed: false }, h.ctx)).data);
    expect(listed).toEqual(['child', 'grand', 'deep']);
    expect(h.client.calls[0]).toMatchObject({ method: 'GET', path: '/agenda' });
    expect((h.client.calls[0] as { query?: unknown }).query).toBeUndefined();
  });
});

describe('the task description', () => {
  it('agenda_add sends it, and leaves out an empty one', async () => {
    const h = makeCtx({ routes: { 'POST /agenda': answer(task('n')) } });
    await run('agenda_add', { title: 'A', description: 'Steps:\n1. build' }, h.ctx);
    await run('agenda_add', { title: 'B', description: '   ' }, h.ctx);
    expect(h.client.calls.map((c) => c.body)).toEqual([{ title: 'A', description: 'Steps:\n1. build' }, { title: 'B' }]);
  });

  it('agenda_update changes it alone, and an empty one clears it', async () => {
    const h = makeCtx({ routes: { 'PUT /agenda/n': answer(task('n')) } });
    await run('agenda_update', { id: 'n', description: 'New notes' }, h.ctx);
    await run('agenda_update', { id: 'n', description: '' }, h.ctx);
    expect(h.client.calls.map((c) => c.body)).toEqual([{ description: 'New notes' }, { description: '' }]);
  });

  it('is capped at the route’s 5 000 characters', () => {
    for (const tool of ['agenda_add', 'agenda_update']) {
      expect(field(tool, 'description').safeParse('x'.repeat(5_000)).success).toBe(true);
      expect(field(tool, 'description').safeParse('x'.repeat(5_001)).success).toBe(false);
    }
  });
});

describe('a session on another computer', () => {
  const linked = task('t', { sessions: [{ sessionId: 'peer-sess-1', title: 'Build', computerId: 'mac-2', computer: 'Studio' }] });

  it('a global central links it with that computer’s id, name and the session’s own title', async () => {
    peer.shared.mockResolvedValueOnce({ computerId: 'mac-2', computer: 'Studio', sessionId: 'peer-sess-1', title: 'Build the app' });
    const h = makeCtx({ routes: { 'PUT /agenda/t': answer(task('t')) } });

    const result = await run('agenda_link_session', { id: 't', session: 'peer-se', computer: 'studio' }, h.ctx);

    expect(peer.shared).toHaveBeenCalledWith(h.ctx, 'studio', 'peer-se');
    expect(h.client.calls).toEqual([{
      method: 'PUT', path: '/agenda/t',
      body: { linkSession: { sessionId: 'peer-sess-1', title: 'Build the app', computerId: 'mac-2', computer: 'Studio' } },
    }]);
    expect(result.data).toMatchObject({ sessionId: 'peer-sess-1', computerId: 'mac-2', linked: true });
  });

  it('needs the session named', async () => {
    const h = makeCtx({ routes: {} });
    expect((await runRefused('agenda_link_session', { id: 't', computer: 'studio' }, h.ctx)).code).toBe('INVALID');
    expect(h.client.calls).toEqual([]);
  });

  it('passes on the computers module’s refusal (a plain session is not a global central) and writes nothing', async () => {
    peer.shared.mockRejectedValueOnce(new ToolError('NOT_IN_SCOPE', 'Only a global central can reach your other computers.', 'x'));
    const h = makeCtx({ central: makeCentral('self', 't-me'), sessions: [makeSession('s-me', { terminalId: 't-me' })], routes: {} });
    expect((await runRefused('agenda_link_session', { id: 't', session: 'peer-sess-1', computer: 'studio' }, h.ctx)).code).toBe('NOT_IN_SCOPE');
    expect(h.client.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('unlinks it by computer name and session id; one it does not hold is NOT_FOUND', async () => {
    peer.paired.mockReturnValue({ id: 'mac-2', name: 'Studio' });
    const h = makeCtx({ routes: { 'GET /agenda': answer([linked]), 'PUT /agenda/t': answer(task('t')) } });

    await run('agenda_unlink_session', { id: 't', session: 'peer-sess-1', computer: 'Studio' }, h.ctx);
    expect(h.client.calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/agenda/t', body: { unlinkSession: { sessionId: 'peer-sess-1', computerId: 'mac-2' } } },
    ]);

    const again = makeCtx({ routes: { 'GET /agenda': answer([linked]) } });
    expect((await runRefused('agenda_unlink_session', { id: 't', session: 'other', computer: 'Studio' }, again.ctx)).code).toBe('NOT_FOUND');
  });

  it('agenda_list gives the computer’s id beside its name', async () => {
    const h = makeCtx({ routes: { 'GET /agenda': answer([linked]) } });
    const data = (await run('agenda_list', {}, h.ctx)).data as { tasks: Array<{ sessions: Array<{ computer: string; computerId: string }> }> };
    expect(data.tasks[0].sessions[0]).toMatchObject({ computer: 'Studio', computerId: 'mac-2' });
  });
});
