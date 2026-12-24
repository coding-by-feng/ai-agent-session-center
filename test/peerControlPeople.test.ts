// peerControlPeople.test.ts — Plan Part A (Dec 19 2026): people act on another computer's sessions through Peer Control.
// Levels per computer for people and for centrals, a `manage` level, the new actions with their levels, single-item
// queue edits, one run per write key, and the richer rows. Real router; fake loopback call and queue behind it.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore, levelAllows, type PeerActivityLog, type PeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter } from '../server/peerControl/router.js';
import { ACTION_LEVEL, PEER_ACTIONS, type PeerCall } from '../server/peerControl/acts.js';
import { applyQueueOp } from '../server/peerControl/queueOps.js';
import { peerSessionDetail, peerSessionRow } from '../server/peerControl/view.js';
import type { Room, Session } from '../src/types/index.js';
import { makeSession } from './mcp/toolHarness.js';

let dir: string;
let server: Server;
let base: string;
let levels: PeerLevelStore;
let activity: PeerActivityLog;
let sessions: Session[];
let rooms: Room[];
let queues: Map<string, unknown[]>;
let origin: 'account' | 'code';
type CallFn = (computerId: string, c: PeerCall, as: 'person' | 'central') => Promise<{ status: number; data: unknown }>;
let call: ReturnType<typeof vi.fn<CallFn>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'peer-people-'));
  levels = createPeerLevelStore(dir);
  activity = createPeerActivityLog(dir);
  origin = 'account';
  sessions = [
    makeSession('aaaaaaaa-1111', { title: 'Build', remoteVisible: true, status: 'waiting', terminalId: 'term-1' } as Partial<Session>),
    makeSession('bbbbbbbb-2222', { title: 'Private', remoteVisible: false }),
  ];
  rooms = [{ id: 'r-open', name: 'Open', sessionIds: ['aaaaaaaa-1111'], collapsed: false, createdAt: 0 } as Room];
  queues = new Map([['aaaaaaaa-1111', [
    { id: 1, sessionId: 'aaaaaaaa-1111', text: 'one', position: 0, createdAt: 1 },
    { id: 2, sessionId: 'aaaaaaaa-1111', text: 'two', position: 1, createdAt: 2, disabled: true },
  ]]]);
  call = vi.fn<CallFn>(async () => ({ status: 200, data: { ok: true } }));
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: () => false,
    computerOf: (req) => (typeof req.headers['x-test-computer'] === 'string' ? { id: req.headers['x-test-computer'], label: 'Air' } : null),
    channelOf: () => 'tailnet',
    sessions: () => sessions,
    rooms: () => rooms,
    canSee: (s) => s.remoteVisible === true,
    pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 1, origin }],
    levels,
    activity,
    acts: { call },
    queue: {
      get: (sid) => queues.get(sid) ?? [],
      update: (sid, change) => {
        const next = change(queues.get(sid) ?? []);
        if (next === null) return false;
        queues.set(sid, next);
        return true;
      },
    },
  }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

let keyN = 0;
const act = (body: Record<string, unknown>, actor: 'person' | 'central' = 'person', id = 'aaaaaaaa-1111') =>
  fetch(`${base}/sessions/${id}/act`, {
    method: 'POST',
    headers: { 'x-test-computer': 'c1', 'content-type': 'application/json', 'x-aasc-actor': actor },
    body: JSON.stringify({ key: `k-${(keyN += 1)}-abcdef`, ...body }),
  });

