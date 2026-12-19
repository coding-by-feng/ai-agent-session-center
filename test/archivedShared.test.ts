// test/archivedShared.test.ts — plan D12 (Dec 19 2026): HISTORY → Archived on a remote device.
//  - GET /api/archived-shared lists only rows archived while shared, with Archived's fields (no summary or remark).
//  - The /sessions/:id gate lets a remote device Resume such a row (its card is gone from memory), and nothing else
//    about a session that is not live: not another verb, not a row archived unshared.
// No process is reached: the gate runs in front of a stand-in route; db.js is mocked.
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbSessionRow } from '../src/types/api.js';

const rows = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), getProjectActivity: vi.fn(() => []), default: {},
  isSharedArchivedRow: (id: string) => {
    const r = rows.get(id);
    return !!r && r.archived_at != null && r.remote_visible === 1;
  },
}));

import { createArchivedSharedRouter } from '../server/mobile/archivedShared.js';
import { phoneRuleFor } from '../server/mobile/phoneProfile.js';

const row = (id: string, over: Partial<DbSessionRow>): DbSessionRow => ({
  id, project_path: '/w/p', project_name: 'p', title: `T ${id}`, model: 'm', status: 'ended', source: 'ssh', label: null,
  summary: 'secret summary', remark: 'private remark', team_id: null, team_role: null, character_model: null, accent_color: null,
  started_at: 1, ended_at: 2, last_activity_at: 2, total_prompts: 1, total_tool_calls: 0, archived: 1, ...over,
});

let server: Server;
let base = '';

beforeAll(async () => {
  rows.set('shared-arch', { archived_at: 10, remote_visible: 1 });
  rows.set('hidden-arch', { archived_at: 10, remote_visible: 0 });
  rows.set('shared-plain', { archived_at: null, remote_visible: 1 });
  const { requireVisibleSession } = await import('../server/apiRouter.js');
  const app = express();
  app.use(express.json());
  app.use('/api', createArchivedSharedRouter(() => [
    row('a', { archived_at: 30, remote_visible: 1, archive_room: '{"id":"r1","name":"Mobile","path":"Mobile"}' }),
    row('b', { archived_at: 20, remote_visible: 0 }),
    row('c', { archived_at: null, remote_visible: 1 }),
  ]));
  app.use('/api/sessions/:id', requireVisibleSession, (_req, res) => { res.status(202).json({ reached: true }); });
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

// A forwarding header on a loopback request reads as a remote device (requestLocality.ts).
const remote = (method: string, path: string) =>
  fetch(`${base}/api${path}`, { method, headers: { 'X-Forwarded-For': '192.168.1.80', 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });

describe('archived sessions on a remote device (plan D12)', () => {
  it('is open to a paired phone, read only', () => {
    expect(phoneRuleFor('GET', '/archived-shared')).toBe('allow');
    expect(phoneRuleFor('POST', '/archived-shared')).toBeNull();
  });

  it('lists only rows archived while shared, without summary or remark', async () => {
    const res = await remote('GET', '/archived-shared');
    const text = await res.text();
    const data = JSON.parse(text).data as DbSessionRow[];
    expect(data.map((r) => r.id)).toEqual(['a']);
    expect(data[0].archive_room).toContain('Mobile');
    expect(text).not.toContain('secret summary');
    expect(text).not.toContain('private remark');
  });

  it('lets a remote device resume a row archived while shared', async () => {
    expect((await remote('POST', '/sessions/shared-arch/resume')).status).toBe(202);
  });

  it('refuses a row archived unshared, a shared row never archived, and any other verb', async () => {
    expect((await remote('POST', '/sessions/hidden-arch/resume')).status).toBe(404);
    expect((await remote('POST', '/sessions/shared-plain/resume')).status).toBe(404);
    expect((await remote('POST', '/sessions/shared-arch/kill')).status).toBe(404);
    expect((await remote('GET', '/sessions/shared-arch/resume')).status).toBe(404);
  });
});
