// remoteTeamConnect.test.ts — a team member's computer connects to a computer another member shared with the team
// (Dec 19 2026, device-parity plan Part E): the team is read again from THIS computer's own server, a team ticket is
// asked only once an address answers, the enroll goes to /api/mobile/enroll-member, and only an answer sealed with the
// TEAM domain opens. The seal is real; the network is the account fixture's.
import { describe, expect, it } from 'vitest';
import { connectThroughTeam } from '../electron/remote/teamConnect.js';
import type { AccountClientDeps, LocalServer } from '../electron/remote/accountDirectory.js';
import { aascBox, fakeNetwork, sealAsMachine, FIXTURE_PIN, LOCAL_ORIGIN, type FakeNetwork, type FakeRequest } from './remoteAccountFixture.js';

const TEAM = '11111111-1111-4111-8111-111111111111';
const MACHINE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LAN = 'https://192.168.1.20:3333';
const local: LocalServer = { port: 3333 };
const SECRET = 's'.repeat(43);
const TICKET = 't'.repeat(43);
const DEVICE = '22222222-2222-4222-8222-222222222222';

let n = 0;
const deps = (net: FakeNetwork): AccountClientDeps => ({
  fetch: net.fetch, randomHex: () => (++n).toString(16).padStart(64, '0'), timeoutMs: 50, enrollTimeoutMs: 50,
});

const teamAnswer = (over: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    success: true,
    data: {
      id: TEAM, name: 'Studio', role: 'member', members: [], invites: [],
      machines: [{
        deviceId: MACHINE, name: 'Cy’s Mac mini', platform: 'macos', connectable: true, mine: false,
        paths: { lan: '192.168.1.20', tailnet: null, public: null, port: 3333, updatedAt: '2026-12-19T00:00:00.000Z', fp: FIXTURE_PIN }, ...over,
      }],
    },
  },
});

function world(opts: { info?: string; machine?: Record<string, unknown>; enroll?: (req: FakeRequest) => { status: number; body?: unknown } } = {}) {
  const net = fakeNetwork();
  net.at(LOCAL_ORIGIN, (req) => {
    if (req.method === 'GET' && req.path === `/api/resources/cloud/groups/${TEAM}`) return teamAnswer(opts.machine);
    if (req.method === 'POST' && req.path === `/api/resources/cloud/groups/${TEAM}/machines/${MACHINE}/ticket`) {
      return { status: 200, body: { success: true, data: { ticket: TICKET, sealSecret: SECRET, expiresAt: '2026-12-19T00:01:00.000Z' } } };
    }
    return { status: 404, body: {} };
  });
  net.at(LAN, aascBox((req) => {
    if (req.method === 'POST' && req.path === '/api/mobile/enroll-member') {
      if (opts.enroll) return opts.enroll(req);
      const body = req.body as { clientKey: string; nonce: string; ticket: string };
      if (body.ticket !== TICKET) return { status: 401, body: { code: 'INVALID_TICKET' } };
      return {
        status: 201,
        body: {
          success: true,
          data: sealAsMachine({
            clientKey: body.clientKey, sealSecret: SECRET, nonce: body.nonce, boundAddress: '192.168.1.20:3333',
            plaintext: { deviceId: DEVICE, deviceToken: 'd'.repeat(43), status: 'active', confirmCode: null },
            info: opts.info ?? 'aasc-team-access-v1',
          }),
        },
      };
    }
    return { status: 404, body: {} };
  }));
  return net;
}


/** A machine the account lists with no TLS pin yet (the cloud has no `fp` column before its deploy, Dec 24 2026). */
const NO_PIN_YET = 'Cy’s Mac mini’s security key isn’t in your account yet, so nothing was sent to it unencrypted. Connect over Tailscale (turn it on on both computers), or pair Cy’s Mac mini with a link from it.';

describe('connectThroughTeam', () => {
  // Encrypted-only network access (Dec 24 2026).
  it('dials the home network over HTTPS with the pin the team lists', async () => {
    const net = world();
    await connectThroughTeam(deps(net), local, TEAM, MACHINE);
    const enroll = net.calls.find((c) => c.path === '/api/mobile/enroll-member');
    expect(enroll?.url.startsWith('https://192.168.1.20:3333')).toBe(true);
    expect(enroll?.pin).toBe(FIXTURE_PIN);
  });

  it('sends the ticket nowhere for a machine the team lists with no pin and no Tailscale address', async () => {
    const net = world({ machine: { paths: { lan: '192.168.1.20', tailnet: null, public: null, port: 3333, updatedAt: 'x' } } });
    const out = await connectThroughTeam(deps(net), local, TEAM, MACHINE);
    expect(out).toEqual({ ok: false, error: NO_PIN_YET });
    expect(JSON.stringify(out)).not.toMatch(/Update AASC/);
    expect(net.calls.filter((c) => new URL(c.url).origin !== LOCAL_ORIGIN)).toEqual([]);
    expect(net.calls.some((c) => c.path.endsWith('/ticket'))).toBe(false);
  });

  it('reads the team, asks one ticket after the probe, enrolls as a member and opens the team seal', async () => {
    const net = world();
    const out = await connectThroughTeam(deps(net), local, TEAM, MACHINE);
    expect(out).toMatchObject({ ok: true, name: 'Cy’s Mac mini', teamName: 'Studio', via: 'lan', access: { deviceId: DEVICE, status: 'active' } });
    const paths = net.calls.map((c) => `${c.method} ${new URL(c.url).origin === LOCAL_ORIGIN ? 'local' : 'lan'} ${c.path}`);
    expect(paths).toEqual([
      `GET local /api/resources/cloud/groups/${TEAM}`,
      'GET lan /api/auth/status',
      `POST local /api/resources/cloud/groups/${TEAM}/machines/${MACHINE}/ticket`,
      'POST lan /api/mobile/enroll-member',
    ]);
  });

  it('keeps nothing from an answer sealed for an account computer', async () => {
    const out = await connectThroughTeam(deps(world({ info: 'aasc-access-v1' })), local, TEAM, MACHINE);
    expect(out).toEqual({ ok: false, error: 'Something else answered at Cy’s Mac mini’s address. Nothing was saved.' });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['this account’s own computer', { mine: true }, 'That computer is yours: connect to it from your devices.'],
    ['one that must sign in again', { connectable: false }, 'Cy’s Mac mini needs to sign in to AASC Cloud again first.'],
    ['one with no address', { paths: null }, 'Cy’s Mac mini isn’t sharing an address with the team yet.'],
    ['one no longer shared', { deviceId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' }, 'That computer is no longer shared with the team.'],
  ])('asks for no ticket for %s', async (_name, machine, error) => {
    const net = world({ machine });
    expect(await connectThroughTeam(deps(net), local, TEAM, MACHINE)).toEqual({ ok: false, error });
    expect(net.calls.filter((c) => c.path.endsWith('/ticket'))).toEqual([]);
  });

  it('says why the machine refused, in its own words for teams', async () => {
    const net = world({ enroll: () => ({ status: 403, body: { code: 'TEAM_ENROLL_OFF' } }) });
    expect(await connectThroughTeam(deps(net), local, TEAM, MACHINE)).toEqual({ ok: false, error: 'Cy’s Mac mini isn’t open to its teams right now.' });
  });

  it('refuses ids that aren’t ids before asking anything', async () => {
    const net = world();
    expect((await connectThroughTeam(deps(net), local, '../x', MACHINE)).ok).toBe(false);
    expect(net.calls).toEqual([]);
  });
});
