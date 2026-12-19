// peerActRoutes.test.ts — Peer Control R3 (Dec 15 2026): POST /sessions/:id/act on the receiving computer, against the
// real router with a fake loopback call behind it.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore, type PeerActivityLog, type PeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter } from '../server/peerControl/router.js';
import type { PeerCall } from '../server/peerControl/acts.js';
import type { Room, Session } from '../src/types/index.js';
import { makeSession } from './mcp/toolHarness.js';

let dir: string;
let server: Server;
let base: string;
let levels: PeerLevelStore;
let activity: PeerActivityLog;
let sessions: Session[];
let rooms: Room[];
let call: ReturnType<typeof vi.fn<(computerId: string, c: PeerCall) => Promise<{ status: number; data: unknown }>>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'peer-act-'));
  levels = createPeerLevelStore(dir);
  activity = createPeerActivityLog(dir);
  levels.set('c1', 'Air', 'act');
  sessions = [
    makeSession('aaaaaaaa-1111', { title: 'Build', remoteVisible: true, status: 'waiting' }),
    makeSession('bbbbbbbb-2222', { title: 'Private', remoteVisible: false }),
  ];
  rooms = [
    { id: 'r-open', name: 'Open', sessionIds: ['aaaaaaaa-1111'], collapsed: false, createdAt: 0 } as Room,
    { id: 'r-mixed', name: 'Mixed', sessionIds: ['bbbbbbbb-2222'], collapsed: false, createdAt: 0 } as Room,
  ];
  call = vi.fn(async () => ({ status: 200, data: { ok: true } }));
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: () => false,
    computerOf: (req) => (typeof req.headers['x-test-computer'] === 'string' ? { id: req.headers['x-test-computer'], label: 'Air' } : null),
    channelOf: () => 'tailnet',
    sessions: () => sessions,
    rooms: () => rooms,
    canSee: (s) => s.remoteVisible === true,
    pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 1 }],
    levels,
    activity,
    acts: { call },
  }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const act = (id: string, body: unknown) =>
  fetch(`${base}/sessions/${id}/act`, { method: 'POST', headers: { 'x-test-computer': 'c1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /sessions/:id/act', () => {
  it('runs each action through this computer’s own route', async () => {
    const cases: Array<[unknown, PeerCall]> = [
      [{ action: 'queue_add', args: { text: ' add dark mode ' } }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/queue/items', body: { text: 'add dark mode' } }],
      [{ action: 'interrupt' }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/interrupt', body: { confirm: true } }],
      [{ action: 'set_title', args: { title: 'Release' } }, { method: 'PUT', path: '/sessions/aaaaaaaa-1111/title', body: { title: 'Release' } }],
      [{ action: 'set_remark', args: { remark: 'tests' } }, { method: 'PUT', path: '/sessions/aaaaaaaa-1111/remark', body: { remark: 'tests' } }],
      [{ action: 'set_alert_level', args: { level: 'loud' } }, { method: 'PUT', path: '/sessions/aaaaaaaa-1111/alert-level', body: { level: 'loud' } }],
      [{ action: 'room_move', args: { roomId: null } }, { method: 'POST', path: '/rooms/ops', body: { type: 'move', sessionId: 'aaaaaaaa-1111', roomId: null } }],
    ];
    for (const [body, expected] of cases) {
      const res = await act('aaaaaaaa', body);
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(call).toHaveBeenLastCalledWith('c1', expected, 'central');
    }
    expect(activity.list()[0]).toMatchObject({ action: 'act', sessionId: 'aaaaaaaa-1111', outcome: 'ok' });
  });

  it('needs the act level: ask alone is refused, and nothing runs', async () => {
    levels.set('c1', 'Air', 'ask');
    const res = await act('aaaaaaaa-1111', { action: 'interrupt' });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('not-allowed');
    expect(call).not.toHaveBeenCalled();
  });

  it('a hidden session, a room it can’t see whole, a bad action or bad args run nothing', async () => {
    expect((await act('bbbbbbbb-2222', { action: 'interrupt' })).status).toBe(404);
    const room = await act('aaaaaaaa-1111', { action: 'room_move', args: { roomId: 'r-mixed' } });
    expect(room.status).toBe(404);
    expect((await room.json()).error).toBe('not-found');
    expect((await act('aaaaaaaa-1111', { action: 'explode' })).status).toBe(400);
    // Dec 19 2026: kill is a real action now, at the manage level, so act is refused.
    expect((await act('aaaaaaaa-1111', { action: 'kill' })).status).toBe(403);
    expect((await act('aaaaaaaa-1111', { action: 'set_alert_level', args: { level: 'deafening' } })).status).toBe(400);
    expect((await act('aaaaaaaa-1111', { action: 'interrupt', args: { key: 'x' } })).status).toBe(400);
    expect(call).not.toHaveBeenCalled();
    expect((await act('aaaaaaaa-1111', { action: 'room_move', args: { roomId: 'r-open' } })).status).toBe(200);
  });

  it('its own route declining is "refused"', async () => {
    call.mockResolvedValueOnce({ status: 409, data: { error: 'not_started' } });
    const res = await act('aaaaaaaa-1111', { action: 'interrupt' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('refused');
    expect(activity.list()[0]).toMatchObject({ action: 'act', outcome: 'refused' });
  });
});
