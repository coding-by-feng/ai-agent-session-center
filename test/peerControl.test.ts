// Peer control, the computer being read (Dec 8 2026, docs/feature/server/peer-control.md): the owner's levels, the
// activity log, what a session looks like to another computer's central, and the router's gates in order.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACTIVITY_COALESCE_MS,
  ACTIVITY_MAX,
  createPeerActivityLog,
  createPeerLevelStore,
  type PeerActivityLog,
  type PeerLevelStore,
} from '../server/peerControl/records.js';
import { CENTRAL_NAME_MAX, PEER_REQUESTS_PER_MINUTE, centralNameOf, createPeerControlRouter, type PeerChannel } from '../server/peerControl/router.js';
import { PEER_TEXT_MAX, peerSessionDetail, peerRooms, peerSessionRow } from '../server/peerControl/view.js';
import type { Room, Session } from '../src/types/index.js';
import { makeRoom, makeSession } from './mcp/toolHarness.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aasc-peer-control-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('levels', () => {
  it('reads off for a computer nobody allowed, and for a missing or broken file', async () => {
    const store = createPeerLevelStore(dir);
    expect(store.levelOf('c1')).toBe('off');
    await writeFile(join(dir, 'peer-control.json'), '{not json');
    expect(store.levelOf('c1')).toBe('off');
    await writeFile(join(dir, 'peer-control.json'), JSON.stringify({ computers: { c1: { level: 'decide', label: 'x', setAt: 1 } } }));
    expect(store.levelOf('c1')).toBe('off'); // an unknown level is no level
  });

  // Dec 19 2026: off is kept, since an account computer with no grant reads as its defaults (centrals read).
  it('keeps a level, and keeps off as off', () => {
    const store = createPeerLevelStore(dir);
    store.set('c1', 'Air', 'read', 5);
    store.set('c2', 'Mini', 'read', 6);
    expect(store.levelOf('c1')).toBe('read');
    expect(store.list()).toEqual([
      { computerId: 'c1', level: 'read', label: 'Air', setAt: 5 },
      { computerId: 'c2', level: 'read', label: 'Mini', setAt: 6 },
    ]);
    store.set('c1', 'Air', 'off');
    expect(store.levelOf('c1')).toBe('off');
    expect(store.list().find((g) => g.computerId === 'c1')?.level).toBe('off');
    expect(store.levelsOf('c1', 'account').central).toBe('off');
  });

  it('does not take a key from Object.prototype as a level', () => {
    expect(createPeerLevelStore(dir).levelOf('toString')).toBe('off');
  });

  it('drops one unreadable grant, never the others', async () => {
    await writeFile(join(dir, 'peer-control.json'), JSON.stringify({ computers: { good: { level: 'read', label: 'Air', setAt: 1 }, bad: { level: 'admin' } } }));
    const store = createPeerLevelStore(dir);
    expect(store.levelOf('good')).toBe('read');
    store.set('other', 'x'.repeat(500), 'read');
    expect(store.levelOf('good')).toBe('read');
    expect(store.list().find((g) => g.computerId === 'other')?.label).toHaveLength(200);
  });
});

describe('activity', () => {
  const call = { computerId: 'c1', label: 'Air', central: 'global central', action: 'list' as const, sessionId: null, outcome: 'ok' as const };

  it('folds the same call within a minute into one row, and starts a new row after it', () => {
    const log = createPeerActivityLog(dir);
    log.add(call, 1_000);
    log.add(call, 1_000 + ACTIVITY_COALESCE_MS - 1);
    expect(log.list()).toEqual([{ ...call, at: 1_000 + ACTIVITY_COALESCE_MS - 1, firstAt: 1_000, count: 2 }]);
    log.add(call, 1_000 + 3 * ACTIVITY_COALESCE_MS);
    expect(log.list()).toHaveLength(2);
    log.add({ ...call, outcome: 'not-allowed' }, 1_000 + 3 * ACTIVITY_COALESCE_MS + 1);
    expect(log.list()[0]).toMatchObject({ outcome: 'not-allowed', count: 1 });
  });

  it('folds a repeated call even with other calls between, and whatever the central calls itself', () => {
    const log = createPeerActivityLog(dir);
    log.add(call, 1_000);
    log.add({ ...call, action: 'get', sessionId: 's1' }, 1_001);
    log.add({ ...call, central: 'renamed every call' }, 1_002);
    const rows = log.list();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ action: 'list', count: 2, central: 'renamed every call', at: 1_002 });
  });

  it('drops one unreadable row, never the whole log', async () => {
    await writeFile(join(dir, 'peer-control-activity.json'), JSON.stringify([{ ...call, at: 1, firstAt: 1, count: 1 }, { nonsense: true }]));
    expect(createPeerActivityLog(dir).list()).toHaveLength(1);
  });

  it('keeps the newest ACTIVITY_MAX rows', () => {
    const log = createPeerActivityLog(dir);
    for (let i = 0; i < ACTIVITY_MAX + 5; i += 1) log.add({ ...call, sessionId: `s${i}` }, i);
    const rows = log.list();
    expect(rows).toHaveLength(ACTIVITY_MAX);
    expect(rows[0].sessionId).toBe(`s${ACTIVITY_MAX + 4}`);
  });
});

