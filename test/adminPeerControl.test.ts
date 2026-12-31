// test/adminPeerControl.test.ts — `aasc-server peer-control` (Dec 8 2026): peer control on a box with no screen. The
// command runs through an admin client that calls the real router over HTTP, as this machine's owner.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pickComputer, runPeerControl } from '../cli/server/peerControl.js';
import { EXIT, type AdminClient } from '../cli/server/http.js';
import { createPeerActivityLog, createPeerLevelStore, type PeerActivityLog, type PeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter } from '../server/peerControl/router.js';

const NOW = 1_800_000_000_000;
let dir: string;
let server: Server;
let client: AdminClient;
let levels: PeerLevelStore;
let activity: PeerActivityLog;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aasc-admin-peer-'));
  levels = createPeerLevelStore(dir);
  activity = createPeerActivityLog(dir);
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: () => true,
    computerOf: () => null,
    channelOf: () => 'local',
    sessions: () => [],
    rooms: () => [],
    canSee: () => false,
    pairedComputers: () => [
      { id: 'c1aa0000', label: 'MacBook-Air', lastSeenAt: null },
      { id: 'c2bb0000', label: 'Studio\u001b[2J', lastSeenAt: null },
    ],
    levels,
    activity,
  }));
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = {
    async request(method, path, body) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
  };
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function run(args: string[], json = false) {
  const lines: string[] = [];
  const code = await runPeerControl({ client, args, json, out: (l) => lines.push(l), now: () => NOW });
  return { code, text: lines.join('\n') };
}

describe('aasc-server peer-control', () => {
  it('lists the paired computers at off, with names made safe for a terminal', async () => {
    const { code, text } = await run([]);
    expect(code).toBe(EXIT.OK);
    expect(text).toContain('c1aa0000  MacBook-Air  centrals off · people there may read');
    expect(text).not.toContain('\u001b');
  });

  it('allows one by name in any case, then turns it off by the start of its ID', async () => {
    expect((await run(['allow', 'macbook-air'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('read');
    expect((await run([])).text).toContain('MacBook-Air  centrals may read ·');
    expect((await run(['off', 'c1a'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('off');
  });

  // R2 (Dec 10 2026): asking, on top of reading.
  it('allow-ask lets that computer’s centrals ask too, and the list and activity say so', async () => {
    expect((await run(['allow-ask', 'MacBook-Air'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('ask');
    expect((await run([])).text).toContain('MacBook-Air  centrals may read and ask');
    activity.add({ computerId: 'c1aa0000', label: 'MacBook-Air', central: 'global central Voice', action: 'ask', sessionId: 'abcdef123', outcome: 'ok' }, NOW - 10_000);
    expect((await run(['activity'])).text).toContain('global central Voice asked session abcdef12');
    expect((await run(['allow', 'c1a'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('read');
  });

  // Dec 15 2026: R3.
  it('allow-act lets that computer’s centrals act too, and the list and activity say so', async () => {
    expect((await run(['allow-act', 'MacBook-Air'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('act');
    expect((await run([])).text).toContain('MacBook-Air  centrals may read, ask and act');
    activity.add({ computerId: 'c1aa0000', label: 'MacBook-Air', central: 'global central Voice', action: 'act', sessionId: 'abcdef123', outcome: 'ok' }, NOW - 10_000);
    expect((await run(['activity'])).text).toContain('global central Voice acted on session abcdef12');
  });

  // Dec 19 2026 (plan Part A): manage for centrals, and a level for people at that computer.
  it('allow-manage and people set the two levels apart', async () => {
    expect((await run(['allow-manage', 'MacBook-Air'])).code).toBe(EXIT.OK);
    expect(levels.levelOf('c1aa0000')).toBe('manage');
    expect((await run(['people', 'MacBook-Air', 'act'])).code).toBe(EXIT.OK);
    expect(levels.levelsOf('c1aa0000', 'code')).toEqual({ people: 'act', central: 'manage' });
    expect((await run([])).text).toContain('centrals may read, ask, act and end or restart · people there may read, ask and act');
    expect((await run(['people', 'MacBook-Air', 'everything'])).text).toContain('Usage:');
    expect(levels.levelsOf('c1aa0000', 'code').people).toBe('act');
  });

  // Dec 31 2026: Full control. A server with no window takes it from its owner's command.
  it('allow-full and people … full give Full control, and say it is every session', async () => {
    const { text } = await run(['allow-full', 'MacBook-Air']);
    expect(text).toContain('every session on this server, shared or not');
    expect((await run(['people', 'MacBook-Air', 'full'])).text).toContain('shared or not');
    expect(levels.levelsOf('c1aa0000', 'code')).toEqual({ people: 'full', central: 'full' });
    expect((await run([])).text).toContain('centrals have full control · people there have full control');
  });

  it('shows what centrals did here', async () => {
    activity.add({ computerId: 'c1aa0000', label: 'MacBook-Air', central: 'global central Voice', action: 'list', sessionId: null, outcome: 'ok' }, NOW - 60_000);
    activity.add({ computerId: 'c1aa0000', label: 'MacBook-Air', central: 'global central Voice', action: 'get', sessionId: 'abcdef123', outcome: 'not-allowed' }, NOW - 30_000);
    const { text } = await run(['activity']);
    expect(text).toContain('global central Voice read session abcdef12 · refused: not-allowed');
    expect(text).toContain('global central Voice listed the shared sessions');
  });

  it('refuses a name nobody has, and a wrong shape', async () => {
    expect((await run(['allow', 'nope'])).code).toBe(EXIT.FAILED);
    expect((await run(['allow'])).code).toBe(EXIT.FAILED);
    expect((await run(['decide', 'c1'])).code).toBe(EXIT.USAGE);
    expect((await run(['allow', 'a', 'b'])).code).toBe(EXIT.USAGE);
  });

  it('says so on a server older than peer control', async () => {
    const old: AdminClient = { request: async () => ({ status: 404, body: null }) };
    const lines: string[] = [];
    expect(await runPeerControl({ client: old, args: [], json: false, out: (l) => lines.push(l), now: () => NOW })).toBe(EXIT.FAILED);
    expect(lines.join('')).toContain('older than Dec 8 2026');
  });
});

describe('pickComputer', () => {
  const rows = [
    { computerId: 'aa11', label: 'Air', level: 'off' as const, lastSeenAt: null, lastUsedAt: null },
    { computerId: 'aa22', label: 'Mini', level: 'off' as const, lastSeenAt: null, lastUsedAt: null },
  ];
  it('takes a name before an ID start, and refuses an ambiguous start', () => {
    expect(pickComputer(rows, 'air')).toBe(rows[0]);
    expect(pickComputer(rows, 'aa2')).toBe(rows[1]);
    expect(typeof pickComputer(rows, 'aa')).toBe('string');
  });
});
