// Team members on this computer (Dec 19 2026, plan Part E, docs/feature/server/team-grants.md): the gate that keeps a
// member device to Peer Control's session routes, and Peer Control reading a member's grants instead of sharing.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPeerActivityLog, createPeerLevelStore } from '../server/peerControl/records.js';
import { createPeerControlRouter, type PeerChannel } from '../server/peerControl/router.js';
import { createMemberGate, memberDeviceOfRequest, memberMayReach } from '../server/groups/memberGate.js';
import { createGroupMemberStore } from '../server/groups/groupMembers.js';
import { memberAccess, peerLevelOf, type GroupGrant } from '../server/groups/groupGrants.js';
import { createComputerToken } from '../server/authManager.js';
import type { Room, Session } from '../src/types/index.js';
import { makeRoom, makeSession } from './mcp/toolHarness.js';

let dir: string;
let server: Server | null = null;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aasc-group-member-'));
});
afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = null;
  await rm(dir, { recursive: true, force: true });
});

async function listen(app: express.Express): Promise<string> {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('the member gate', () => {
  it('lets a member reach only the Peer Control session routes', () => {
    expect(memberMayReach('GET', '/peer-control/sessions')).toBe(true);
    expect(memberMayReach('GET', '/peer-control/sessions/abc-123')).toBe(true);
    expect(memberMayReach('POST', '/peer-control/sessions/abc-123/act')).toBe(true);
    expect(memberMayReach('POST', '/peer-control/sessions/abc-123/ask')).toBe(true);
    expect(memberMayReach('GET', '/peer-control/asks/k1')).toBe(true);
    expect(memberMayReach('GET', '/auth/status')).toBe(true);
    for (const [method, path] of [
      ['GET', '/sessions'], ['POST', '/terminals'], ['GET', '/files/read'], ['GET', '/peer-control/computers'],
      ['PUT', '/peer-control/computers/c1'], ['GET', '/peer-control/activity'], ['GET', '/group-grants'],
      ['DELETE', '/peer-control/sessions/abc'], ['GET', '/resources'], ['POST', '/mobile/pair'], ['GET', '/settings'],
      ['GET', '/peer-control/sessions/../../sessions'], ['POST', '/auth/login'], ['GET', '/auth/status/../../sessions'],
    ]) expect(memberMayReach(method, path), `${method} ${path}`).toBe(false);
  });

  it('answers 404 to a member anywhere else, and leaves everyone else alone', async () => {
    const app = express();
    app.use('/api', createMemberGate({ memberDeviceOf: (req) => (req.get('x-member') ? 'member-device-1' : null) }));
    app.use('/api', (_req, res) => { res.json({ reached: true }); });
    const base = await listen(app);
    const member = { headers: { 'x-member': '1' } };
    expect((await fetch(`${base}/api/sessions`, member)).status).toBe(404);
    expect((await fetch(`${base}/api/peer-control/computers`, member)).status).toBe(404);
    expect(await (await fetch(`${base}/api/peer-control/sessions`, member)).json()).toEqual({ reached: true });
    expect(await (await fetch(`${base}/api/sessions`)).json()).toEqual({ reached: true });
  });

  it('finds a member sign-in in a cookie, a Bearer header or ?token=, so moving it never slips past', () => {
    const token = createComputerToken('member-device-1');
    const other = createComputerToken('paired-computer-9');
    const isMember = (id: string) => id === 'member-device-1';
    const req = (headers: Record<string, string>, url = '/api/sessions') => ({ headers, url }) as never;
    expect(memberDeviceOfRequest(req({ cookie: `auth_token=${token}` }), isMember)).toBe('member-device-1');
    expect(memberDeviceOfRequest(req({ authorization: `Bearer ${token}` }), isMember)).toBe('member-device-1');
    expect(memberDeviceOfRequest(req({}, `/api/sessions?token=${token}`), isMember)).toBe('member-device-1');
    // A member token beside another sign-in still counts as a member's request.
    expect(memberDeviceOfRequest(req({ cookie: `auth_token=${other}`, authorization: `Bearer ${token}` }), isMember)).toBe('member-device-1');
    expect(memberDeviceOfRequest(req({ authorization: `Bearer ${other}` }), isMember)).toBeNull();
    expect(memberDeviceOfRequest(req({ authorization: 'Bearer not-a-token' }), isMember)).toBeNull();
  });
});

describe('member devices on this computer', () => {
  it('keeps each member device with its team, and drops a removed member or a gone team', () => {
    const store = createGroupMemberStore(join(dir, 'group-members.json'));
    const base = { groupName: 'Studio', email: 'b@example.com', joinedAt: 1 };
    store.put({ ...base, computerId: 'device-aaaa1', groupId: 'group-aaaa1', memberOwnerId: 'owner-bbbb1' });
    store.put({ ...base, computerId: 'device-aaaa2', groupId: 'group-aaaa1', memberOwnerId: 'owner-cccc1' });
    store.put({ ...base, computerId: 'device-aaaa3', groupId: 'group-zzzz9', memberOwnerId: 'owner-bbbb1' });
    expect(store.get('device-aaaa1')?.groupId).toBe('group-aaaa1');
    expect(store.removeMember('group-aaaa1', 'owner-bbbb1')).toEqual(['device-aaaa1']);
    expect(store.get('device-aaaa1')).toBeNull();
    expect(store.removeGroup('group-zzzz9')).toEqual(['device-aaaa3']);
    expect(store.list().map((m) => m.computerId)).toEqual(['device-aaaa2']);
  });

  it('lists nobody from a file that does not parse', async () => {
    const path = join(dir, 'group-members.json');
    await (await import('node:fs/promises')).writeFile(path, '{"version":1,"members":[{"computerId":"x"}]}');
    expect(createGroupMemberStore(path).list()).toEqual([]);
  });
});

describe('Peer Control for a team member', () => {
  const GROUP = 'group-aaaa1';
  let sessions: Session[];
  let rooms: Room[];
  let grants: GroupGrant[];
  let base: string;
  let calls: string[];
  beforeEach(async () => {
    calls = [];
    sessions = [
      makeSession('granted-op', { projectPath: '/w/app', remoteVisible: false }),
      makeSession('granted-view', { projectPath: '/w/docs', remoteVisible: false }),
      makeSession('private-one', { projectPath: '/w/app', groupPrivate: true }),
      makeSession('shared-not-granted', { projectPath: '/w/other', remoteVisible: true }),
      makeSession('in-sub-room', { projectPath: '/w/other', remoteVisible: false }),
    ];
    rooms = [
      makeRoom('room-parent', [], 'Parent'),
      { ...makeRoom('room-child', ['in-sub-room'], 'Child'), parentId: 'room-parent' },
    ];
    grants = [
      { groupId: GROUP, scope: { kind: 'project', path: '/w/app' }, level: 'operate', files: 'none', canStart: false },
      { groupId: GROUP, scope: { kind: 'session', sessionId: 'granted-view' }, level: 'view', files: 'none', canStart: false },
      { groupId: GROUP, scope: { kind: 'room', roomId: 'room-parent' }, level: 'view', files: 'none', canStart: false },
      { groupId: 'group-other', scope: { kind: 'computer' }, level: 'manage', files: 'write', canStart: true },
      { groupId: 'group-bbbb2', scope: { kind: 'session', sessionId: 'shared-not-granted' }, level: 'view', files: 'none', canStart: false },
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
      rooms: () => rooms,
      canSee: (s) => s.remoteVisible === true,
      pairedComputers: () => [{ id: 'paired-1', label: 'Air', lastSeenAt: 1 }, { id: 'member-1', label: 'B', lastSeenAt: 1 }],
      levels: createPeerLevelStore(dir),
      activity: createPeerActivityLog(dir),
      acts: {
        call: async (_computerId, call) => {
          calls.push(`${call.method} ${call.path}`);
          return { status: 200, data: { success: true } };
        },
      },
      memberRule: (computerId) => {
        const team = computerId === 'member-1' ? GROUP : computerId === 'member-2' ? 'group-bbbb2' : null;
        if (!team) return null;
        return (s) => {
          const roomOf = (id: string): string[] => {
            const room = rooms.find((r) => r.sessionIds.includes(id));
            return room ? [room.id, ...(room.parentId ? [room.parentId] : [])] : [];
          };
          const access = memberAccess(grants, team, s, roomOf);
          return access ? peerLevelOf(access.level) : null;
        };
      },
    }));
    base = `${await listen(app)}/api/peer-control`;
  });
  const asMember = { headers: { 'x-test-computer': 'member-1' } };

  it('lists only granted live sessions, each with its own level, never a Private or a merely shared one', async () => {
    const body = await (await fetch(`${base}/sessions`, asMember)).json();
    expect(body.success).toBe(true);
    const rows = body.data.sessions as Array<{ id: string; level: string }>;
    expect(rows.map((r) => [r.id, r.level]).sort()).toEqual([
      ['granted-op', 'act'], ['granted-view', 'read'], ['in-sub-room', 'read'],
    ]);
    expect(body.data.level).toBe('act');
    // Never how much else runs here.
    expect(body.data.hidden).toBe(0);
    expect(JSON.stringify(body)).not.toContain('private-one');
    expect(JSON.stringify(body)).not.toContain('shared-not-granted');
  });

  it('names no room that holds only sessions it may not see, and says nothing of the owner’s plan limit', async () => {
    rooms = [...rooms, makeRoom('room-secret', ['private-one', 'shared-not-granted'], 'Secret plans')];
    sessions = sessions.map((s) => (s.sessionId === 'granted-op'
      ? { ...s, interruption: { kind: 'usage_limit', line: 'Weekly limit reached · resets 1:30pm', detectedAt: Date.now() } as Session['interruption'] } : s));
    const body = await (await fetch(`${base}/sessions`, asMember)).json();
    expect(body.data.rooms.map((r: { name: string }) => r.name).sort()).toEqual(['Child', 'Parent']);
    const one = await (await fetch(`${base}/sessions/granted-op`, asMember)).json();
    expect(one.data.session.usageLimit).toBeNull();
    expect(JSON.stringify([body, one])).not.toMatch(/Secret|room-secret|Weekly limit/);
  });

  it('answers 404 for a session its grants do not cover, as for a missing one', async () => {
    for (const id of ['private-one', 'shared-not-granted', 'no-such-session']) {
      expect((await fetch(`${base}/sessions/${id}`, asMember)).status, id).toBe(404);
    }
    expect((await fetch(`${base}/sessions/granted-view`, asMember)).status).toBe(200);
  });

  it('holds a view grant to reading, lets an operate grant act but not manage, and hides an ended session', async () => {
    const act = (id: string, action: string, args: unknown) => fetch(`${base}/sessions/${id}/act`, {
      method: 'POST', headers: { ...asMember.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args }),
    });
    expect((await act('granted-view', 'set_title', { title: 'x' })).status).toBe(403);
    expect(calls).toEqual([]);
    expect((await act('granted-op', 'set_title', { title: 'Renamed' })).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect((await act('granted-op', 'kill', {})).status).toBe(403);
    expect((await act('private-one', 'set_title', { title: 'x' })).status).toBe(404);
    expect(calls).toHaveLength(1);
    sessions = sessions.map((s) => (s.sessionId === 'granted-op' ? { ...s, status: 'ended' } : s));
    const body = await (await fetch(`${base}/sessions`, asMember)).json();
    expect((body.data.sessions as Array<{ id: string }>).map((r) => r.id)).not.toContain('granted-op');
  });

  it('still refuses a plain-HTTP LAN request from a member', async () => {
    const res = await fetch(`${base}/sessions`, { headers: { ...asMember.headers, 'x-test-channel': 'lan' } });
    expect(res.status).toBe(403);
  });

  it('leaves a paired computer on sharing and its owner-set level', async () => {
    const res = await fetch(`${base}/sessions`, { headers: { 'x-test-computer': 'paired-1' } });
    // Its level is off until the owner allows it: refused, and the member's grants never apply to it.
    expect(res.status).toBe(403);
  });

  it('keeps two accounts in different teams apart: each sees and acts on only its own team’s grants', async () => {
    const asB = { headers: { 'x-test-computer': 'member-2' } };
    const b = await (await fetch(`${base}/sessions`, asB)).json();
    expect((b.data.sessions as Array<{ id: string }>).map((r) => r.id)).toEqual(['shared-not-granted']);
    expect(b.data.hidden).toBe(0);
    // Neither reaches the other's session, nor gets the computer-wide grant of a team neither is in.
    expect((await fetch(`${base}/sessions/granted-op`, asB)).status).toBe(404);
    expect((await fetch(`${base}/sessions/shared-not-granted`, asMember)).status).toBe(404);
    const act = await fetch(`${base}/sessions/shared-not-granted/act`, {
      method: 'POST', headers: { ...asB.headers, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'set_title', args: { title: 'x' } }),
    });
    expect(act.status).toBe(403); // view only
    expect(calls).toEqual([]);
  });
});
