// test/phoneAgendaMedia.test.ts — plan D10 (Dec 19 2026): a paired phone adds a file to a task and removes one, through
// the phone profile and the real agenda-media routes (the store is a stand-in: no SQLite, no disk). Uploads count
// against the phone's per-minute upload budget.
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPhoneProfile, phoneRuleFor, PHONE_UPLOADS_PER_MINUTE } from '../server/mobile/phoneProfile.js';
import { createAgendaMediaRouter, type AgendaMediaStore } from '../server/agendaMedia.js';

const ID = 'a'.repeat(32);
const store: AgendaMediaStore = {
  save: vi.fn((taskId: string, name: string) => ({ ok: true as const, item: { id: ID, taskId, name, mime: 'image/png', bytes: 3, inline: true, url: `/api/agenda-media/${ID}.png`, createdAt: 1 } })),
  list: vi.fn(() => []),
  resolve: vi.fn(() => null),
  remove: vi.fn((id: string) => id === ID),
  sweep: vi.fn(() => 0),
};
const onChange = vi.fn();
let server: Server;
let base = '';
const clock = 5_000_000;

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', createPhoneProfile({
    phoneOf: (req) => req.get('x-test-phone') ?? null,
    sharedProjectPaths: () => [],
    knownProjectPaths: () => [],
    isOpsTerminal: () => false,
    isSharedSession: () => true,
    sessionOfTerminal: () => null,
    terminalOfSession: () => null,
    foregroundProcess: () => null,
    home: '/home/nobody',
    now: () => clock,
  }), createAgendaMediaRouter(() => store, onChange));
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const send = (method: string, path: string, phone: string, body?: unknown) =>
  fetch(`${base}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-phone': phone },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('agenda attachments from a phone (plan D10)', () => {
  it('are in the phone route table: upload under the upload budget, remove by id only', () => {
    expect(phoneRuleFor('POST', '/agenda/t1/media')).toBe('upload');
    expect(phoneRuleFor('DELETE', `/agenda-media/${ID}`)).toBe('allow');
    expect(phoneRuleFor('DELETE', `/agenda-media/${ID}.png`)).toBeNull();
  });

  it('adds a file to a task and announces the change', async () => {
    const res = await send('POST', '/agenda/t1/media', 'phone-1', { name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' });
    expect(res.status).toBe(200);
    expect(store.save).toHaveBeenCalledWith('t1', 'shot.png', 'data:image/png;base64,AAAA');
    expect(onChange).toHaveBeenCalled();
  });

  it('removes one', async () => {
    expect((await send('DELETE', `/agenda-media/${ID}`, 'phone-1')).status).toBe(200);
    expect(store.remove).toHaveBeenCalledWith(ID);
  });

  it(`refuses an upload past ${PHONE_UPLOADS_PER_MINUTE} a minute`, async () => {
    const body = { name: 'x.png', dataUrl: 'data:image/png;base64,AAAA' };
    for (let i = 0; i < PHONE_UPLOADS_PER_MINUTE; i++) expect((await send('POST', '/agenda/t1/media', 'phone-2', body)).status).toBe(200);
    expect((await send('POST', '/agenda/t1/media', 'phone-2', body)).status).not.toBe(200);
  });
});
