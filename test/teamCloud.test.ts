// Team accounts, this computer's side of the cloud (Dec 19 2026, device-parity plan Part E,
// docs/feature/server/team-grants.md): the allow-listed /v1/groups paths, the client's checks, the local Team routes,
// and the reconcile that ends a removed member's access here on positive proof only.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allowedCloudRoute } from '../server/cloud/client.js';
import { createGroup, getGroup, inviteMember, redeemGroupTicket, type GroupDetail } from '../server/cloud/groups.js';
import { MachineRedeemError } from '../server/cloud/machines.js';
import { CloudError, type CloudClient } from '../server/cloud/types.js';
import { createGroupsRouter } from '../server/cloud/groupsRouter.js';
import { createGroupMemberStore } from '../server/groups/groupMembers.js';
import { createMemberReconcile, devicesToDrop } from '../server/groups/memberReconcile.js';

const G = '00000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-0000000000aa';
const OTHER_PC = '00000000-0000-4000-8000-0000000000bb';
const BO = '00000000-0000-4000-8000-0000000000b0';
const CY = '00000000-0000-4000-8000-0000000000c0';
const KEY = 'A'.repeat(87);
const T43 = 't'.repeat(43);

const client = (answer: (method: string, path: string, body: unknown) => unknown): CloudClient & { calls: Array<[string, string, unknown]> } => {
  const calls: Array<[string, string, unknown]> = [];
  return {
    calls,
    request: async <T,>(method: string, path: string, body?: unknown) => {
      calls.push([method, path, body]);
      const out = answer(method, path, body);
      if (out instanceof Error) throw out;
      return out as T;
    },
  };
};

const detail = (over: Partial<GroupDetail> = {}): GroupDetail => ({
  id: G, name: 'Studio', role: 'owner',
  members: [{ ownerId: BO, email: 'bo@example.com', role: 'member', joinedAt: '2026-12-19T00:00:00.000Z' }],
  invites: [],
  machines: [{ deviceId: ME, name: 'Mac mini', platform: 'macos', ownerId: CY, ownerEmail: null, sharedAt: '2026-12-19T00:00:00.000Z', connectable: true, mine: true, paths: null }],
  ...over,
});

describe('the /v1/groups paths this computer may call', () => {
  it('allows exactly the team routes', () => {
    for (const [m, p] of [
      ['GET', '/v1/groups'], ['POST', '/v1/groups'], ['GET', '/v1/groups/invites'], ['POST', `/v1/groups/invites/${G}/accept`],
      ['POST', '/v1/groups/tickets/redeem'], ['GET', `/v1/groups/${G}`], ['DELETE', `/v1/groups/${G}`],
      ['POST', `/v1/groups/${G}/invites`], ['PUT', `/v1/groups/${G}/members/${BO}`], ['PUT', `/v1/groups/${G}/machines/${ME}`],
      ['POST', `/v1/groups/${G}/tickets`],
    ]) expect(allowedCloudRoute(m, p), `${m} ${p}`).toBe(true);
    for (const [m, p] of [
      ['PUT', `/v1/groups/${G}`], ['GET', `/v1/groups/${G}/tickets`], ['POST', '/v1/groups/x/tickets'],
      ['GET', `/v1/groups/${G}/../machines`], ['DELETE', '/v1/groups'],
    ]) expect(allowedCloudRoute(m, p), `${m} ${p}`).toBe(false);
  });
});

