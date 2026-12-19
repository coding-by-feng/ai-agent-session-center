// Team members connect with a team ticket (Dec 19 2026, device-parity plan Part E, docs/feature/server/team-grants.md):
// the computer-enroll exchange with the team's own seal domain, an active record named with the team, written down
// as a member device so the member gate holds it to Peer Control, and revoked if that write fails.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEAM_ACCESS_SEAL_INFO, createComputerEnroll } from '../server/mobile/computerEnroll.js';
import type { RedeemedGroupTicket } from '../server/cloud/groups.js';
import { createDeviceAuth, type MobileDeviceRecord, type MobileDeviceStore } from '../server/mobile/deviceAuth.js';
import { createGroupMemberStore } from '../server/groups/groupMembers.js';

const subtle = globalThis.crypto.subtle;
const MACHINE = '00000000-0000-4000-8000-0000000000aa';
const OTHER_MACHINE = '00000000-0000-4000-8000-0000000000bb';
const CLIENT = '00000000-0000-4000-8000-0000000000cc';
const TICKET = 'k'.repeat(43);
const NONCE = 'a1'.repeat(32);
const BOUND = '192.168.1.57:3333';

function memoryStore(): MobileDeviceStore & { rows: Map<string, MobileDeviceRecord> } {
  const rows = new Map<string, MobileDeviceRecord>();
  return {
    rows,
    insert: (rec) => { rows.set(rec.id, { ...rec }); },
    get: (id) => (rows.has(id) ? { ...rows.get(id)! } : null),
    update: (id, patch) => { const r = rows.get(id); if (r) rows.set(id, { ...r, ...patch }); },
    listLive: () => [...rows.values()].filter((r) => r.status !== 'revoked').map((r) => ({ ...r })),
    remove: (id) => { rows.delete(id); },
  };
}

const b64u = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as ArrayBuffer).toString('base64url');
const fromB64u = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const utf8 = (s: string) => new TextEncoder().encode(s);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** The client's ephemeral key pair, made with WebCrypto. */
async function clientKeyPair(): Promise<{ privateKey: CryptoKey; clientKey: string; raw: Uint8Array; keyHash: string }> {
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, clientKey: b64u(raw), raw, keyHash: createHash('sha256').update(raw).digest('hex') };
}

/** The client's side of the seal, in WebCrypto only: CONTRACT.md section B, to the letter. */
async function openSeal(
  answer: { machineKey: string; iv: string; sealed: string },
  client: { privateKey: CryptoKey; raw: Uint8Array },
  sealSecret: string,
  nonce: string,
  dialled: string,
  domain = 'aasc-access-v1',
): Promise<unknown> {
  const machineRaw = fromB64u(answer.machineKey);
  const machinePub = await subtle.importKey('raw', machineRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: machinePub }, client.privateKey, 256));
  const hkdf = await subtle.importKey('raw', concat(shared, fromB64u(sealSecret)), 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(nonce), info: concat(utf8(domain), client.raw, machineRaw) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64u(answer.iv), additionalData: utf8(`${domain}:${nonce}:${dialled}`), tagLength: 128 },
    key,
    fromB64u(answer.sealed),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}


const GROUP = '00000000-0000-4000-8000-0000000000dd';
const MEMBER_OWNER = '00000000-0000-4000-8000-0000000000ee';

describe('a team member’s enroll', () => {
  let dir: string;
  let store: ReturnType<typeof memoryStore>;
  let auth: ReturnType<typeof createDeviceAuth>;
  let client: Awaited<ReturnType<typeof clientKeyPair>>;
  let sealSecret: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'aasc-team-enroll-'));
    store = memoryStore();
    auth = createDeviceAuth({ store, now: () => 1_000_000, credentialEpoch: () => 'epoch-1' });
    client = await clientKeyPair();
    sealSecret = randomBytes(32).toString('base64url');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const redeemed = (): RedeemedGroupTicket => ({
    clientDeviceId: CLIENT, clientName: 'Bo’s MacBook', clientKind: 'server', email: 'bo@example.com',
    clientKeyHash: client.keyHash, sealSecret, team: { groupId: GROUP, groupName: 'Studio', memberOwnerId: MEMBER_OWNER },
  });
  const make = (members: ReturnType<typeof createGroupMemberStore>) => createComputerEnroll<RedeemedGroupTicket>({
    offered: () => true,
    mode: () => 'auto',
    cloudStatus: () => ({ connection: { deviceId: MACHINE } }),
    redeem: async () => redeemed(),
    sealInfo: TEAM_ACCESS_SEAL_INFO,
    labelOf: (r) => `${r.clientName} · ${r.team.groupName}`,
    afterEnroll: (device, r) => {
      try {
        members.put({ computerId: device.id, groupId: r.team.groupId, groupName: r.team.groupName, memberOwnerId: r.team.memberOwnerId, email: r.email, joinedAt: 1 });
      } catch (error) {
        auth.revoke(device.id);
        throw error;
      }
    },
    deviceAuth: auth,
  });
  const input = () => ({ machineId: MACHINE, ticket: TICKET, clientKey: client.clientKey, nonce: NONCE, boundAddress: BOUND });

  it('makes an active record named with the team, writes it down as a member, and seals with the team domain', async () => {
    const members = createGroupMemberStore(join(dir, 'group-members.json'));
    const out = await make(members).enroll(input());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.device.label).toBe('Bo’s MacBook · Studio');
    expect(out.device.status).toBe('active');
    expect(members.get(out.device.id)).toMatchObject({ groupId: GROUP, memberOwnerId: MEMBER_OWNER, email: 'bo@example.com' });
    const opened = await openSeal(out.answer, client, sealSecret, NONCE, BOUND, TEAM_ACCESS_SEAL_INFO) as { deviceId: string; status: string };
    expect(opened).toMatchObject({ deviceId: out.device.id, status: 'active' });
    // Never opens as a computer of the same account's answer.
    await expect(openSeal(out.answer, client, sealSecret, NONCE, BOUND, 'aasc-access-v1')).rejects.toThrow();
  });

  it('revokes the new record when the member list can’t be written, so it never stands as a paired computer', async () => {
    const path = join(dir, 'group-members.json');
    await writeFile(path, '{broken');
    const members = createGroupMemberStore(path);
    expect(members.healthy()).toBe(false);
    await expect(make(members).enroll(input())).rejects.toThrow();
    expect([...store.rows.values()].every((r) => r.status === 'revoked' || !store.rows.size)).toBe(true);
    expect(auth.list().filter((d) => d.status === 'active')).toEqual([]);
  });
});
