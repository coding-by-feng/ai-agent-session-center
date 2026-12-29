// PUT /api/agenda/:id and a session's note (Dec 29 2026): who may read it, who may say who wrote it, and an Undo from a
// device that was never shown it. No process is reached: db.js and the sessions are stand-ins.
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaTask } from '../src/types/agenda.js';

const at = vi.hoisted(() => ({ tasks: new Map<string, unknown>(), archivedShared: new Set<string>() }));
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), getSessionById: vi.fn(() => null), getAllSessionQueues: vi.fn(() => []), getRooms: vi.fn(() => []), default: {},
  getAgendaTaskById: (id: string) => at.tasks.get(id) ?? null,
  getAllAgendaTasks: () => [...at.tasks.values()],
  upsertAgendaTask: (t: AgendaTask) => { at.tasks.set(t.id, t); },
  isSharedArchivedRow: (id: string) => at.archivedShared.has(id),
}));
vi.mock('../server/sessionStore.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSession: (id: string) => ({ shared: { sessionId: 'shared', remoteVisible: true }, hidden: { sessionId: 'hidden' } })[id] ?? null,
}));

let server: Server;
let url = '';
beforeAll(async () => {
  const { default: router } = await import('../server/apiRouter.js');
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') url = `http://127.0.0.1:${addr.port}/api/agenda/a`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => {
  at.archivedShared.clear();
  at.tasks.set('a', { id: 'a', title: 'T', priority: 'medium', tags: [], completed: false, startedAt: 's', createdAt: 'c', updatedAt: 'u' });
});

async function put(body: object, remote = false): Promise<AgendaTask> {
  // A forwarding header on a loopback request reads as a remote device (requestLocality.ts).
  const headers = { 'Content-Type': 'application/json', ...(remote ? { 'X-Forwarded-For': '192.168.1.80' } : {}) };
  const res = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: AgendaTask }).data;
}
const seenRemotely = async () => (await put({ order: 1 }, true)).statusNote;

describe('a session’s note on a remote device', () => {
  it('is shown for a shared writer, live or archived while shared, and for nobody else', async () => {
    for (const [noteBy, shown] of [['shared', true], ['hidden', false], ['closed', false], ['archived', true]] as const) {
      if (noteBy === 'archived') at.archivedShared.add('archived');
      await put({ statusNote: 'which plan?', noteBy });
      expect(await seenRemotely(), noteBy).toBe(shown ? 'which plan?' : undefined);
    }
  });
  it('cannot be claimed for a shared session by a remote device', async () => {
    await put({ statusNote: 'typed there', noteBy: 'shared' }, true);
    expect((at.tasks.get('a') as AgendaTask).noteBy).toBeUndefined();
  });
  it('comes back with an Undo from a device that never saw it, still hidden from that device', async () => {
    await put({ statusNote: 'which plan?', noteBy: 'hidden' });
    await put({ completed: true }, true);
    expect(at.tasks.get('a')).not.toHaveProperty('statusNote');
    expect(await put({ completed: false, started: true, keepNote: true }, true)).not.toHaveProperty('statusNote');
    expect(at.tasks.get('a')).toMatchObject({ statusNote: 'which plan?', noteBy: 'hidden' });
  });
  it('stays cleared when a shipped task is reopened any other way', async () => {
    await put({ statusNote: 'which plan?', noteBy: 'hidden' });
    await put({ completed: true });
    expect(await put({ completed: false, started: true })).not.toHaveProperty('statusNote');
  });
});
