// A team member's file and start routes on Peer Control (plan Part E, Dec 20 2026, server/peerControl/memberRoutes.ts).
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter, type PeerChannel } from '../server/peerControl/router.js';
import { MEMBER_STARTS_PER_HOUR } from '../server/peerControl/memberRoutes.js';
import { memberMayReach } from '../server/groups/memberGate.js';
import { memberAccess, memberMayStart, memberStartFolders, peerLevelOf, type GroupGrant } from '../server/groups/groupGrants.js';
import type { Session } from '../src/types/index.js';
import { makeSession } from './mcp/toolHarness.js';

const GROUP = 'group-aaaa1';
let dir: string;
let project: string;
let server: Server | null = null;
let base: string;
let grants: GroupGrant[];
let calls: Array<{ path: string; body: unknown }>;
let activity: ReturnType<typeof createPeerActivityLog>;

const as = (computer: string, init: RequestInit = {}): RequestInit => ({
  ...init, headers: { 'x-test-computer': computer, 'content-type': 'application/json', ...(init.headers ?? {}) },
});
const grant = (g: Partial<GroupGrant> & Pick<GroupGrant, 'scope'>): GroupGrant => ({
  groupId: GROUP, level: 'operate', files: 'none', canStart: false, ...g,
});

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'aasc-member-routes-')));
  project = join(dir, 'app');
  await mkdir(join(project, 'src'), { recursive: true });
  await writeFile(join(project, 'README.md'), '# app\n');
  await writeFile(join(project, '.env'), 'TOKEN=x\n');
  calls = [];
  grants = [];
  activity = createPeerActivityLog(dir);
  const sessions: Session[] = [
    makeSession('in-app', { projectPath: project, remoteVisible: false }),
    makeSession('private-app', { projectPath: project, groupPrivate: true }),
  ];
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: () => false,
    computerOf: (req) => {
      const id = req.headers['x-test-computer'];
      return typeof id === 'string' ? { id, label: `Computer ${id}` } : null;
    },
    channelOf: (req) => (req.headers['x-test-channel'] as PeerChannel | undefined) ?? 'tailnet',
    sessions: () => sessions,
    rooms: () => [],
    canSee: (s) => s.remoteVisible === true,
    pairedComputers: () => [{ id: 'paired-1', label: 'Air', lastSeenAt: 1 }],
    levels: createPeerLevelStore(dir),
    activity,
    acts: {
      call: async (_computerId, call) => {
        calls.push({ path: call.path, body: call.body });
        return { status: 200, data: { ok: true, terminalId: `new-${calls.length}` } };
      },
    },
    memberRule: (computerId) => (computerId === 'member-1'
      ? (s) => { const a = memberAccess(grants, GROUP, s, () => []); return a ? peerLevelOf(a.level) : null; }
      : null),
    memberGrant: (computerId) => (computerId === 'member-1'
      ? {
        files: (s) => memberAccess(grants, GROUP, s, () => [])?.files ?? 'none',
        mayStart: (f) => memberMayStart(grants, GROUP, f),
        startFolders: () => memberStartFolders(grants, GROUP),
      }
      : null),
  }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
});
afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = null;
  await rm(dir, { recursive: true, force: true });
});

describe('member file routes', () => {
  it('follow the grant: none → 403, read → read only, write → write; secrets and other sessions are 404', async () => {
    grants = [grant({ scope: { kind: 'project', path: project } })];
    expect((await fetch(`${base}/sessions/in-app/files`, as('member-1'))).status).toBe(403);

    grants = [grant({ scope: { kind: 'project', path: project }, files: 'read' })];
    const list = await (await fetch(`${base}/sessions/in-app/files`, as('member-1'))).json();
    expect(list.data.entries.map((e: { name: string }) => e.name)).toEqual(['README.md', 'src']);
    expect(list.data.canWrite).toBe(false);
    const readme = await (await fetch(`${base}/sessions/in-app/files?path=README.md`, as('member-1'))).json();
    expect(readme.data.text).toBe('# app\n');
    expect((await fetch(`${base}/sessions/in-app/files?path=.env`, as('member-1'))).status).toBe(404);
    expect((await fetch(`${base}/sessions/in-app/files?path=../`, as('member-1'))).status).toBe(400);
    const put = (body: unknown) => fetch(`${base}/sessions/in-app/files`, as('member-1', { method: 'PUT', body: JSON.stringify(body) }));
    expect((await put({ path: 'README.md', text: 'x' })).status).toBe(403);

    grants = [grant({ scope: { kind: 'project', path: project }, files: 'write' })];
    expect((await put({ path: 'README.md', text: '# edited\n' })).status).toBe(200);
    expect(await readFile(join(project, 'README.md'), 'utf8')).toBe('# edited\n');
    expect((await put({ path: '.env', text: 'stolen' })).status).toBe(404);
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('TOKEN=x\n');

    // Private beats the grant; a paired computer (not a member) and an unknown caller never reach these routes.
    expect((await fetch(`${base}/sessions/private-app/files`, as('member-1'))).status).toBe(404);
    expect((await fetch(`${base}/sessions/in-app/files`, as('paired-1'))).status).toBe(404);
    expect((await fetch(`${base}/sessions/in-app/files`)).status).toBe(404);
    // Over plain LAN the channel rule refuses, as for every act.
    expect((await fetch(`${base}/sessions/in-app/files`, as('member-1', { headers: { 'x-test-channel': 'lan' } }))).status).toBe(403);
    const acts = activity.list().map((a) => `${a.act}:${a.outcome}`);
    expect(acts).toEqual(expect.arrayContaining(['files-read:ok', 'files-write:ok', 'files-write:not-allowed']));
  });
});

