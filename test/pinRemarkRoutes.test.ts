// test/pinRemarkRoutes.test.ts — PUT /sessions/:id/pinned and /remark: they reach a card by an id it had before, and
// every window hears of the change (a window's auto-save writes the workspace snapshot: what it never heard is lost at
// the next restart).
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ broadcast: vi.fn(), updateRemark: vi.fn() }));
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: m.updateRemark,
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null), getSessionRow: vi.fn(() => null), deleteSession: vi.fn(), default: {},
}));
vi.mock('../server/wsManager.js', async () => ({ ...(await vi.importActual<object>('../server/wsManager.js')), broadcast: m.broadcast }));

let server: Server;
let base = '';
let store: typeof import('../server/sessionStore.js');
let n = 0;
let ID = '';

beforeAll(async () => {
  store = await import('../server/sessionStore.js');
  const app = express();
  app.use(express.json());
  app.use('/api', (await import('../server/apiRouter.js')).default);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));
beforeEach(async () => {
  n += 1;
  ID = `card-pin-${n}`;
  await store.createTerminalSession(ID, { host: 'localhost', port: 22, username: 'u', workingDir: '/tmp', command: 'claude' } as never);
  store.registerSessionAlias(`old-${n}`, ID);
  await new Promise((r) => setTimeout(r, 30));
  for (const f of Object.values(m)) f.mockReset();
});

const put = async (id: string, field: string, body: object): Promise<number> =>
  (await fetch(`${base}/sessions/${id}/${field}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;
const heard = async (): Promise<Array<{ sessionId: string; pinned?: boolean; remark?: string; pinOrder?: number }>> => {
  await new Promise((r) => setTimeout(r, 60));
  return m.broadcast.mock.calls.map(([msg]) => (msg as { session?: never }).session).filter(Boolean) as never;
};

describe.each([
  ['pinned', { pinned: true }, { pinned: true }],
  ['remark', { remark: 'weekly' }, { remark: 'weekly' }],
])('PUT %s', (field, body, want) => {
  it('tells every window', async () => {
    expect(await put(ID, field, body)).toBe(200);
    expect(await heard()).toContainEqual(expect.objectContaining({ sessionId: ID, ...want }));
  });

  it('reaches the card by an id it had before', async () => {
    expect(await put(`old-${n}`, field, body)).toBe(200);
    expect(store.getSession(ID)).toMatchObject(want);
  });
});

it('a remark by an older id is kept under the card’s own', async () => {
  await put(`old-${n}`, 'remark', { remark: 'x' });
  expect(m.updateRemark).toHaveBeenCalledWith(ID, 'x');
});

it('unpinning is heard too, without its place', async () => {
  await put(ID, 'pinned', { pinned: true });
  await put(ID, 'pinned', { pinned: false });
  const last = (await heard()).filter((s) => s.sessionId === ID).at(-1);
  expect(last).toMatchObject({ pinned: false });
  expect(last).not.toHaveProperty('pinOrder');
});
