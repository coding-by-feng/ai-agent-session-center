// fullComputerVisibility.test.ts — a paired computer with Full control here (Dec 31 2026) on the live connection and the
// session routes: it sees and drives unshared sessions, over an encrypted connection only, until its level is lowered.
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null), getSessionRow: vi.fn(() => null),
  deleteSession: vi.fn(), getAllAgendaTasks: vi.fn(() => agenda.tasks), getAgendaTaskById: vi.fn(() => agenda.tasks[0]), upsertAgendaTask: vi.fn(), isSharedArchivedRow: vi.fn(() => false),
  getAllSessionQueues: vi.fn(() => [{ sessionId: 'fc-hidden', items: [] }]), default: {},
}));
const made = vi.hoisted(() => ({ n: 0 }));
const agenda = vi.hoisted(() => ({ tasks: [{ id: 'a1', title: 'Task', completed: false, createdAt: '', updatedAt: '', priority: 'none', tags: [], sessions: [{ sessionId: 'fc-hidden', title: 'H', at: 1 }] }] }));
const pty = vi.hoisted(() => ({ owner: new Map([['t-hidden', 'fc-hidden']]), write: vi.fn() }));
vi.mock('../server/sshManager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../server/sshManager.js')>(),
  // Nothing is ever started here.
  createTerminal: vi.fn(async () => `t-new-${++made.n}`),
  writeWhenReady: vi.fn(), maybeInjectUltracode: vi.fn(), consumePendingLink: vi.fn(),
  getTerminals: () => ['t-hidden', 't-orphan'].map((terminalId) => ({ terminalId })),
  getTerminalSessionId: (id: string) => pty.owner.get(id) ?? null,
  getTerminalOutputBuffer: () => 'b3V0',
  setWsClient: (id: string) => pty.owner.has(id),
  removeWsClient: vi.fn(),
  writeToTerminal: pty.write,
}));
// The suite runs over loopback: a header says how the request would have arrived.
vi.mock('../server/projectTransfer/wiring.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../server/projectTransfer/wiring.js')>(),
  secureChannel: (req: { headers?: Record<string, unknown> }) => req.headers?.['x-test-secure'] === '1',
}));

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  send = (raw: string) => { this.sent.push(JSON.parse(raw) as Record<string, unknown>); };
  ping = vi.fn();
  terminate = vi.fn();
  close = vi.fn();
  say(msg: Record<string, unknown>): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  of(type: string): Array<Record<string, unknown>> { return this.sent.filter((m) => m.type === type); }
}

const FULL = 'aaaaaaaa-full';
const LOWER = 'bbbbbbbb-manage';
let auth: typeof import('../server/authManager.js');
let ws: typeof import('../server/wsManager.js');
let store: typeof import('../server/sessionStore.js');
let full: typeof import('../server/peerControl/fullComputers.js');
let server: Server;
let base = '';
const sockets: FakeSocket[] = [];
let n = 0;

const setFull = (ids: string[]) => full.loadFullComputers(ids.map((computerId) => ({ computerId, level: 'off' as const, people: 'full' as const, label: 'x', setAt: 1 })));

function connect(over: { caps?: string[]; pairedId?: string | null; deviceId?: string | null; encrypted?: boolean } = {}): FakeSocket {
  const socket = new FakeSocket();
  ws.handleConnection(socket as never, {
    clientId: `fc-${n++}`, label: 'Air', address: '100.70.0.2', isLocal: false, encrypted: over.encrypted ?? true,
    lineage: auth.getTokenLineage(auth.createToken()), caps: over.caps, deviceId: over.deviceId ?? null, pairedId: over.pairedId ?? null,
  });
  sockets.push(socket);
  return socket;
}
const snapshotIds = (s: FakeSocket) => Object.keys(s.of('snapshot')[0].sessions as object).sort();