describe('what another computer is told about a session', () => {
  const rooms = [makeRoom('r1', ['s1'], 'Backend')];

  // Dec 19 2026: the room id, pin, Proceed, remark and dialog join the row, so another computer can act on the card.
  // Dec 25 2026: another computer's list draws the same card and the same room frames.
  it('says what the status mark adds: a compaction, background shells, the usage limit, asleep', () => {
    const now = Date.now();
    const of = (over: Partial<Session>) => peerSessionRow(makeSession('s1', { status: 'waiting', ...over }), rooms);
    expect(of({})).toMatchObject({ busy: null, usageLimit: null, asleep: false });
    expect(of({ compacting: { since: now } as Session['compacting'] }).busy).toBe('compacting');
    expect(of({ backgroundTaskCount: 2, lastActivityAt: now }).busy).toBe('background');
    expect(of({ asleepAt: now }).asleep).toBe(true);
    expect(of({ interruption: { kind: 'usage_limit', line: 'Limit reached · resets 1:30pm', detectedAt: now } as Session['interruption'] }).usageLimit)
      .toContain('resets 1:30pm');
  });

  it('names only the rooms its shared sessions sit in, and the rooms above them, in list order', () => {
    const tree = [
      { ...makeRoom('hidden', ['private'], 'Secret plans'), listOrder: 0 },
      { ...makeRoom('it', ['s1'], 'IT'), listOrder: 1, parentId: 'lessons' },
      { ...makeRoom('ops', ['s2'], 'Ops'), listOrder: 2, roomIndex: 1 },
      { ...makeRoom('lessons', [], 'Lessons'), listOrder: 3, roomIndex: 0 },
    ];
    const out = peerRooms([makeSession('s1', {}), makeSession('s2', {})], tree);
    expect(out.map((r) => [r.name, r.parentId])).toEqual([['IT', 'lessons'], ['Ops', null], ['Lessons', null]]);
    expect(out[0].color).toBeNull();
    expect(out[1].color).toBe('#4a9eff');
    expect(JSON.stringify(out)).not.toMatch(/Secret|private|s1/);
  });

  it('names its room, and leaves out every field it does not list', () => {
    const s = makeSession('s1', {
      title: 'API work',
      remoteVisible: true,
      sshConfig: { host: 'box', username: 'me', password: 'hunter2' } as unknown as Session['sshConfig'],
    });
    const row = peerSessionRow(s, rooms);
    expect(row.room).toBe('Backend');
    expect(JSON.stringify(row)).not.toContain('hunter2');
    expect(Object.keys(row).sort()).toEqual(
      ['contextPct', 'cli', 'effort', 'handsOff', 'id', 'isCentral', 'lastActivityAt', 'model', 'needsYou', 'project', 'queueCount', 'room', 'shortId', 'status', 'title',
        'pinned', 'proceed', 'remark', 'roomId', 'roomPath', 'request', 'asleep', 'busy', 'usageLimit'].sort(),
    );
  });

  it('carries the newest prompt and answer, cut to their cap, and the open request', () => {
    const s = makeSession('s1', {
      promptHistory: [{ text: 'old', timestamp: 1 }, { text: 'newest prompt', timestamp: 2 }],
      responseLog: [{ text: 'x'.repeat(PEER_TEXT_MAX + 50), timestamp: 3 }],
      pendingRequest: { id: 'r', kind: 'permission', cli: 'claude', tool: 'Bash', input: { command: 'rm -rf build' }, raisedAt: 4 } as Session['pendingRequest'],
    });
    const d = peerSessionDetail(s, []);
    expect(d.lastPrompt).toEqual({ text: 'newest prompt', at: 2 });
    expect(d.lastAnswer?.text).toHaveLength(PEER_TEXT_MAX);
    expect(d.request).toEqual({ id: 'r', kind: 'permission', tool: 'Bash', text: 'rm -rf build', options: [], questions: [], canAlwaysAllow: false, canType: false });
  });
});

// ---------------------------------------------------------------------------
// The router
// ---------------------------------------------------------------------------