describe('the team client', () => {
  it('checks input before sending anything', async () => {
    const c = client(() => ({}));
    await expect(createGroup(c, '   ')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(createGroup(c, 'Team\u202eevil')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(inviteMember(c, G, 'not-an-email')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(getGroup(c, '../x')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(c.calls).toEqual([]);
  });

  it('sends a JSON body with every write, and refuses an answer of the wrong shape', async () => {
    const c = client((method) => (method === 'POST' ? { id: G, name: 'Studio', role: 'owner', memberCount: 1, machineCount: 0 } : { nope: 1 }));
    await createGroup(c, 'Studio');
    expect(c.calls[0]).toEqual(['POST', '/v1/groups', { name: 'Studio' }]);
    await expect(getGroup(c, G)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('takes only a team member’s redeem answer, never a computer of the same account’s', async () => {
    const team = { relation: 'group', groupId: G, groupName: 'Studio', memberOwnerId: BO, email: 'bo@example.com', clientDeviceId: OTHER_PC, clientName: 'Bo', clientKind: 'server', clientPlatform: 'macos', clientKeyHash: 'a'.repeat(64), sealSecret: T43 };
    const got = await redeemGroupTicket(client(() => team), T43);
    expect(got.team).toEqual({ groupId: G, groupName: 'Studio', memberOwnerId: BO });
    await expect(redeemGroupTicket(client(() => ({ ...team, relation: 'self' })), T43)).rejects.toEqual(new MachineRedeemError('cloud-failed'));
    await expect(redeemGroupTicket(client(() => new CloudError('ticket_used', 'x', 409)), T43)).rejects.toEqual(new MachineRedeemError('used'));
    await expect(redeemGroupTicket(client(() => ({})), 'short')).rejects.toEqual(new MachineRedeemError('invalid'));
  });
});

describe('the reconcile', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aasc-team-reconcile-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const seed = () => {
    const members = createGroupMemberStore(join(dir, 'group-members.json'));
    members.put({ computerId: 'device-bo-1', groupId: G, groupName: 'Studio', memberOwnerId: BO, email: null, joinedAt: 1 });
    members.put({ computerId: 'device-cy-1', groupId: G, groupName: 'Studio', memberOwnerId: CY, email: null, joinedAt: 1 });
    return members;
  };

  it('drops a member no longer in the team, or every member when this computer is unshared or the team is gone', () => {
    const members = seed();
    expect(devicesToDrop(members, G, detail(), ME)).toEqual(['device-cy-1']);
    expect(devicesToDrop(members, G, detail({ machines: [] }), ME).sort()).toEqual(['device-bo-1', 'device-cy-1']);
    expect(devicesToDrop(members, G, 'gone', ME).sort()).toEqual(['device-bo-1', 'device-cy-1']);
  });

  it('acts on a team’s answer and on group_not_found, never on a failed read or a changed connection', async () => {
    const members = seed();
    const revoke = vi.fn();
    let conn: { client: CloudClient; deviceId: string } | null = { client: client(() => ({})), deviceId: ME };
    let read = vi.fn(async () => { throw new CloudError('offline', 'x', 0); });
    const make = () => createMemberReconcile({ members, cloud: () => conn, revoke, read });
    expect(await make().once()).toEqual([]);
    read = vi.fn(async () => { throw new CloudError('backend_error', 'x', 500); });
    expect(await make().once()).toEqual([]);
    read = vi.fn(async () => { conn = { client: conn!.client, deviceId: 'someone-else' }; return detail(); });
    expect(await make().once()).toEqual([]);
    expect(revoke).not.toHaveBeenCalled();
    conn = { client: client(() => ({})), deviceId: ME };
    read = vi.fn(async () => detail());
    expect(await make().once()).toEqual(['device-cy-1']);
    expect(revoke).toHaveBeenCalledWith('device-cy-1');
    read = vi.fn(async () => { throw new CloudError('group_not_found', 'x', 404); });
    expect(await make().once()).toEqual(['device-bo-1']);
    expect(members.list()).toEqual([]);
  });
});

describe('the local Team routes', () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) await new Promise((r) => server!.close(r));
    server = null;
  });
  async function serve(c: CloudClient, connected = true, onTeamClosed = vi.fn()) {
    const app = express();
    app.use(express.json());
    app.use('/groups', createGroupsRouter({
      cloud: { client: c, status: () => (connected ? { state: 'connected', connection: { deviceId: ME } } : { state: 'disconnected', connection: null }) as never },
      onTeamClosed,
    }, (req) => req.get('x-same') === '1'));
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/groups`, onTeamClosed };
  }
  const same = { 'x-same': '1', 'content-type': 'application/json' };

  it('answers only this computer’s page, and nothing without a connection', async () => {
    const { base } = await serve(client(() => ({ groups: [], invites: [] })));
    expect((await fetch(base)).status).toBe(403);
    const ok = await (await fetch(base, { headers: same })).json();
    expect(ok).toEqual({ success: true, data: { groups: [], invites: [], deviceId: ME } });
    server!.close(); server = null;
    const off = await serve(client(() => ({})), false);
    expect((await fetch(off.base, { headers: same })).status).toBe(409);
  });

  it('marks whether this computer is shared, and ends the team’s member devices when sharing stops', async () => {
    const c = client((method, path) => (path === `/v1/groups/${G}` ? detail() : {}));
    const { base, onTeamClosed } = await serve(c);
    const got = await (await fetch(`${base}/${G}`, { headers: same })).json();
    expect(got.data.sharedHere).toBe(true);
    const off = await fetch(`${base}/${G}/share`, { method: 'PUT', headers: same, body: JSON.stringify({ shared: false }) });
    expect(off.status).toBe(200);
    expect(c.calls.at(-1)).toEqual(['DELETE', `/v1/groups/${G}/machines/${ME}`, undefined]);
    expect(onTeamClosed).toHaveBeenCalledWith(G);
    expect((await fetch(`${base}/not-a-uuid`, { headers: same })).status).toBe(400);
  });

  it('leaves for this account only, and never for the owner', async () => {
    const c = client((_m, path) => (path === `/v1/groups/${G}` ? detail({ role: 'member', you: BO }) : {}));
    const { base, onTeamClosed } = await serve(c);
    const leave = (url: string) => fetch(`${url}/${G}/leave`, { method: 'POST', headers: same, body: '{}' });
    expect((await leave(base)).status).toBe(200);
    expect(c.calls.at(-1)).toEqual(['DELETE', `/v1/groups/${G}/members/${BO}`, undefined]);
    expect(onTeamClosed).toHaveBeenCalledWith(G);
    server!.close(); server = null;
    const own = client(() => detail({ role: 'owner', you: CY }));
    expect((await leave((await serve(own)).base)).status).toBe(409);
    expect(own.calls.map(([m]) => m)).toEqual(['GET']);
  });
});
