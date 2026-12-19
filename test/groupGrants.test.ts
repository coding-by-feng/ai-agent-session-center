// test/groupGrants.test.ts — plan Part E (Dec 19 2026): team grants on this computer. Highest grant wins, Private
// beats all, members see live sessions only, a broken file grants nothing, and only this Mac manages grants.
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createGroupGrantStore, memberAccess, memberMayStart, peerLevelOf, MAX_GROUP_GRANTS, type GroupGrant,
} from '../server/groups/groupGrants.js';
import { createGroupGrantsRouter } from '../server/groups/groupGrantsRouter.js';

const G = 'team-alpha-01';
const OTHER = 'team-beta-002';
const roomOf = (id: string) => (id === 's-room' ? 'room-1' : null);
const grant = (over: Partial<GroupGrant>): GroupGrant => ({ groupId: G, scope: { kind: 'computer' }, level: 'view', files: 'none', canStart: false, ...over });

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'aasc-group-grants-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('memberAccess', () => {
  const grants = [
    grant({ scope: { kind: 'project', path: '/w/app' }, level: 'view', files: 'read' }),
    grant({ scope: { kind: 'session', sessionId: 's-app' }, level: 'operate' }),
    grant({ scope: { kind: 'room', roomId: 'room-1' }, level: 'manage', files: 'write' }),
    grant({ groupId: OTHER, scope: { kind: 'computer' }, level: 'manage', files: 'write' }),
  ];

  it('takes the highest level and files of every grant that covers the session', () => {
    expect(memberAccess(grants, G, { sessionId: 's-app', projectPath: '/w/app/sub' }, roomOf)).toEqual({ level: 'operate', files: 'read' });
    expect(memberAccess(grants, G, { sessionId: 's-room', projectPath: '/elsewhere' }, roomOf)).toEqual({ level: 'manage', files: 'write' });
  });

  it('shows nothing outside every grant, to another team, when Private, or once ended', () => {
    expect(memberAccess(grants, G, { sessionId: 's-x', projectPath: '/w/application' }, roomOf)).toBeNull();
    expect(memberAccess(grants, 'team-none-0', { sessionId: 's-app', projectPath: '/w/app' }, roomOf)).toBeNull();
    expect(memberAccess(grants, OTHER, { sessionId: 's-app', projectPath: '/w/app', groupPrivate: true }, roomOf)).toBeNull();
    expect(memberAccess(grants, OTHER, { sessionId: 's-app', status: 'ended' }, roomOf)).toBeNull();
    expect(memberAccess(grants, G, null, roomOf)).toBeNull();
  });

  it('lets a member start a session only under a computer or project grant with canStart', () => {
    const g = [grant({ scope: { kind: 'project', path: '/w/app' }, canStart: true }), grant({ scope: { kind: 'room', roomId: 'r' }, canStart: true })];
    expect(memberMayStart(g, G, '/w/app/sub')).toBe(true);
    expect(memberMayStart(g, G, '/w/other')).toBe(false);
    expect(memberMayStart([grant({ canStart: false })], G, '/w/app')).toBe(false);
    expect(peerLevelOf('operate')).toBe('act');
  });
});

describe('createGroupGrantStore', () => {
  it('replaces a team-and-scope slot, removes one, forgets a team, and survives a reload', () => {
    const path = join(dir, 'grants.json');
    const store = createGroupGrantStore(path);
    store.put(grant({ level: 'view' }));
    store.put(grant({ level: 'manage' }));
    store.put(grant({ groupId: OTHER }));
    expect(store.list().filter((g) => g.groupId === G)).toEqual([grant({ level: 'manage' })]);
    expect(createGroupGrantStore(path).list()).toHaveLength(2);
    expect(store.remove(G, { kind: 'computer' })).toBe(true);
    expect(store.remove(G, { kind: 'computer' })).toBe(false);
    expect(store.forgetGroup(OTHER)).toBe(1);
    expect(store.list()).toEqual([]);
  });

  it('grants nothing from a file that does not parse, and stops at the limit', () => {
    const path = join(dir, 'broken.json');
    writeFileSync(path, '{"version":1,"grants":[{"groupId":"x"}]}');
    expect(createGroupGrantStore(path).list()).toEqual([]);
    const store = createGroupGrantStore(join(dir, 'full.json'));
    for (let i = 0; i < MAX_GROUP_GRANTS; i++) store.put(grant({ scope: { kind: 'session', sessionId: `s-${i}` } }));
    expect(() => store.put(grant({ scope: { kind: 'session', sessionId: 'one-more' } }))).toThrow(/At most/);
  });
});

describe('/api/group-grants', () => {
  let server: Server;
  let base = '';
  const setPrivate = vi.fn((id: string) => id === 's1');
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', createGroupGrantsRouter({ store: createGroupGrantStore(join(dir, 'route.json')), isLocal: (req) => !req.get('x-remote'), setPrivate }));
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const a = server.address();
    if (a && typeof a === 'object') base = `http://127.0.0.1:${a.port}`;
  });
  afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
  const send = (method: string, path: string, body?: unknown, remote = false) => fetch(`${base}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(remote ? { 'x-remote': '1' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });

  it('answers a remote device 404 on every route and changes nothing', async () => {
    expect((await send('GET', '/group-grants', undefined, true)).status).toBe(404);
    expect((await send('PUT', '/group-grants', grant({}), true)).status).toBe(404);
    expect((await send('POST', '/sessions-private/s1', { private: true }, true)).status).toBe(404);
    expect(setPrivate).not.toHaveBeenCalled();
    expect(((await (await send('GET', '/group-grants')).json()) as { data: { grants: unknown[] } }).data.grants).toEqual([]);
  });

  it('lets this Mac add, list and remove a grant, refuses a bad one, and marks a session Private', async () => {
    expect((await send('PUT', '/group-grants', { ...grant({}), level: 'owner' })).status).toBe(400);
    expect((await send('PUT', '/group-grants', grant({ scope: { kind: 'project', path: 'relative' } }))).status).toBe(400);
    // `//` or `/.` would resolve to the whole disk (security review, Dec 19 2026).
    for (const path of ['//', '/.', '/tmp/..']) expect((await send('PUT', '/group-grants', grant({ scope: { kind: 'project', path } }))).status, path).toBe(400);
    expect((await send('PUT', '/group-grants', grant({ scope: { kind: 'project', path: '/w/app/../app/' } }))).status).toBe(200);
    const kept = ((await (await send('GET', '/group-grants')).json()) as { data: { grants: GroupGrant[] } }).data.grants;
    expect(kept.find((g) => g.scope.kind === 'project')?.scope).toEqual({ kind: 'project', path: '/w/app' });
    expect((await send('DELETE', '/group-grants', { groupId: G, scope: { kind: 'project', path: '/w/app' } })).status).toBe(200);
    expect((await send('PUT', '/group-grants', grant({ level: 'operate' }))).status).toBe(200);
    expect(((await (await send('GET', '/group-grants')).json()) as { data: { grants: GroupGrant[] } }).data.grants[0].level).toBe('operate');
    expect((await send('DELETE', '/group-grants', { groupId: G, scope: { kind: 'computer' } })).status).toBe(200);
    expect((await send('POST', '/sessions-private/s1', { private: true })).status).toBe(200);
    expect((await send('POST', '/sessions-private/nope', { private: true })).status).toBe(404);
  });
});