beforeAll(async () => {
  auth = await import('../server/authManager.js');
  ws = await import('../server/wsManager.js');
  store = await import('../server/sessionStore.js');
  full = await import('../server/peerControl/fullComputers.js');
  await store.createTerminalSession('fc-shared', { host: 'localhost', workingDir: '/tmp/fc/s', command: 'claude' });
  await store.createTerminalSession('fc-hidden', { host: 'localhost', workingDir: '/tmp/fc/h', command: 'claude' });
  store.setSessionRemoteVisible('fc-shared', true);
  const app = express();
  app.use(express.json());
  app.use('/api', (await import('../server/apiRouter.js')).default);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}/api`;
}, 60_000);
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => { setFull([FULL]); pty.write.mockClear(); });
afterEach(() => { for (const s of sockets.splice(0)) s.emit('close'); });

describe('the live connection', () => {
  it('sends every session, and its updates, only to a computer with Full control over an encrypted connection', () => {
    const its = connect({ pairedId: FULL });
    const others = [
      connect({ pairedId: LOWER }), connect(), connect({ pairedId: FULL, encrypted: false }),
      connect({ pairedId: FULL, deviceId: FULL }), // a phone never, whatever its id
    ];
    expect(snapshotIds(its)).toEqual(['fc-hidden', 'fc-shared']);
    expect(its.of('snapshot')[0].hiddenCount).toBe(0);
    for (const s of others) expect(snapshotIds(s)).toEqual(['fc-shared']);

    ws.broadcast({ type: 'session_update', session: store.getSession('fc-hidden')! } as never);
    expect(its.of('session_update')).toHaveLength(1);
    for (const s of others) expect(s.of('session_update')).toHaveLength(0);
  });

  it('lets it watch and type into an unshared session’s terminal, never an unknown one, until the level is lowered', () => {
    const its = connect({ pairedId: FULL });
    its.say({ type: 'terminal_subscribe', terminalId: 't-hidden' });
    its.say({ type: 'terminal_input', terminalId: 't-hidden', data: 'ls\r' });
    expect(pty.write).toHaveBeenCalledTimes(1);
    its.say({ type: 'terminal_input', terminalId: 't-orphan', data: 'ls\r' });
    expect(pty.write).toHaveBeenCalledTimes(1);
    expect(setFull([])).toEqual([FULL]);
    its.say({ type: 'terminal_input', terminalId: 't-hidden', data: 'ls\r' });
    expect(pty.write).toHaveBeenCalledTimes(1);
    expect(ws.disconnectDevice(FULL)).toBe(1);
    expect(its.terminate).toHaveBeenCalled();
  });

  it('keeps an unshared session on its list, and gets the whole room list', () => {
    const its = connect({ pairedId: FULL });
    const lower = connect({ pairedId: LOWER });
    store.setSessionRemoteVisible('fc-shared', false);
    ws.revokeRemoteSessionAccess('fc-shared');
    store.setSessionRemoteVisible('fc-shared', true);
    expect(its.of('session_removed')).toHaveLength(0);
    expect(lower.of('session_removed')).toHaveLength(1);
    const whole = { type: 'rooms_update', rooms: ['whole'] } as never;
    ws.broadcastByLocality(whole, { type: 'rooms_update', rooms: [] } as never, whole);
    expect(its.of('rooms_update')[0].rooms).toEqual(['whole']);
    expect(lower.of('rooms_update')[0].rooms).toEqual([]);
    ws.broadcastByLocality({ type: 'project_transfer_requests' }, null);
    expect(its.of('project_transfer_requests')).toHaveLength(0);
  });
});

describe('who a session came from', () => {
  it('is kept for it and stripped for the others, in the list, whole updates and patches', () => {
    const child = store.getSession('fc-shared')!;
    const withParent = { ...child, originSessionId: 'fc-hidden' };
    for (const caps of [[], ['patch']]) {
      const its = connect({ pairedId: FULL, caps });
      const lower = connect({ pairedId: LOWER, caps });
      ws.broadcast({ type: 'session_update', session: withParent } as never);
      expect(JSON.stringify(its.sent.slice(1)), String(caps)).toContain('fc-hidden');
      expect(JSON.stringify(lower.sent), String(caps)).not.toContain('fc-hidden');
      its.emit('close');
      lower.emit('close');
    }
  });
});

describe('the session routes', () => {
  const get = async (path: string, computer: string, over: Record<string, string> = {}, method = 'GET', body?: object) => {
    const res = await fetch(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), 'X-Forwarded-For': '100.70.0.2', 'x-test-secure': '1', Authorization: `Bearer ${auth.createComputerToken(computer)}`, ...over } });
    return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
  };

  it('answer for an unshared session with Full control only', async () => {
    const list = async (computer: string, over?: Record<string, string>) => Object.keys((await get('/sessions', computer, over)).json).sort();
    expect(await list(FULL)).toEqual(['fc-hidden', 'fc-shared']);
    expect(await list(LOWER)).toEqual(['fc-shared']);
    expect(await list(FULL, { 'x-test-secure': '0' })).toEqual(['fc-shared']);
    // History refuses with 403, whichever session is named.
    for (const [path, refused] of [['/terminals/t-hidden/output', 404], ['/db/sessions/fc-hidden/notes', 403]] as const) {
      expect([403, 404], path).not.toContain((await get(path, FULL)).status);
      expect((await get(path, LOWER)).status, path).toBe(refused);
      expect((await get(path, FULL, { 'x-test-secure': '0' })).status, path).toBe(refused);
    }
    expect(((await get('/terminals', FULL)).json.terminals as unknown[]).length).toBe(1);
    expect(((await get('/terminals', LOWER)).json.terminals as unknown[]).length).toBe(0);
    expect(((await get('/queues', FULL)).json.queues as unknown[]).length).toBe(1);
    expect(((await get('/queues', LOWER)).json.queues as unknown[]).length).toBe(0);
    setFull([]);
    expect(await list(FULL)).toEqual(['fc-shared']);
  });

  // Found in review: a copy it made of an unshared session was shared with every phone and computer.
  it('keep a copy as private as the session it came from', async () => {
    for (const [origin, computer, shared] of [['fc-hidden', FULL, false], ['fc-shared', FULL, true], ['fc-shared', LOWER, true]] as const) {
      const res = await get(`/sessions/${origin}/clone`, computer, {}, 'POST');
      expect(res.status, origin).toBe(200);
      expect(store.getSession(String(res.json.terminalId))?.remoteVisible, `${origin} by ${computer}`).toBe(shared);
    }
  });

  // A popup opened inside another popup carries that one's conversation, not only the first session's.
  it('keep a popup private when either session behind it is', async () => {
    const hiddenTerminal = store.getSession('fc-hidden')!.terminalId!;
    for (const [spawnTerminalId, shared] of [[undefined, true], [hiddenTerminal, false]] as const) {
      const res = await get('/sessions/spawn-floating', FULL, {}, 'POST', { originSessionId: 'fc-shared', spawnTerminalId, mode: 'custom', selection: 'x', customPrompt: 'why?', nativeLanguage: 'English', learningLanguage: 'Spanish' });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      expect(store.getSession(String(res.json.terminalId))?.remoteVisible, String(spawnTerminalId)).toBe(shared);
    }
  });

  it('show an unshared session’s link on an agenda task', async () => {
    const links = async (computer: string) => (((await get('/agenda', computer)).json.data as Array<{ sessions?: unknown[] }>)[0].sessions ?? []).length;
    expect(await links(FULL)).toBe(1);
    expect(await links(LOWER)).toBe(0);
  });

  // Found in review: Express matches a path in any letter case, and an id no session has once passed as "sees everything".
  it('keep what is this computer’s only, however the path is written', async () => {
    for (const [method, path] of [['GET', '/sessions/History'], ['GET', '/sessions/HISTORY/'], ['POST', '/sessions/Clear-All'], ['GET', '/sessions/Resume-Command'], ['DELETE', '/sessions/no-such-session'], ['POST', '/sessions/no-such-session/kill']]) {
      expect((await get(path, FULL, {}, method)).status, path).toBe(404);
    }
    // History of a session that is no longer here: this computer only.
    for (const [method, path] of [['GET', '/db/sessions/long-gone'], ['DELETE', '/db/sessions/long-gone'], ['GET', '/db/sessions/long-gone/notes']]) {
      expect((await get(path, FULL, {}, method)).status, path).toBe(403);
    }
    expect((await get('/sessions/clear-all', FULL, {}, 'POST')).status).toBe(404);
    expect((await get('/sessions/history', FULL)).status).toBe(404);
    expect((await get('/db/search?query=x', FULL)).status).toBe(403);
    expect((await get('/terminals/t-orphan/output', FULL)).status).toBe(404);
  });
});
