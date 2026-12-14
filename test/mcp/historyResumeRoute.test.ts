// test/mcp/historyResumeRoute.test.ts — POST /api/sessions/:id/resume for a history row, asked for by a central that
// the person allowed (the body's `history`): the line it types, what it refuses, and that only one ever opens.
// Every terminal, database read and conversation file here is a stand-in.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getSessionRow: vi.fn(), plan: vi.fn(), launch: vi.fn(), createTerminal: vi.fn(), writeWhenReady: vi.fn(),
  writeToTerminal: vi.fn(), ultracode: vi.fn(), consume: vi.fn(), getTerminals: vi.fn(), find: vi.fn(), kill: vi.fn(), broadcast: vi.fn(), ps: vi.fn(), restore: vi.fn(), note: vi.fn(), handsOff: vi.fn(), wasCentral: vi.fn(),
}));
vi.mock('../../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null), getSessionRow: m.getSessionRow, deleteSession: vi.fn(), default: {},
}));
vi.mock('../../server/historyResume.js', () => ({ planHistoryResume: m.plan }));
vi.mock('../../server/sessionLaunch.js', () => ({ disownSession: vi.fn(), noteSessionOpened: vi.fn(), noteSessionClosed: vi.fn(), moveSessionLaunch: vi.fn(), removeSessionLaunch: vi.fn(), closedOf: () => null, claimRestored: () => null, noteSessionLaunch: m.note, noteSessionHandsOff: m.handsOff, sessionLaunchOf: m.launch }));
vi.mock('../../server/sessionStore.js', async () => ({ ...(await vi.importActual<object>('../../server/sessionStore.js')), findClaudeProcess: m.find }));
vi.mock('../../server/processMonitor.js', async () => ({ ...(await vi.importActual<object>('../../server/processMonitor.js')), terminateProcessTree: m.kill }));
vi.mock('../../server/sshManager.js', async () => ({
  ...(await vi.importActual<object>('../../server/sshManager.js')), createTerminal: m.createTerminal, writeWhenReady: m.writeWhenReady,
  writeToTerminal: m.writeToTerminal, maybeInjectUltracode: m.ultracode, consumePendingLink: m.consume, getTerminals: m.getTerminals,
}));
vi.mock('../../server/mcp/historyOpen.js', async () => ({ ...(await vi.importActual<object>('../../server/mcp/historyOpen.js')), processNames: m.ps }));
vi.mock('../../server/mcp/historyDeps.js', () => ({ historyDeps: () => ({ wasCentral: m.wasCentral }) }));
vi.mock('../../server/mcp/workerRestore.js', () => ({ restoreWorker: m.restore }));
vi.mock('../../server/wsManager.js', async () => ({ ...(await vi.importActual<object>('../../server/wsManager.js')), broadcast: m.broadcast }));

const realKill = process.kill.bind(process);
const guard = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
  if (signal === 0) return realKill(pid, 0);
  throw new Error(`no real process is signalled here (${pid})`);
}) as typeof process.kill);

let server: Server;
let base = '';
let store: typeof import('../../server/sessionStore.js');
let dir = '';
let n = 0;
let ID = '';
const FILE = '1:2:3';

beforeAll(async () => {
  store = await import('../../server/sessionStore.js');
  dir = mkdtempSync(join(tmpdir(), 'aasc-history-route-'));
  const app = express();
  app.use(express.json());
  app.use('/api', (await import('../../server/apiRouter.js')).default);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
});
afterAll(async () => {
  guard.mockRestore();
  rmSync(dir, { recursive: true, force: true });
  await new Promise<void>((r) => server.close(() => r()));
});

const claude = (over: object = {}) => ({ cli: 'claude', command: 'claude', workingDir: dir, permissionMode: 'bypassPermissions', fileId: FILE, codexMode: null, ...over });
const codex = (over: object = {}) => ({ cli: 'codex', command: 'codex --dangerously-bypass-approvals-and-sandbox', workingDir: dir, fileId: FILE, codexMode: null, lastDir: dir, model: 'gpt-5', ...over });
const CODEX = { sandbox: 'workspace-write', approval: 'on-request', network: false, extraRoots: false, reviewer: 'user' };