describe('the router', () => {
  let server: Server;
  let base: string;
  let levels: PeerLevelStore;
  let activity: PeerActivityLog;
  let sessions: Session[];
  const rooms: Room[] = [];

  beforeEach(async () => {
    levels = createPeerLevelStore(dir);
    activity = createPeerActivityLog(dir);
    sessions = [
      makeSession('aaaaaaaa-1111', { title: 'Shared one', remoteVisible: true, status: 'working' }),
      makeSession('aaaaaaaa-2222', { title: 'Shared two', remoteVisible: true, status: 'approval' }),
      makeSession('bbbbbbbb-3333', { title: 'Private', remoteVisible: false }),
      makeSession('cccccccc-4444', { title: 'Ended', remoteVisible: true, status: 'ended' }),
    ];
    const app = express();
    app.use(express.json());
    app.use(
      '/api/peer-control',
      createPeerControlRouter({
        isLocal: (req) => req.headers['x-test-local'] === '1',
        computerOf: (req) => {
          const id = req.headers['x-test-computer'];
          return typeof id === 'string' ? { id, label: `Computer ${id}` } : null;
        },
        channelOf: (req) => (req.headers['x-test-channel'] as PeerChannel | undefined) ?? 'tailnet',
        sessions: () => sessions,
        rooms: () => rooms,
        canSee: (s) => s.remoteVisible === true,
        pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 10 }],
        levels,
        activity,
      }),
    );
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
  });
  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const owner = { 'x-test-local': '1', 'content-type': 'application/json' };
  const peer = (extra: Record<string, string> = {}) => ({ 'x-test-computer': 'c1', ...extra });
  const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

  describe('for this computer’s owner', () => {
    it('lists the paired computers at off, and keeps a level the owner sets', async () => {
      let body = await (await get('/computers', owner)).json();
      expect(body.data.computers).toEqual([{ computerId: 'c1', label: 'Air', level: 'off', people: 'read', origin: 'code', lastSeenAt: 10, lastUsedAt: null }]);
      const put = await fetch(`${base}/computers/c1`, { method: 'PUT', headers: owner, body: JSON.stringify({ level: 'read' }) });
      expect(put.status).toBe(200);
      body = await (await get('/computers', owner)).json();
      expect(body.data.computers[0].level).toBe('read');
    });

    it('refuses an unknown level or computer', async () => {
      expect((await fetch(`${base}/computers/c1`, { method: 'PUT', headers: owner, body: JSON.stringify({ level: 'decide' }) })).status).toBe(400);
      expect((await fetch(`${base}/computers/c9`, { method: 'PUT', headers: owner, body: JSON.stringify({ level: 'read' }) })).status).toBe(404);
    });

    it('is 404 to anyone else, a paired computer included', async () => {
      expect((await get('/computers', peer())).status).toBe(404);
      expect((await get('/activity', peer())).status).toBe(404);
      const put = await fetch(`${base}/computers/c1`, { method: 'PUT', headers: { ...peer(), 'content-type': 'application/json' }, body: JSON.stringify({ level: 'read' }) });
      expect(put.status).toBe(404);
      expect(levels.levelOf('c1')).toBe('off');
    });
  });

  describe('for a paired computer’s central', () => {
    it('is 404 to a caller that is no paired computer, and to this computer itself', async () => {
      levels.set('c1', 'Air', 'read');
      expect((await get('/sessions', {})).status).toBe(404);
      expect((await get('/sessions', owner)).status).toBe(404);
      expect(activity.list()).toEqual([]);
    });

    it('refuses a computer its owner has not allowed, and logs the try under the central’s name', async () => {
      const res = await get('/sessions', peer({ 'x-aasc-central': `Voice ${'x'.repeat(100)}` }));
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('not-allowed');
      expect(activity.list()[0]).toMatchObject({ computerId: 'c1', action: 'list', outcome: 'not-allowed' });
      expect(activity.list()[0].central).toHaveLength(CENTRAL_NAME_MAX);
      expect(activity.list()[0].central.startsWith('Voice')).toBe(true);
    });

    it('drops control characters from the central’s name (a raw HTTP client can send them)', () => {
      const req = (value: string | undefined) => ({ headers: { 'x-aasc-central': value } }) as unknown as Parameters<typeof centralNameOf>[0];
      expect(centralNameOf(req('Voice\u0007\u001b[2J'))).toBe('Voice[2J');
      expect(centralNameOf(req(undefined))).toBe('a central');
      expect(centralNameOf(req('\u0000'))).toBe('a central');
      // Sent percent-encoded (a header is Latin-1), so a name in any script arrives intact; C1 and format characters go too.
      expect(centralNameOf(req(encodeURIComponent('global central 语音')))).toBe('global central 语音');
      expect(centralNameOf(req('Voice\u0085\u200e'))).toBe('Voice');
      expect(centralNameOf(req('100%'))).toBe('100%');
    });

    it('checks the level before the channel, and before saying whether a session exists', async () => {
      const res = await get('/sessions', peer({ 'x-test-channel': 'public' }));
      expect((await res.json()).error).toBe('not-allowed');
      const ambiguous = await get('/sessions/aaaaaaaa', peer());
      expect(ambiguous.status).toBe(403);
      expect((await get('/sessions/bad id!', peer())).status).toBe(400);
    });

    it('logs an ambiguous id, and counts only answered reads as "last read"', async () => {
      levels.set('c1', 'Air', 'read');
      expect((await get('/sessions/aaaaaaaa', peer())).status).toBe(409);
      expect(activity.list()[0]).toMatchObject({ action: 'get', outcome: 'ambiguous' });
      await get('/sessions', peer({ 'x-test-channel': 'lan' }));
      let body = await (await get('/computers', owner)).json();
      expect(body.data.computers[0].lastUsedAt).toBeNull();
      await get('/sessions', peer());
      body = await (await get('/computers', owner)).json();
      expect(typeof body.data.computers[0].lastUsedAt).toBe('number');
    });

    it('answers 429 past the per-minute limit, without logging each extra call', async () => {
      levels.set('c1', 'Air', 'read');
      const codes = new Set<number>();
      for (let i = 0; i < PEER_REQUESTS_PER_MINUTE + 3; i += 1) codes.add((await get('/sessions', peer())).status);
      expect([...codes].sort()).toEqual([200, 429]);
      expect(activity.list()).toHaveLength(1);
      expect(activity.list()[0].count).toBe(PEER_REQUESTS_PER_MINUTE);
    });

    it('refuses plain HTTP across the Internet even when allowed', async () => {
      levels.set('c1', 'Air', 'read');
      const res = await get('/sessions', peer({ 'x-test-channel': 'public' }));
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('insecure-channel');
      // Tailscale or HTTPS only (security review, Dec 8 2026): a plain-HTTP LAN address, or a loopback socket that is
      // not this Mac (a tunnel), is refused like the open Internet.
      for (const channel of ['lan', 'local']) {
        expect((await get('/sessions', peer({ 'x-test-channel': channel }))).status, channel).toBe(403);
      }
      for (const channel of ['tailnet', 'https']) {
        expect((await get('/sessions', peer({ 'x-test-channel': channel }))).status, channel).toBe(200);
      }
    });

    it('lists only shared, live sessions and counts the others', async () => {
      levels.set('c1', 'Air', 'read');
      const body = await (await get('/sessions', peer())).json();
      expect(body.data.sessions.map((s: { id: string }) => s.id)).toEqual(['aaaaaaaa-1111', 'aaaaaaaa-2222']);
      expect(body.data.hidden).toBe(1);
      const withEnded = await (await get('/sessions?ended=1', peer())).json();
      expect(withEnded.data.sessions.map((s: { id: string }) => s.id)).toContain('cccccccc-4444');
      expect(JSON.stringify(body)).not.toContain('Private');
    });

    it('describes one shared session by id or unique start, and a hidden one is 404 like a missing one', async () => {
      levels.set('c1', 'Air', 'read');
      expect((await (await get('/sessions/aaaaaaaa-1111', peer())).json()).data.session.title).toBe('Shared one');
      expect((await get('/sessions/aaaaaaaa', peer())).status).toBe(409);
      expect((await get('/sessions/bbbbbbbb-3333', peer())).status).toBe(404);
      expect((await get('/sessions/bbbbbb', peer())).status).toBe(404);
      expect((await get('/sessions/zzzzzz', peer())).status).toBe(404);
      expect(activity.list().map((r) => r.outcome)).toContain('not-found');
    });

    it('checks the level before it says whether a session exists', async () => {
      const res = await get('/sessions/aaaaaaaa-1111', peer());
      expect(res.status).toBe(403);
      expect(activity.list()[0]).toMatchObject({ action: 'get', outcome: 'not-allowed' });
    });

    it('shows the owner when a central last read here', async () => {
      levels.set('c1', 'Air', 'read');
      await get('/sessions', peer());
      const body = await (await get('/computers', owner)).json();
      expect(body.data.computers[0].lastUsedAt).toEqual(expect.any(Number));
      expect((await (await get('/activity', owner)).json()).data.activity[0]).toMatchObject({ central: 'a central', outcome: 'ok' });
    });
  });
});
