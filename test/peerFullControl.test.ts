// peerFullControl.test.ts — Full control between computers (Dec 31 2026): the top Peer Control level. What it opens on
// the peer routes (unshared sessions, files, new sessions), who may turn it on, and what an older computer is told.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore, levelAllows, type PeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter, type PeerChannel } from '../server/peerControl/router.js';
import { isFullComputer, loadFullComputers, notePeerClient, peerClientSees } from '../server/peerControl/fullComputers.js';
import { memberRead, memberStartFolder, memberWrite } from '../server/groups/memberFiles.js';
import type { Session } from '../src/types/index.js';
import { makeSession } from './mcp/toolHarness.js';

let dir: string;
let project: string;
let server: Server;
let base: string;
let levels: PeerLevelStore;
let calls: Array<{ path: string; body: unknown; as: string }>;
let changes: number;
let member: string | null;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'peer-full-')));
  project = join(dir, 'app');
  await mkdir(join(dir, 'store'));
  await mkdir(project);
  await writeFile(join(project, 'README.md'), '# app\n');
  await writeFile(join(project, '.env'), 'TOKEN=x\n');
  levels = createPeerLevelStore(join(dir, 'store'));
  calls = [];
  changes = 0;
  member = null;
  const sessions: Session[] = [
    makeSession('shared-1', { projectPath: project, remoteVisible: true }),
    makeSession('central-2', { projectPath: project, remoteVisible: true, terminalId: 'term-3', central: { centralId: 'cen-2', kind: 'global', scopeRef: null } }),
    makeSession('central-1', { projectPath: project, remoteVisible: false, terminalId: 'term-2', central: { centralId: 'cen-1', kind: 'global', scopeRef: null } }),
    makeSession('private-1', { projectPath: project, remoteVisible: false, terminalId: 'term-1' }),
  ];
  const app = express();
  app.use(express.json());
  app.use('/api/peer-control', createPeerControlRouter({
    isLocal: (req) => req.headers['x-test-owner'] === '1',
    computerOf: (req) => (typeof req.headers['x-test-computer'] === 'string' ? { id: req.headers['x-test-computer'], label: 'Air' } : null),
    channelOf: (req) => (req.headers['x-test-channel'] as PeerChannel | undefined) ?? 'tailnet',
    sessions: () => sessions,
    rooms: () => [],
    canSee: (s) => s.remoteVisible === true,
    pairedComputers: () => [{ id: 'c1', label: 'Air', lastSeenAt: 1, origin: 'account' }],
    levels,
    mayGrantFull: (req) => req.headers['x-aasc-window'] === 'the-window',
    onLevelsChanged: () => { changes += 1; },
    activity: createPeerActivityLog(join(dir, 'store')),
    acts: { call: async (_id, call, as) => { calls.push({ path: call.path, body: call.body, as }); return { status: 200, data: { ok: true, terminalId: 'term-new' } }; } },
    memberRule: (id) => (id === member ? () => null : null),
  }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/peer-control`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const ask = async (path: string, over: { method?: string; body?: unknown; actor?: 'person' | 'central'; channel?: string } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: over.method ?? 'GET',
    headers: {
      'content-type': 'application/json', 'x-test-computer': 'c1', 'x-aasc-actor': over.actor ?? 'person',
      ...(over.channel ? { 'x-test-channel': over.channel } : {}),
    },
    ...(over.body === undefined ? {} : { body: JSON.stringify(over.body) }),
  });
  return { status: res.status, json: await res.json() as { data: Record<string, unknown>; error?: string; code?: string } };
};
const grant = (body: Record<string, string>, window = true) => fetch(`${base}/computers/c1`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', 'x-test-owner': '1', ...(window ? { 'x-aasc-window': 'the-window' } : {}) },
  body: JSON.stringify(body),
});
const ids = (json: { data: Record<string, unknown> }) => (json.data.sessions as Array<{ id: string }>).map((s) => s.id).sort();

describe('turning it on', () => {
  it('is the top level and never a default', () => {
    expect(levelAllows('full', 'manage')).toBe(true);
    expect(levelAllows('manage', 'full')).toBe(false);
    for (const origin of ['account', 'code'] as const) expect(Object.values(levels.levelsOf('new', origin))).not.toContain('full');
  });

  it('takes this computer’s own window; turning it off, and the other level beside it, do not', async () => {
    const refused = await grant({ people: 'full' }, false);
    expect(refused.status).toBe(403);
    expect((await refused.json() as { code: string }).code).toBe('WINDOW_ONLY');
    expect((await grant({ level: 'full' }, false)).status).toBe(403);
    expect(levels.levelsOf('c1', 'account')).toEqual({ people: 'act', central: 'read' });

    expect((await grant({ people: 'full' })).status).toBe(200);
    expect((await grant({ level: 'ask' }, false)).status).toBe(200);
    expect(levels.levelsOf('c1', 'account')).toEqual({ people: 'full', central: 'ask' });
    expect((await grant({ people: 'manage' }, false)).status).toBe(200);
    expect(levels.levelsOf('c1', 'account').people).toBe('manage');
    expect(changes).toBe(3);
  });
});

describe('what it opens', () => {
  it('every session, their files and new sessions; one level lower: shared sessions only', async () => {
    await grant({ people: 'manage' });
    const before = await ask('/sessions');
    expect(ids(before.json)).toEqual(['central-2', 'shared-1']);
    expect(before.json.data).toMatchObject({ level: 'manage', hidden: 2 });
    expect(before.json.data.full).toBeUndefined();
    expect(before.json.data.start).toBeUndefined();
    expect((await ask('/sessions/private-1')).status).toBe(404);
    expect((await ask('/sessions/shared-1/files')).status).toBe(404);
    expect((await ask('/start', { method: 'POST', body: { folder: project, agent: 'claude' } })).status).toBe(404);

    await grant({ people: 'full' });
    const all = await ask('/sessions');
    expect(ids(all.json)).toEqual(['central-1', 'central-2', 'private-1', 'shared-1']);
    // An older AASC reads no level it doesn't know: it is told `manage`.
    expect(all.json.data).toMatchObject({ level: 'manage', full: true, hidden: 0, start: { folders: 'any' } });
    expect((all.json.data.sessions as Array<{ files: string }>).every((s) => s.files === 'write')).toBe(true);
    expect((await ask('/sessions/private-1')).status).toBe(200);
    expect((await ask('/sessions/private-1/act', { method: 'POST', body: { action: 'kill', key: 'k-1-abcdef' } })).status).toBe(200);
  });

  it('files can be read and written, secrets never', async () => {
    await grant({ people: 'full' });
    expect((await ask('/sessions/private-1/files?path=README.md')).json.data.text).toBe('# app\n');
    expect((await ask('/sessions/private-1/files', { method: 'PUT', body: { path: 'README.md', text: '# new\n' } })).status).toBe(200);
    expect(await readFile(join(project, 'README.md'), 'utf8')).toBe('# new\n');
    expect((await ask('/sessions/private-1/files?path=.env')).status).toBe(404);
    expect((await ask('/sessions/private-1/files', { method: 'PUT', body: { path: '.env', text: 'x' } })).status).toBe(404);
  });

  it('starts a session with the fixed command, through this computer’s own route', async () => {
    await grant({ people: 'full' });
    expect((await ask('/start', { method: 'POST', body: { folder: project, agent: 'claude' } })).status).toBe(200);
    // The internal client adds /api itself (server/mcp/client.ts): `/api/terminals` here answered 404 for every team member.
    expect(calls).toEqual([expect.objectContaining({ path: '/terminals', as: 'person', body: expect.objectContaining({ command: 'claude', workingDir: project, autoConfirmTrust: false }) })]);
  });

  it('is the people’s or the centrals’, never both from one', async () => {
    await grant({ people: 'full' });
    expect(ids((await ask('/sessions', { actor: 'central' })).json)).toEqual(['shared-1']);
    expect((await ask('/start', { method: 'POST', body: { folder: project, agent: 'claude' }, actor: 'central' })).status).toBe(404);
    await grant({ people: 'read', level: 'full' });
    // Never this computer's own central: theirs would steer it and borrow its tools.
    const central = await ask('/sessions', { actor: 'central' });
    expect(ids(central.json)).toEqual(['private-1', 'shared-1']);
    for (const id of ['central-1', 'central-2']) expect((await ask(`/sessions/${id}/act`, { method: 'POST', actor: 'central', body: { action: 'proceed' } })).status, id).toBe(404);
    expect(ids((await ask('/sessions')).json)).toEqual(['central-2', 'shared-1']);
  });

  it('nothing over plain HTTP, and nothing for a team member’s device', async () => {
    await grant({ people: 'full', level: 'full' });
    expect((await ask('/sessions', { channel: 'lan' })).status).toBe(403);
    expect((await ask('/sessions/private-1/files', { channel: 'lan' })).status).toBe(404);
    expect((await ask('/start', { method: 'POST', body: { folder: project, agent: 'claude' }, channel: 'lan' })).status).toBe(404);
    member = 'c1';
    expect(ids((await ask('/sessions')).json)).toEqual([]);
  });
});

describe('the computers the live connection asks about', () => {
  const g = (computerId: string, level: 'off' | 'manage' | 'full', people?: 'off' | 'manage' | 'full') => ({ computerId, level, ...(people ? { people } : {}), label: 'x', setAt: 1 });
  afterEach(() => { loadFullComputers([]); });

  it('are those whose people have it; a member never, an unknown id never', () => {
    expect(loadFullComputers([g('aaaaaaaa-1', 'off', 'full'), g('bbbbbbbb-2', 'full', 'manage'), g('cccccccc-3', 'full')])).toEqual(['aaaaaaaa-1', 'cccccccc-3']);
    expect(isFullComputer('aaaaaaaa-1')).toBe(true);
    expect(isFullComputer('bbbbbbbb-2')).toBe(false);
    for (const none of [null, undefined, '', 'zz']) expect(isFullComputer(none)).toBe(false);
    // A prompt of theirs that waits for its turn asks by the client id this server gave it.
    const [hidden, shared] = [makeSession('h', { remoteVisible: false }), makeSession('s', { remoteVisible: true })];
    notePeerClient('peer:aaaaaaaa', 'aaaaaaaa-1');
    notePeerClient('peer:bbbbbbbb', 'bbbbbbbb-2');
    expect(peerClientSees('peer:aaaaaaaa', hidden)).toBe(true);
    expect(peerClientSees('peer:aaaaaaaa', null)).toBe(false);
    for (const other of ['peer:bbbbbbbb', 'peer:cccccccc', 'peer:', 'mcp:peer:aaaaaaaa']) {
      expect(peerClientSees(other, hidden), other).toBe(false);
      expect(peerClientSees(other, shared), other).toBe(true);
    }
    // A team member's follows its grants: an unshared session it was given, not a shared one it wasn't.
    const member = () => (s: Session) => (s.sessionId === 'h' ? 'act' : null);
    expect(loadFullComputers([g('aaaaaaaa-1', 'off', 'full')], member)).toEqual(['cccccccc-3']);
    expect(isFullComputer('aaaaaaaa-1')).toBe(false);
    expect(peerClientSees('peer:aaaaaaaa', hidden)).toBe(true);
    expect(peerClientSees('peer:aaaaaaaa', shared)).toBe(false);
  });
});

describe('AASC’s own data and the home folder', () => {
  const env = { HOME: process.env.HOME, DATA: process.env.APP_USER_DATA };
  afterEach(() => {
    process.env.HOME = env.HOME;
    if (env.DATA === undefined) delete process.env.APP_USER_DATA;
    else process.env.APP_USER_DATA = env.DATA;
  });

  // Found in review: start a session in ~, then write people:"full" into peer-control.json through its Files.
  it('are out of reach of its files, so it can’t raise its own level or read the password hash', async () => {
    const home = join(dir, 'home');
    const data = join(home, 'Library', 'Application Support', 'aasc');
    const repoData = join(home, 'code', 'data');
    for (const d of [data, repoData, join(home, '.config'), join(home, 'code', 'src')]) await mkdir(d, { recursive: true });
    for (const f of [join(data, 'peer-control.json'), join(repoData, 'peer-control.json'), join(home, '.zshrc'), join(home, '.config', 'x.txt'), join(home, 'code', 'src', 'a.ts')]) await writeFile(f, 'old');
    process.env.HOME = home;
    process.env.APP_USER_DATA = data;
    const rel = 'Library/Application Support/aasc/peer-control.json';
    await expect(memberRead(home, '')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberRead(home, rel)).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(home, rel, 'new')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(home, '.zshrc', 'new')).rejects.toMatchObject({ reason: 'not-found' });
    for (const root of [dir, data, join(home, 'Library'), join(home, '.config')]) await expect(memberRead(root, ''), root).rejects.toMatchObject({ reason: 'not-found' });
    expect(await memberStartFolder(data, () => true, true)).toBeNull();

    // The npm edition keeps its data inside its own folder, which may be a session's project.
    process.env.APP_USER_DATA = repoData;
    const project2 = join(home, 'code');
    expect(await memberRead(project2, 'src/a.ts')).toMatchObject({ text: 'old' });
    for (const p of ['data', 'data/peer-control.json', 'Data/peer-control.json']) await expect(memberRead(project2, p), p).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(project2, 'data/peer-control.json', 'new')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(project2, 'Data/peer-control.json', 'new')).rejects.toMatchObject({ reason: 'not-found' });
    expect(await readFile(join(repoData, 'peer-control.json'), 'utf8')).toBe('old');

    // A second AASC's data, which isn't this server's.
    process.env.APP_USER_DATA = data;
    await writeFile(join(repoData, 'server-config.json'), '{}');
    for (const p of ['data', 'data/server-config.json', 'data/peer-control.json']) await expect(memberRead(project2, p), p).rejects.toMatchObject({ reason: 'not-found' });
    // …and one that keeps its database a folder further down.
    await mkdir(join(home, 'other', 'data'), { recursive: true });
    await writeFile(join(home, 'other', 'server-config.json'), '{}');
    await writeFile(join(home, 'other', 'data', 'sessions.db'), '');
    await expect(memberRead(join(home, 'other'), 'server-config.json')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(project2, 'src/owner.token', 'x')).rejects.toMatchObject({ reason: 'not-found' });
  });

  // Found in the second review: macOS reaches the same folders through its data volume's own path.
  it('leave the projects of a home folder open when AASC keeps its data in that home folder', async () => {
    const home = join(dir, 'home2');
    await mkdir(join(home, 'app'), { recursive: true });
    await writeFile(join(home, 'peer-control.json'), '{}');
    await writeFile(join(home, 'app', 'a.txt'), 'a');
    process.env.HOME = home;
    process.env.APP_USER_DATA = home;
    expect(await memberRead(join(home, 'app'), 'a.txt')).toMatchObject({ text: 'a' });
    await expect(memberRead(home, 'app')).rejects.toMatchObject({ reason: 'not-found' });
  });

  it.runIf(process.platform === 'darwin')('are the same folders under /System/Volumes/Data', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'aasc-home-')));
    const data = join(home, 'code', 'data');
    await mkdir(data, { recursive: true });
    await writeFile(join(data, 'notes.txt'), 'old');
    process.env.HOME = home;
    process.env.APP_USER_DATA = data;
    const other = (p: string) => `/System/Volumes/Data${p}`;
    expect(await realpath(other(home))).toBe(other(home)); // else this proves nothing
    await expect(memberRead(other(home), '')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberRead(other(data), 'notes.txt')).rejects.toMatchObject({ reason: 'not-found' });
    await expect(memberWrite(other(data), 'notes.txt', 'new')).rejects.toMatchObject({ reason: 'not-found' });
    for (const up of ['/System/Volumes/Data', '/System/Volumes']) await expect(memberRead(up, ''), up).rejects.toMatchObject({ reason: 'not-found' });
    expect(await memberStartFolder(other(data), () => true, true)).toBeNull();
    expect(await memberStartFolder(other(home), () => true, false)).toBeNull();
    await rm(home, { recursive: true, force: true });
  });
});

describe('the folder of a new session', () => {
  it('may be written ~/…, and be the home folder with Full control only', async () => {
    expect(await memberStartFolder('~', () => true, true)).toBe(await realpath(process.env.HOME ?? '/'));
    expect(await memberStartFolder('~', () => true)).toBeNull();
    expect(await memberStartFolder('relative/x', () => true, true)).toBeNull();
    expect(await memberStartFolder('/', () => true, true)).toBeNull();
  });
});