beforeEach(() => {
  n += 1;
  ID = `0a0b0c0d-2222-4222-8333-${String(n).padStart(12, '0')}`;
  for (const mock of Object.values(m)) mock.mockReset();
  m.getSessionRow.mockReturnValue({ id: ID, project_path: dir, title: 'Channels View Analysis', status: 'ended', source: 'ssh' });
  m.launch.mockReturnValue({ kind: 'session', handsOff: false, permissionMode: null });
  m.plan.mockResolvedValue(claude());
  m.createTerminal.mockResolvedValue(`term-h-${n}`);
  m.getTerminals.mockReturnValue([]);
  m.find.mockReturnValue(null);
  m.ps.mockResolvedValue(false);
  m.wasCentral.mockResolvedValue(false);
});

const ask = (over: object = {}) => ({ title: 'Channels View Analysis', model: null, effort: null, cli: 'claude', folder: dir, fileId: FILE, permissionMode: 'plan', ...over });
async function resume(body: object = {}, central = true, id = ID): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers = { 'Content-Type': 'application/json', ...(central ? { 'x-aasc-client-id': 'mcp:c1' } : {}) };
  const res = await fetch(`${base}/sessions/${id}/resume`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const typed = (): string => String(m.writeWhenReady.mock.calls[0]?.[1] ?? '');

describe('a central’s resume of a history row', () => {
  it.each([
    ['plan', `claude --permission-mode plan`],
    ['default', `claude --permission-mode default`],
    ['bypassPermissions', 'claude --dangerously-skip-permissions'],
  ])('Claude in %s: one command that names its mode, and never a fresh conversation behind it', async (permissionMode, line) => {
    const { status, json } = await resume({ history: ask({ permissionMode }) });
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, terminalId: `term-h-${n}`, newTerminal: true });
    expect(typed().startsWith(`${line} `)).toBe(true);
    expect(typed()).toContain(`--resume '${ID}'`);
    expect(typed()).not.toContain('||');
    expect(typed().match(/--permission-mode|--dangerously/g)).toHaveLength(1);
  });

  it('Codex: the sandbox and approval it was allowed, not the bypass it last ran with', async () => {
    m.plan.mockResolvedValue(codex());
    const { status } = await resume({ history: ask({ cli: 'codex', model: 'gpt-5', permissionMode: null, codex: CODEX }) });
    expect(status).toBe(200);
    expect(typed()).toContain('--sandbox workspace-write --ask-for-approval on-request');
    expect(typed()).toContain(`resume '${ID}'`);
    expect(typed()).not.toMatch(/\|\||bypass/);
    // What the card stores is what a later relaunch starts from.
    expect(store.getSession(`term-h-${n}`)?.sshCommand).toContain('--sandbox workspace-write');
  });

  it('the pin and the remark are on the card from its first moment, and it knows its conversation', async () => {
    await resume({ history: ask({ pinned: true, remark: 'weekly report' }) });
    const first = m.broadcast.mock.calls.map(([v]) => v as { session?: { sessionId?: string; pinned?: boolean; remark?: string } }).find((v) => v.session?.sessionId === `term-h-${n}`);
    expect(first?.session).toMatchObject({ pinned: true, remark: 'weekly report' });
    expect(store.getSession(`term-h-${n}`)).toMatchObject({ launchResumeId: ID, title: 'Channels View Analysis' });
  });

  it('trust is AASC’s to answer only for a folder it knows', async () => {
    await resume({ history: ask({ autoConfirmTrust: false }) });
    expect(m.createTerminal.mock.calls[0][0]).toMatchObject({ autoConfirmTrust: false });
  });

  it.each<[string, () => void, number, string]>([
    ['the conversation file is gone', () => m.plan.mockResolvedValue(null), 409, 'NO_CONVERSATION'],
    ['another file is under that id now', () => m.plan.mockResolvedValue(claude({ fileId: '9:9:9' })), 409, 'CHANGED'],
    ['it runs in another folder now', () => m.plan.mockResolvedValue(claude({ workingDir: tmpdir() })), 409, 'CHANGED'],
    ['its title is another', () => m.getSessionRow.mockReturnValue({ id: ID, project_path: dir, title: 'x --yolo' }), 409, 'CHANGED'],
    ['its model is another', () => m.plan.mockResolvedValue(claude({ model: '--yolo' })), 409, 'CHANGED'],
    ['its effort is another', () => m.plan.mockResolvedValue(claude({ effortLevel: 'max' })), 409, 'CHANGED'],
    ['it called as a central once', () => m.wasCentral.mockResolvedValue(true), 409, 'REFUSED'],
    ['whether it did cannot be read', () => m.wasCentral.mockRejectedValue(new Error('x')), 409, 'REFUSED'],
    ['it is another CLI’s', () => m.plan.mockResolvedValue(codex({ model: undefined })), 409, 'CHANGED'],
    ['the person marked it hands-off', () => m.launch.mockReturnValue({ kind: 'session', handsOff: true, permissionMode: null }), 409, 'REFUSED'],
    ['it was a central', () => m.launch.mockReturnValue({ kind: 'central', handsOff: false, permissionMode: null }), 409, 'REFUSED'],
    ['how it ran cannot be read', () => m.launch.mockImplementation(() => { throw new Error('x'); }), 409, 'REFUSED'],
  ])('%s: nothing opens', async (_n, change, status, code) => {
    change();
    const r = await resume({ history: ask() });
    expect(r).toMatchObject({ status, json: { code } });
    expect(m.createTerminal).not.toHaveBeenCalled();
  });

  it.each([
    ['no mode', { permissionMode: null }],
    ['a mode it does not know', { permissionMode: 'yolo' }],
    ['a sandbox on a Claude row', { permissionMode: null, codex: CODEX }],
    ['an unknown field', { command: 'sh' }],
    ['a sandbox beside a Claude mode', { codex: CODEX }],
  ])('%s in the body is 400', async (_n, over) => {
    expect((await resume({ history: ask(over) })).status).toBe(400);
    expect(m.createTerminal).not.toHaveBeenCalled();
  });

  it('two at once open one; the other is told it runs', async () => {
    let go: (v: unknown) => void = () => undefined;
    m.plan.mockReturnValue(new Promise((r) => { go = r; }));
    const both = [resume({ history: ask() }), resume({ history: ask() })];
    await new Promise((r) => setTimeout(r, 30));
    go(claude());
    const answers = await Promise.all(both);
    expect(m.createTerminal).toHaveBeenCalledTimes(1);
    expect(m.plan).toHaveBeenCalledTimes(1);
    expect(answers.map((a) => a.json.alreadyRunning === true).sort()).toEqual([false, true]);
    expect(answers.every((a) => a.status === 200)).toBe(true);
  });

  it('three at once, and the first fails: the next opens one, and the third finds it', async () => {
    let go: (v: unknown) => void = () => undefined;
    m.plan.mockReturnValueOnce(new Promise((r) => { go = r; })).mockResolvedValue(claude());
    m.createTerminal.mockRejectedValueOnce(new Error('no pty'));
    m.createTerminal.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 20)); return `term-h-${n}`; });
    const all = [resume({ history: ask() }), resume({ history: ask() }), resume({ history: ask() })];
    await new Promise((r) => setTimeout(r, 30));
    go(claude());
    expect((await Promise.all(all)).map((a) => a.status).sort()).toEqual([200, 200, 500]);
    expect(m.createTerminal).toHaveBeenCalledTimes(2);
  });

  it('the person’s own double click opens one too', async () => {
    let go: (v: unknown) => void = () => undefined;
    m.plan.mockReturnValue(new Promise((r) => { go = r; }));
    const both = [resume({}, false), resume({}, false)];
    await new Promise((r) => setTimeout(r, 30));
    go(claude());
    await Promise.all(both);
    expect(m.createTerminal).toHaveBeenCalledTimes(1);
  });

  it('a resume that failed leaves the next one free', async () => {
    m.createTerminal.mockRejectedValueOnce(new Error('no pty'));
    expect((await resume({ history: ask() })).status).toBe(500);
    expect((await resume({ history: ask() })).status).toBe(200);
  });

  it('a conversation a card resumed under another id is running: that card, nothing opened', async () => {
    const card = `term-other-${n}`;
    await store.createTerminalSession(card, { host: 'localhost', port: 22, username: 'u', workingDir: dir, command: 'claude' } as never);
    store.setLaunchResumeId(card, ID);
    m.getTerminals.mockReturnValue([{ terminalId: card }]);
    expect(await resume({ history: ask() })).toMatchObject({ status: 200, json: { alreadyRunning: true, sessionId: card } });
    expect(m.createTerminal).not.toHaveBeenCalled();
  });

  it('a person cannot be given a central’s body: theirs resumes as it last ran', async () => {
    m.plan.mockResolvedValue(claude());
    await resume({ history: ask({ permissionMode: 'plan' }) }, false);
    expect(typed()).toContain('--dangerously-skip-permissions');
    expect(typed()).toContain('||');
  });

  it('a hands-off session the person resumes stays hands-off', async () => {
    m.launch.mockReturnValue({ kind: 'session', handsOff: true, permissionMode: null });
    await resume({}, false);
    expect(store.getSession(`term-h-${n}`)?.handsOff).toBe(true);
  });

  it('a card that came up meanwhile is not resumed under an approval for the history session', async () => {
    await store.createTerminalSession(ID, { host: 'localhost', port: 22, username: 'u', workingDir: dir, command: 'claude' } as never);
    const card = store.getAllSessions()[ID];
    card.status = 'ended';
    expect(await resume({ history: ask() })).toMatchObject({ status: 409, json: { code: 'CHANGED' } });
    expect(m.createTerminal).not.toHaveBeenCalled();
  });

  it.each([[true], [null]])('a process that names the conversation (%s: cannot tell) keeps it closed', async (named) => {
    m.ps.mockResolvedValue(named);
    expect(await resume({ history: ask() })).toMatchObject({ status: 409, json: { code: 'RUNNING' } });
    expect(m.createTerminal).not.toHaveBeenCalled();
  });

  it('waits for a workspace restore that is bringing the conversation back', async () => {
    let go: () => void = () => undefined;
    m.createTerminal.mockImplementationOnce(async () => { await new Promise<void>((r) => { go = r; }); return `term-h-${n}`; });
    const restore = fetch(`${base}/terminals`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: 'localhost', workingDir: dir, command: 'claude', startupCommand: 'claude', originalSessionId: ID, resumeSessionId: ID, forceNew: true }),
    });
    await new Promise((r) => setTimeout(r, 40));
    const ours = resume({ history: ask() });
    await new Promise((r) => setTimeout(r, 40));
    go();
    expect((await restore).status).toBe(200);
    expect((await ours).json).toMatchObject({ alreadyRunning: true });
    expect(m.createTerminal).toHaveBeenCalledTimes(1);
  });

  it('a card’s conversation and the person’s switch reach the record of how it ran', async () => {
    const card = `term-rec-${n}`;
    await store.createTerminalSession(card, { host: 'localhost', port: 22, username: 'u', workingDir: dir, command: 'claude' } as never);
    store.setLaunchResumeId(card, ID);
    expect(m.note).toHaveBeenCalledWith(expect.objectContaining({ sessionId: card, launchResumeId: ID }));
    store.setSessionHandsOff(card, true);
    store.setSessionHandsOff(card, false);
    expect(m.handsOff.mock.calls.map(([s, on]) => [(s as { sessionId: string }).sessionId, on])).toEqual([[card, true], [card, false]]);
  });

  describe('a workspace restore of a central’s worker', () => {
    const restore = (over: object = {}, caller: string = 'desktop') => fetch(`${base}/terminals`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(caller ? { 'x-aasc-client-id': caller } : {}) },
      body: JSON.stringify({ host: 'localhost', workingDir: dir, command: 'codex', startupCommand: 'codex', originalSessionId: ID, resumeSessionId: ID, forceNew: true, ...over }),
    });
    beforeEach(async () => {
      m.restore.mockReset();
      const presence = await import('../../server/presenceManager.js');
      presence.claimWorkspaceRestore({ clientId: 'desktop', label: 'Mac', liveSessionCount: 0 });
    });

    it('never for a device that does not hold the restore claim, or names none', async () => {
      await restore({}, 'phone-1');
      await restore({}, '');
      expect(m.restore).not.toHaveBeenCalled();
    });

    it('one that throws never costs the restore its card', async () => {
      m.restore.mockImplementation(() => { throw new Error('disk'); });
      expect((await restore()).status).toBe(200);
    });

    it('is asked of its record, with the terminal it opened', async () => {
      expect((await restore()).status).toBe(200);
      expect(m.restore).toHaveBeenCalledWith(expect.objectContaining({ terminalId: `term-h-${n}`, conversationId: ID, oldId: ID, handsOff: false, cli: 'codex' }), expect.anything());
    });

    it('never for a popup, a shell or a central’s own call, and told of hands-off', async () => {
      await restore({ isFloating: true });
      await restore({ command: 'bash', startupCommand: 'bash', resumeSessionId: undefined });
      await restore({}, 'mcp:c1');
      expect(m.restore).not.toHaveBeenCalled();
      await restore({ handsOff: true });
      expect(m.restore).toHaveBeenCalledWith(expect.objectContaining({ handsOff: true }), expect.anything());
    });
  });

  describe('what ends a worker’s ownership besides its input', () => {
    const post = (path: string, body: object, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const card = async () => {
      const id = `term-own-${++n}`;
      await store.createTerminalSession(id, { host: 'localhost', port: 22, username: 'u', workingDir: dir, command: 'claude' } as never);
      m.getTerminals.mockReturnValue([{ terminalId: id }]);
      const { workers } = await import('../../server/mcp/workers.js');
      workers.add({ centralId: 'c1', terminalId: id, openedAt: 1, folder: dir, cli: 'claude' });
      const { disownSession, noteSessionLaunch } = await import('../../server/sessionLaunch.js');
      vi.mocked(disownSession).mockClear();
      vi.mocked(noteSessionLaunch).mockClear();
      return { id, workers, disownSession, noteSessionLaunch };
    };

    it('a terminal client’s write; not the browser’s, whose queue writes too', async () => {
      const { id, workers, disownSession } = await card();
      expect((await post(`/terminals/${id}/write`, { data: 'x' })).status).toBe(200);
      expect(workers.of('c1').some((w) => w.terminalId === id)).toBe(true);
      expect((await post(`/terminals/${id}/write`, { data: 'x' }, { 'x-aasc-role': 'cli' })).status).toBe(200);
      expect(workers.of('c1').some((w) => w.terminalId === id)).toBe(false);
      expect(disownSession).toHaveBeenCalledWith(id);
    });

    it('a resume in the terminal it keeps', async () => {
      const { id, workers, disownSession } = await card();
      const sid = `0${String(1000000 + n)}-0000-4000-8000-000000000000`;
      store.handleEvent({ session_id: sid, hook_event_name: 'SessionStart', agent_terminal_id: id, cwd: dir } as never);
      store.handleEvent({ session_id: sid, hook_event_name: 'SessionEnd', agent_terminal_id: id, cwd: dir } as never);
      expect(store.getSession(sid)).toMatchObject({ status: 'ended', lastTerminalId: id });
      const res = await post(`/sessions/${sid}/resume`, {});
      const body = await res.json() as { alreadyRunning?: boolean };
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(body.alreadyRunning).toBeUndefined();
      expect(workers.of('c1').some((w) => w.terminalId === id)).toBe(false);
      expect(disownSession).toHaveBeenCalledWith(id);
    });

    it('a reconnect writes the new terminal at once', async () => {
      const { id, noteSessionLaunch } = await card();
      store.reconnectSessionTerminal(id, `${id}-next`);
      expect(noteSessionLaunch).toHaveBeenCalledWith(expect.objectContaining({ terminalId: `${id}-next` }));
    });
  });

  it('with no history in the body a central still gets 404', async () => {
    expect((await resume({})).status).toBe(404);
  });
});