describe('levels', () => {
  it('manage sits above act; each level includes the ones before it', () => {
    expect(levelAllows('manage', 'act')).toBe(true);
    expect(levelAllows('act', 'manage')).toBe(false);
  });

  it('a computer on this account defaults to people act and centrals read; manage is never a default', async () => {
    expect(levels.levelsOf('c1', 'account')).toEqual({ people: 'act', central: 'read' });
    expect(levels.levelsOf('c1', 'code')).toEqual({ people: 'read', central: 'off' });
    expect((await act({ action: 'pin', args: { pinned: true } })).status).toBe(200);
    const kill = await act({ action: 'kill', args: {} });
    expect(kill.status).toBe(403);
    expect((await kill.json()).error).toBe('not-allowed');
  });

  it('people and centrals are set apart: turning centrals off keeps the people level', () => {
    levels.set('c1', 'Air', 'manage', undefined, 'people');
    levels.set('c1', 'Air', 'off');
    expect(levels.levelsOf('c1', 'code')).toEqual({ people: 'manage', central: 'off' });
    expect(levels.levelOf('c1')).toBe('off');
  });

  // Security review (Dec 19 2026, L1): an owner's choice before people had a level of their own is kept for them too.
  it('a grant that names only the centrals gives people no more than that', () => {
    levels.set('c1', 'Air', 'off');
    expect(levels.levelsOf('c1', 'account')).toEqual({ people: 'off', central: 'off' });
  });

  it('a link-paired computer reads only, for people too, until the owner raises it', async () => {
    origin = 'code';
    const res = await act({ action: 'pin', args: { pinned: true } });
    expect(res.status).toBe(403);
    expect(call).not.toHaveBeenCalled();
  });

  it('the owner sets both levels in one PUT, and reads them back', async () => {
    const local = express();
    local.use(express.json());
    local.use('/api/peer-control', createPeerControlRouter({
      isLocal: () => true, computerOf: () => null, channelOf: () => 'local', sessions: () => [], rooms: () => [], canSee: () => true,
      pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 1, origin: 'account' }], levels, activity,
    }));
    const s = await new Promise<Server>((resolve) => { const x = local.listen(0, '127.0.0.1', () => resolve(x)); });
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/peer-control/computers`;
    const put = await fetch(`${url}/c1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level: 'ask', people: 'manage' }) });
    expect(put.status).toBe(200);
    const list = await (await fetch(url)).json();
    expect(list.data.computers[0]).toMatchObject({ computerId: 'c1', level: 'ask', people: 'manage', origin: 'account' });
    // Changing one level leaves the other where it was.
    await fetch(`${url}/c1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level: 'off' }) });
    expect(levels.levelsOf('c1', 'account')).toEqual({ people: 'manage', central: 'off' });
    await new Promise((resolve) => s.close(resolve));
  });
});

describe('actions', () => {
  it('every action names its level', () => {
    for (const a of PEER_ACTIONS) expect(['ask', 'act', 'manage']).toContain(ACTION_LEVEL[a]);
    expect(ACTION_LEVEL.kill).toBe('manage');
    expect(ACTION_LEVEL.proceed).toBe('ask');
    expect(ACTION_LEVEL.answer).toBe('act');
  });

  it('runs each new action through this computer’s own route, as a person', async () => {
    levels.set('c1', 'Air', 'manage', undefined, 'people');
    const cases: Array<[Record<string, unknown>, Partial<PeerCall>]> = [
      [{ action: 'pin', args: { pinned: true } }, { method: 'PUT', path: '/sessions/aaaaaaaa-1111/pinned', body: { pinned: true } }],
      [{ action: 'proceed' }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/prompt' }],
      [{ action: 'prompt', args: { text: ' run the tests ' } }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/prompt' }],
      [{ action: 'model', args: { model: 'opus' } }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/prompt' }],
      [{ action: 'effort', args: { effort: 'high' } }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/prompt' }],
      [{ action: 'answer', args: { requestId: 'req-1', choice: 'allow_once' } }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/requests/req-1/answer', body: { choice: 'allow_once' } }],
      // A person's kill names the card's terminal too: it ends only that, never a process found by a pid scan.
      [{ action: 'kill', args: {} }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/kill', body: { confirm: true, expectTerminalId: 'term-1' } }],
      [{ action: 'archive', args: {} }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/kill', body: { confirm: true, expectTerminalId: 'term-1', archive: { room: { id: 'r-open', name: 'Open', path: 'Open' } } } }],
      [{ action: 'restart', args: {} }, { method: 'POST', path: '/sessions/aaaaaaaa-1111/restart-terminal', body: { confirm: true } }],
    ];
    for (const [body, expected] of cases) {
      const res = await act(body);
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(call.mock.lastCall?.[1]).toMatchObject(expected);
      expect(call.mock.lastCall?.[2]).toBe('person');
    }
    const texts = call.mock.calls.filter(([, c]) => c.path.endsWith('/prompt')).map(([, c]) => (c.body as { text: string }).text);
    expect(texts).toEqual(['proceed', 'run the tests', '/model opus', '/effort high']);
  });

  it('a central’s kill names the terminal it was allowed to end', async () => {
    levels.set('c1', 'Air', 'manage');
    expect((await act({ action: 'kill', args: {} }, 'central')).status).toBe(200);
    expect(call.mock.lastCall?.[1].body).toEqual({ confirm: true, expectTerminalId: 'term-1' });
    expect(call.mock.lastCall?.[2]).toBe('central');
  });

  it('switch agent restarts with the new CLI, then types the handoff', async () => {
    levels.set('c1', 'Air', 'manage', undefined, 'people');
    call.mockResolvedValueOnce({ status: 200, data: { ok: true, prompt: 'Here is the handoff', resumed: false } });
    const res = await act({ action: 'switch_agent', args: { to: 'codex' } });
    expect(res.status).toBe(200);
    expect(call.mock.calls[0][1]).toEqual({ method: 'POST', path: '/sessions/aaaaaaaa-1111/switch-agent', body: { to: 'codex' } });
    expect(call.mock.calls[1][1]).toMatchObject({ method: 'POST', path: '/sessions/aaaaaaaa-1111/prompt', body: { text: 'Here is the handoff', mode: 'now' } });
  });

  it('bad args, a model with shell characters, an unknown action or a hidden session run nothing', async () => {
    levels.set('c1', 'Air', 'manage', undefined, 'people');
    expect((await act({ action: 'model', args: { model: 'opus; rm -rf ~' } })).status).toBe(400);
    expect((await act({ action: 'explode' })).status).toBe(400);
    expect((await act({ action: 'pin', args: { pinned: true } }, 'person', 'bbbbbbbb-2222')).status).toBe(404);
    expect(call).not.toHaveBeenCalled();
  });
});

describe('one run per key', () => {
  // Security review (Dec 19 2026, M3): the replay cache never holds a flood of arguments.
  it('arguments over 16 KB are refused before anything is kept or run', async () => {
    const res = await act({ action: 'title', args: { title: 'x'.repeat(20_000) } });
    expect(res.status).toBe(400);
    expect(call).not.toHaveBeenCalled();
  });

  it('a PUT that names only the centrals keeps a fresh account computer’s people at their default', async () => {
    const local = express();
    local.use(express.json());
    local.use('/api/peer-control', createPeerControlRouter({
      isLocal: () => true, computerOf: () => null, channelOf: () => 'local', sessions: () => [], rooms: () => [], canSee: () => true,
      pairedComputers: () => [{ id: 'c9', label: 'Mini', lastSeenAt: 1, origin: 'account' }], levels, activity,
    }));
    const s = await new Promise<Server>((resolve) => { const x = local.listen(0, '127.0.0.1', () => resolve(x)); });
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/peer-control/computers/c9`;
    await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level: 'ask' }) });
    expect(levels.levelsOf('c9', 'account')).toEqual({ people: 'act', central: 'ask' });
    await new Promise((resolve) => s.close(resolve));
  });

  it('a repeated write key answers the first result and runs nothing more', async () => {
    const body = JSON.stringify({ key: 'same-key-123456', action: 'pin', args: { pinned: true } });
    const send = () => fetch(`${base}/sessions/aaaaaaaa-1111/act`, {
      method: 'POST', headers: { 'x-test-computer': 'c1', 'content-type': 'application/json', 'x-aasc-actor': 'person' }, body,
    });
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await b.json()).toEqual(await a.json());
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe('queue items, in place', () => {
  it('edit, pause, move and remove one item; a missing item is 404', async () => {
    expect((await act({ action: 'queue_edit', args: { itemId: 1, text: 'uno' } })).status).toBe(200);
    expect((await act({ action: 'queue_pause', args: { itemId: 1, paused: true } })).status).toBe(200);
    expect((await act({ action: 'queue_move', args: { itemId: 2, to: 0 } })).status).toBe(200);
    expect(queues.get('aaaaaaaa-1111')).toMatchObject([{ id: 2, position: 0 }, { id: 1, text: 'uno', disabled: true, position: 1 }]);
    expect((await act({ action: 'queue_remove', args: { itemId: 2 } })).status).toBe(200);
    expect((queues.get('aaaaaaaa-1111') as Array<{ id: number }>).map((i) => i.id)).toEqual([1]);
    expect((await act({ action: 'queue_remove', args: { itemId: 99 } })).status).toBe(404);
    expect(call).not.toHaveBeenCalled();
  });

  it('a prompt this computer is typing keeps its words; one that wasn’t taken gets new ones', () => {
    const items = [
      { id: 1, text: 'a', position: 0, send: { id: 'x', state: 'sending', at: 1 } },
      { id: 2, text: 'b', position: 1, send: { id: 'y', state: 'not-taken', at: 1 } },
    ];
    expect(applyQueueOp(items, { op: 'edit', itemId: 1, text: 'other' })).toEqual({ ok: false, busy: true });
    expect(applyQueueOp(items, { op: 'edit', itemId: 2, text: 'other' })).toEqual({ ok: true, items: [items[0], { id: 2, text: 'other', position: 1 }] });
    expect(applyQueueOp(items, { op: 'remove', itemId: 1 })).toMatchObject({ ok: true, items: [{ id: 2 }] });
  });

  it('editing the prompt that is being sent is refused, not "not found"', async () => {
    queues.set('aaaaaaaa-1111', [{ id: 1, text: 'a', position: 0, send: { id: 'x', state: 'sending', at: 1 } }]);
    expect((await act({ action: 'queue_edit', args: { itemId: 1, text: 'uno' } })).status).toBe(409);
  });

  it('applyQueueOp never changes the list it was given', () => {
    const items = [{ id: 1, text: 'a', position: 0 }, { id: 2, text: 'b', position: 1 }];
    const snapshot = JSON.stringify(items);
    const out = applyQueueOp(items, { op: 'move', itemId: 1, to: 5 });
    expect(JSON.stringify(items)).toBe(snapshot);
    expect(out).toMatchObject({ ok: true, items: [{ id: 2, position: 0 }, { id: 1, position: 1 }] });
  });
});

describe('richer rows', () => {
  it('rows carry pinned, the Proceed flag, the remark, the room id and the open dialog', () => {
    const s = makeSession('cccccccc-3333', {
      pinned: true, pendingProceedAt: 5, remark: 'tests', remoteVisible: true,
      pendingRequest: { id: 'req-9', kind: 'permission', cli: 'claude', tool: 'Bash', input: { command: 'npm test' }, canAlwaysAllow: true },
    } as Partial<Session>);
    const room = { id: 'r1', name: 'R', sessionIds: ['cccccccc-3333'], collapsed: false, createdAt: 0 } as Room;
    const row = peerSessionRow(s, [room]);
    expect(row).toMatchObject({ pinned: true, proceed: true, remark: 'tests', roomId: 'r1' });
    expect(row.request).toMatchObject({ id: 'req-9', kind: 'permission', tool: 'Bash', text: 'npm test', canAlwaysAllow: true });
    const detail = peerSessionDetail(s, [room], [{ id: 7, text: 'next', position: 0, disabled: true }]);
    expect(detail.queue).toEqual([{ id: 7, text: 'next', paused: true }]);
  });
});
