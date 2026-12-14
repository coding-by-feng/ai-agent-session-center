// peerAskRoutes.test.ts — Peer Control R2 (Dec 10 2026): POST /sessions/:id/ask and GET /asks/:key on the receiving
// computer, against the real router with a fake prompt route behind it.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore, type PeerLevelStore, type PeerActivityLog } from '../server/peerControl/records.js';
import { createPeerControlRouter, type PeerChannel, type PeerDeliverResult } from '../server/peerControl/router.js';
import { createAskBook, type PromptState } from '../server/peerControl/asks.js';
import type { Session } from '../src/types/index.js';
import { makeSession } from './mcp/toolHarness.js';

let dir: string;
let server: Server;
let base: string;
let levels: PeerLevelStore;
let activity: PeerActivityLog;
let sessions: Session[];
let deliver: ReturnType<typeof vi.fn<(sessionId: string, text: string, promptKey: string) => Promise<PeerDeliverResult>>>;
let promptState: PromptState;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'peer-ask-'));
  levels = createPeerLevelStore(dir);
  activity = createPeerActivityLog(dir);
  levels.set('c1', 'Air', 'ask');
  sessions = [
    makeSession('aaaaaaaa-1111', { title: 'Build', remoteVisible: true, status: 'waiting' }),
    makeSession('bbbbbbbb-2222', { title: 'Private', remoteVisible: false }),
  ];
  deliver = vi.fn(async () => ({ ok: true }) as PeerDeliverResult);
  promptState = 'submitted';
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: () => false,
    computerOf: (req) => (typeof req.headers['x-test-computer'] === 'string' ? { id: req.headers['x-test-computer'], label: 'Air' } : null),
    channelOf: (req) => (req.headers['x-test-channel'] as PeerChannel | undefined) ?? 'tailnet',
    sessions: () => sessions,
    rooms: () => [],
    canSee: (s) => s.remoteVisible === true,
    pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 1 }],
    levels,
    activity,
    asks: { book: createAskBook(), deliver, promptState: async () => promptState },
  }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const headers = { 'x-test-computer': 'c1', 'content-type': 'application/json' };
const ask = (id: string, body: unknown, extra: Record<string, string> = {}) =>
  fetch(`${base}/sessions/${id}/ask`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
const status = (key: string) => fetch(`${base}/asks/${key}`, { headers });
const Q = { text: 'How is the release going?', key: 'ask-00000001' };

describe('POST /sessions/:id/ask', () => {
  it('delivers through this computer\'s prompt route once, under the computer\'s own key', async () => {
    const res = await ask('aaaaaaaa-1111', Q);
    expect(res.status).toBe(202);
    expect((await res.json()).data).toMatchObject({ key: Q.key, state: 'queued', session: { id: 'aaaaaaaa-1111', title: 'Build' } });
    expect(deliver).toHaveBeenCalledWith('aaaaaaaa-1111', Q.text, 'peer.c1.ask-00000001');
    expect((await ask('aaaaaaaa-1111', Q)).status).toBe(202);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(activity.list()[0]).toMatchObject({ action: 'ask', sessionId: 'aaaaaaaa-1111', outcome: 'ok' });
  });

  it('needs the ask level: read alone is refused, and nothing is typed', async () => {
    levels.set('c1', 'Air', 'read');
    const res = await ask('aaaaaaaa-1111', Q);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('not-allowed');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses a plain LAN channel, a session not shared, and the same key for another ask', async () => {
    expect((await ask('aaaaaaaa-1111', Q, { 'x-test-channel': 'lan' })).status).toBe(403);
    const hidden = await ask('bbbbbbbb-2222', Q);
    expect(hidden.status).toBe(404);
    expect((await hidden.json()).error).toBe('not-found');
    await ask('aaaaaaaa-1111', Q);
    const reused = await ask('aaaaaaaa-1111', { ...Q, text: 'Delete it' });
    expect(reused.status).toBe(409);
    expect((await reused.json()).error).toBe('key-reused');
  });

  it('says why the prompt route would not type it, and forgets the ask so a retry may send', async () => {
    deliver.mockResolvedValueOnce({ ok: false, code: 'awaiting_answer' });
    const res = await ask('aaaaaaaa-1111', Q);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('dialog');
    expect(activity.list()[0]).toMatchObject({ action: 'ask', outcome: 'refused' });
    expect((await ask('aaaaaaaa-1111', Q)).status).toBe(202);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it('refuses empty or overlong text and a bad key before anything else', async () => {
    expect((await ask('aaaaaaaa-1111', { ...Q, text: '  ' })).status).toBe(400);
    expect((await ask('aaaaaaaa-1111', { ...Q, text: 'x'.repeat(4_001) })).status).toBe(400);
    expect((await ask('aaaaaaaa-1111', { ...Q, key: 'no spaces allowed' })).status).toBe(400);
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('GET /asks/:key', () => {
  it('reports delivered, then the session\'s own answer', async () => {
    await ask('aaaaaaaa-1111', Q);
    const s = sessions[0];
    const at = Date.now() + 10;
    sessions[0] = { ...s, promptHistory: [{ text: Q.text, timestamp: at }] } as Session;
    expect((await (await status(Q.key)).json()).data).toMatchObject({ state: 'delivered', deliveredAt: at, answer: null });
    sessions[0] = { ...sessions[0], responseLog: [{ text: 'Step 3 of 5.', timestamp: at + 5 }] } as Session;
    expect((await (await status(Q.key)).json()).data).toMatchObject({ state: 'answered', answer: { text: 'Step 3 of 5.' } });
  });

  it('is only for the computer that asked, and stops when the session is no longer shared', async () => {
    await ask('aaaaaaaa-1111', Q);
    levels.set('c2', 'Mini', 'ask');
    expect((await fetch(`${base}/asks/${Q.key}`, { headers: { 'x-test-computer': 'c2' } })).status).toBe(404);
    sessions[0] = { ...sessions[0], remoteVisible: false } as Session;
    expect((await (await status(Q.key)).json()).data).toMatchObject({ state: 'stopped', why: 'not-shared' });
  });

  it('a key it never saw is not-found', async () => {
    const res = await status('ask-99999999');
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('not-found');
  });
});
