// test/phoneAgendaSync.test.ts — plan D11 (Dec 19 2026): a phone reads Agenda Cloud Sync's state through the phone
// profile, without the account (backend origin, account id), and gets "off" from a Mac with no cloud connection.
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPhoneProfile, phoneRuleFor } from '../server/mobile/phoneProfile.js';
import { createPhoneAgendaSyncRouter } from '../server/mobile/phoneAgendaSync.js';
import type { AgendaSyncStatus } from '../src/types/agendaSync.js';

const status: AgendaSyncStatus = {
  state: 'synced', account: { backendOrigin: 'https://backend.example', accountId: 'acct-123' }, lastSyncAt: 42,
  pending: 0, unsendable: 0, message: null, accountChanged: false, signedIn: true,
};
let sync: { status(): AgendaSyncStatus } | null = { status: () => status };
let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use('/api', createPhoneProfile({
    phoneOf: (req) => req.get('x-test-phone') ?? null,
    sharedProjectPaths: () => [], knownProjectPaths: () => [], isOpsTerminal: () => false, isSharedSession: () => true,
    sessionOfTerminal: () => null, terminalOfSession: () => null, foregroundProcess: () => null, home: '/home/nobody',
  }), createPhoneAgendaSyncRouter(() => sync));
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const read = async () => {
  const res = await fetch(`${base}/api/phone-agenda-sync`, { headers: { 'x-test-phone': 'phone-1' } });
  return { status: res.status, text: await res.text() };
};

describe('Agenda Cloud Sync on a phone (plan D11)', () => {
  it('is in the phone route table, read only', () => {
    expect(phoneRuleFor('GET', '/phone-agenda-sync')).toBe('allow');
    expect(phoneRuleFor('POST', '/phone-agenda-sync')).toBeNull();
  });

  it('answers the state without the account', async () => {
    const { status: code, text } = await read();
    expect(code).toBe(200);
    expect(JSON.parse(text).data).toEqual({ state: 'synced', lastSyncAt: 42, pending: 0, unsendable: 0, message: null, signedIn: true });
    expect(text).not.toContain('acct-123');
    expect(text).not.toContain('backend.example');
  });

  it('says off on a Mac with no cloud connection', async () => {
    sync = null;
    expect(JSON.parse((await read()).text).data.state).toBe('off');
  });
});
