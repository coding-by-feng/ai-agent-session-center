// test/sharedMemory.test.ts — More → Memory on a phone (Dec 24 2026): shared sessions only, and no total of the Mac's.
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
import { createSharedMemoryRouter } from '../server/mobile/sharedMemory.js';

const MIN = 60_000;
const NOW = 10_000 * MIN;
const card = (sessionId: string, over = {}) => ({
  sessionId, status: 'idle', terminalId: `t-${sessionId}`, startedAt: NOW - 600 * MIN, lastActivityAt: NOW,
  promptHistory: [{ text: 'x', timestamp: NOW - 90 * MIN }], ...over,
}) as never;

let server: Server;
afterEach(() => new Promise<void>((done) => { server.close(() => done()); }));

async function get(query: string, sample = async () => ({ at: 1, totalBytes: 999, appBytes: 9, asleep: 0, bySession: { a: 10, b: 20, hidden: 500, gone: 7 } })) {
  const app = express();
  app.use(createSharedMemoryRouter({
    sample, sharedSessions: () => [card('a'), card('b', { status: 'working' }), card('gone', { status: 'ended' })], hasArmedQueue: () => false, now: () => NOW,
  }));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((done) => { server.once('listening', () => done()); });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/shared-session-memory${query}`);
  return { status: res.status, body: await res.json() };
}

it('lists what the shared sessions use and which of them to close, and nothing about the others', async () => {
  expect((await get('')).body).toEqual({
    ok: true, at: NOW, bySession: { a: 10, b: 20 }, suggestions: [{ sessionId: 'a', reason: 'idle', quietMs: 90 * MIN }],
  });
});

it('takes the quiet time from the list only', async () => {
  expect((await get('?quietMinutes=240')).body.suggestions).toEqual([]);
  await new Promise<void>((done) => { server.close(() => done()); });
  expect((await get('?quietMinutes=61')).status).toBe(400);
});

it('says so when memory can’t be read', async () => {
  expect((await get('', async () => { throw new Error('ps'); })).status).toBe(503);
});