describe('member start route', () => {
  const start = (folder: string, agent = 'claude', who = 'member-1') =>
    fetch(`${base}/start`, as(who, { method: 'POST', body: JSON.stringify({ folder, agent }) }));

  it('starts only where canStart covers, with a fixed command and no folder trust', async () => {
    grants = [grant({ scope: { kind: 'project', path: project } })];
    expect((await start(project)).status).toBe(403);
    grants = [grant({ scope: { kind: 'project', path: project }, canStart: true })];
    const ok = await start(join(project, 'src'), 'codex');
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.sessionId).toBe('new-1');
    expect(calls).toEqual([{ path: '/api/terminals', body: {
      host: 'localhost', workingDir: join(project, 'src'), command: 'codex', forceNew: true, requireExistingDir: true, autoConfirmTrust: false,
    } }]);
    expect((await start(dir)).status).toBe(403);
    expect((await start(project, 'bash')).status).toBe(400);
    expect((await fetch(`${base}/start`, as('member-1', { method: 'POST', body: JSON.stringify({ folder: project, agent: 'claude', command: 'rm -rf /' }) }))).status).toBe(400);
    expect((await start(project, 'claude', 'paired-1')).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('limits how many sessions a member starts in an hour', async () => {
    grants = [grant({ scope: { kind: 'computer' }, canStart: true })];
    for (let i = 0; i < MEMBER_STARTS_PER_HOUR; i++) expect((await start(project)).status).toBe(200);
    expect((await start(project)).status).toBe(429);
    expect(calls).toHaveLength(MEMBER_STARTS_PER_HOUR);
  });
});

describe('the member gate lets these routes through, and nothing beside them', () => {
  it('allows files and start, but not other methods or paths', () => {
    expect(memberMayReach('GET', '/peer-control/sessions/abc/files')).toBe(true);
    expect(memberMayReach('PUT', '/peer-control/sessions/abc/files')).toBe(true);
    expect(memberMayReach('POST', '/peer-control/start')).toBe(true);
    expect(memberMayReach('DELETE', '/peer-control/sessions/abc/files')).toBe(false);
    expect(memberMayReach('POST', '/peer-control/sessions/abc/files')).toBe(false);
    expect(memberMayReach('GET', '/peer-control/start')).toBe(false);
    expect(memberMayReach('POST', '/terminals')).toBe(false);
  });
});

describe('the member list says what each session allows', () => {
  it('adds files per row and the folders it may start in; nothing for a paired computer', async () => {
    grants = [grant({ scope: { kind: 'project', path: project }, files: 'read', canStart: true })];
    const list = await (await fetch(`${base}/sessions`, as('member-1'))).json();
    expect(list.data.sessions.map((r: { id: string; files?: string }) => [r.id, r.files])).toEqual([['in-app', 'read']]);
    expect(list.data.start).toEqual({ folders: [project] });
    grants = [grant({ scope: { kind: 'computer' }, canStart: true })];
    expect((await (await fetch(`${base}/sessions`, as('member-1'))).json()).data.start).toEqual({ folders: 'any' });
    grants = [grant({ scope: { kind: 'project', path: project } })];
    expect((await (await fetch(`${base}/sessions`, as('member-1'))).json()).data.start).toBeUndefined();
  });
});
