// test/phoneProfile.explain.test.ts — plan D9 (Dec 19 2026): a paired phone may ask for ✦ Explain and a session's free
// disk. Explain spends a short `claude -p` on the Mac, so each phone gets PHONE_EXPLAINS_PER_MINUTE a minute; the
// disk read is open. Both sit behind the API's /sessions/:id visibility gate (not exercised here: a stand-in route).
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPhoneProfile, phoneRuleFor, PHONE_EXPLAINS_PER_MINUTE } from '../server/mobile/phoneProfile.js';

let server: Server;
let base = '';
let clock = 1_000_000;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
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
  }), (_req, res) => { res.status(202).json({ reached: true }); });
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const call = async (method: string, path: string, phone: string) =>
  (await fetch(`${base}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-phone': phone },
    body: method === 'POST' ? JSON.stringify({ kind: 'subagent', agentId: 'a1', depth: 'simple' }) : undefined,
  })).status;

describe('✦ Explain and the disk chip on a phone (plan D9)', () => {
  it('are in the phone route table', () => {
    expect(phoneRuleFor('POST', '/sessions/abc/explain')).toBe('explain');
    expect(phoneRuleFor('GET', '/sessions/abc/disk')).toBe('allow');
  });

  it('reads the disk', async () => {
    expect(await call('GET', '/sessions/abc/disk', 'phone-disk')).toBe(202);
  });

  it(`lets ${PHONE_EXPLAINS_PER_MINUTE} explains a minute through, refuses the next, and starts over after a minute`, async () => {
    for (let i = 0; i < PHONE_EXPLAINS_PER_MINUTE; i++) expect(await call('POST', '/sessions/abc/explain', 'phone-a')).toBe(202);
    expect(await call('POST', '/sessions/abc/explain', 'phone-a')).not.toBe(202);
    // Another phone has its own budget.
    expect(await call('POST', '/sessions/abc/explain', 'phone-b')).toBe(202);
    clock += 60_000;
    expect(await call('POST', '/sessions/abc/explain', 'phone-a')).toBe(202);
  });
});
