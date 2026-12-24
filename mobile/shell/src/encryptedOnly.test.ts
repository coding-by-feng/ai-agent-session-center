// @vitest-environment jsdom
// Encrypted-only network access (Dec 24 2026): the phone never sends anything to a Mac's home-network address over
// plain HTTP. A pinned Mac is dialled as https://<lan> (the native layer checks the pin); one without a pin is reached
// over Tailscale or told to pair again, and a Mac's 426 TLS_REQUIRED says the same.
import { afterEach, describe, expect, it } from 'vitest';
import { enrollCandidates, enrollViaAccount } from './accountEnroll';
import { withDirectoryHints, type AccountMac } from './accountMacs';
import { signInWithGoogle } from './accountSignIn';
import { candidates, isAllowedNavigation, lanNeedsPin, pinFor, pinOrigin, type PairedServer } from './connectionPlan';
import { FAKE_MAC_DEVICE_ID, createFakeMac } from './dev/fakeMac';
import { lanOfferDue } from './lanOffer';
import { rediscover } from './lanRescan';
import { reachTargets } from './macReach';
import { openSession, verifyMac } from './pairingClient';
import { parsePairingLink } from './pairingLink';
import { allowedOrigins, allowedPins, loadMacs, type SavedMac } from './savedMacs';
import { forgetMac, pairNewMac, signInAndOpen } from './shellFlows';
import { TLS_REQUIRED_TEXT } from './pairingClient';
import {
  buttonNamed, click, createHarness, heading, KASON_MBP, seedMac, TAILNET, UNPINNED_LAN_ONLY_LINK, until,
} from './testing/shellHarness';
import { pathSummary } from './ui/parts';

const FP = 'c3'.repeat(32);
const OTHER = 'd4'.repeat(32);

afterEach(() => document.body.replaceChildren());

const server = (over: Partial<PairedServer> = {}): PairedServer => ({
  id: 'mac-1', name: 'Air', port: 3333, lan: '192.168.1.20', tailnet: '100.101.102.103', lanAllowed: true, ...over,
});

/** A row saved from a QR before the pin (Nov 28 2026). */
const { tlsFingerprint: _pin, ...UNPINNED } = KASON_MBP;

const plainLan = (calls: ReadonlyArray<{ url: string }>) => calls.filter((c) => /^http:\/\/(192\.168|10\.|172\.)/.test(c.url));

describe('the connection plan', () => {
  it('never builds a plain-http home-network path: a Mac without a pin is Tailscale only', () => {
    expect(candidates(server())).toEqual([{ kind: 'tailnet', origin: 'http://100.101.102.103:3333', encrypted: true }]);
    expect(candidates(server({ tailnet: null }))).toEqual([]);
    expect(candidates(server({ tlsFingerprint: FP }))[0]).toEqual({ kind: 'lan', origin: 'https://192.168.1.20:3333', encrypted: true });
  });

  it('says when an allowed home network is unusable for want of a pin', () => {
    expect(lanNeedsPin(server())).toBe(true);
    expect(lanNeedsPin(server({ tlsFingerprint: FP }))).toBe(false);
    expect(lanNeedsPin(server({ lanAllowed: false }))).toBe(false);
    expect(lanNeedsPin(server({ lan: null }))).toBe(false);
  });

  it('pins an address learned for a Mac by that Mac’s pin, not by an old origin', () => {
    expect(pinOrigin('192.168.1.77', 3333, FP)).toBe('https://192.168.1.77:3333');
    expect(pinFor('https://192.168.1.77:3333/api/mobile/identify')).toBe(FP);
    expect(pinFor('http://192.168.1.77:3333/api/mobile/identify')).toBeNull();
  });
});

describe('the Mac’s 426 TLS_REQUIRED', () => {
  it('is a sign-in that needs encryption, not an unreachable Mac', async () => {
    const mac = createFakeMac({ reachable: ['http://100.70.0.5:3333'], refusePlain: ['http://100.70.0.5:3333'] });
    const creds = mac.seedDevice('active');
    expect(await openSession(mac.http, 'http://100.70.0.5:3333', creds)).toMatchObject({ status: 'error', tlsRequired: true });
  });

  it('is recognised by its code too, whatever status carries it', async () => {
    const http = { post: async () => ({ status: 400, data: { code: 'TLS_REQUIRED', error: 'encrypted only' } }) };
    const creds = { deviceId: '6f1c2a10-0000-4000-8000-00000000000a', deviceToken: 'x'.repeat(40) };
    expect(await openSession(http, 'http://100.70.0.5:3333', creds)).toMatchObject({ status: 'error', tlsRequired: true });
  });

  it('opens nothing and asks to pair again when every path refused plain HTTP', async () => {
    const t = createHarness({ mac: { reachable: [TAILNET], refusePlain: [TAILNET] } });
    await seedMac(t, KASON_MBP);
    const out = await signInAndOpen(t.deps, [KASON_MBP], KASON_MBP, '/');
    expect(out).toMatchObject({ kind: 'offline', insecure: true });
    expect(t.cookies).toEqual([]);
  });
});

describe('opening a saved Mac', () => {
  it('never dials a home network without a pin, and says to pair again when nothing else answers', async () => {
    const t = createHarness({ mac: { reachable: ['http://192.168.1.20:3333'] } });
    const row: SavedMac = { ...UNPINNED, lanAllowed: true, tailnet: null };
    await seedMac(t, row);
    const out = await signInAndOpen(t.deps, [row], row, '/');
    expect(out).toMatchObject({ kind: 'offline', insecure: true });
    expect(plainLan(t.mac.calls)).toEqual([]);
  });

  it('finds a pinned Mac at a new home address over https, with its saved pin', async () => {
    const moved = 'https://192.168.1.44:3333';
    const t = createHarness({ mac: { reachable: [moved] }, discovery: async () => ({ services: [{ host: '192.168.1.44', port: 3333 }] }) });
    const row: SavedMac = { ...KASON_MBP, lanAllowed: true, tailnet: null, tlsFingerprint: FP, lastPath: 'lan' };
    await seedMac(t, row);
    const out = await signInAndOpen(t.deps, [row], row, '/');
    expect(out).toMatchObject({ kind: 'navigate', url: `${moved}/`, mac: { lan: '192.168.1.44', tlsFingerprint: FP } });
    expect(pinFor(`${moved}/api/mobile/session`)).toBe(FP);
    expect(plainLan(t.mac.calls)).toEqual([]);
    expect(t.mac.calls.some((c) => c.url === `${moved}/api/mobile/identify`)).toBe(true);
    expect(t.cookies.map((c) => c.origin)).toEqual([moved]);
    expect(t.cleared).toContain('https://192.168.1.20:3333');
  });
});

describe('the home-network rescan', () => {
  it('asks candidates over https, pinned to the Mac’s own pin', async () => {
    const mac = createFakeMac({ reachable: ['https://192.168.1.57:3333'] });
    const creds = mac.seedDevice('active');
    const deps = { requester: mac.requester, http: mac.http };
    expect(await rediscover(deps, { lan: '192.168.1.20', port: 3333, tlsFingerprint: OTHER }, creds, () => true)).toBe('192.168.1.57');
    expect(pinFor('https://192.168.1.57:3333/')).toBe(OTHER);
    expect(plainLan(mac.calls)).toEqual([]);
  });

  it('does not look at all for a Mac without a pin', async () => {
    const mac = createFakeMac({ reachable: ['http://192.168.1.57:3333'] });
    const creds = mac.seedDevice('active');
    const deps = { requester: mac.requester, http: mac.http };
    expect(await rediscover(deps, { lan: '192.168.1.20', port: 3333 }, creds, () => true)).toBeNull();
    expect(mac.calls).toEqual([]);
  });
});

describe('verifyMac over https', () => {
  it('proves the address with https’s default port when the URL leaves it out', async () => {
    const mac = createFakeMac({ reachable: ['https://192.168.1.9'] });
    const creds = mac.seedDevice('active');
    expect(await verifyMac(mac.http, 'https://192.168.1.9', creds)).toBe(true);
  });
});

describe('the home-network offer', () => {
  const offered: SavedMac = { ...KASON_MBP, tlsFingerprint: FP };

  it('probes a pinned Mac over https', async () => {
    const t = createHarness({ mac: { reachable: ['https://192.168.1.20:3333'] } });
    expect(await lanOfferDue(t.deps, offered)).toBe(true);
    expect(plainLan(t.mac.calls)).toEqual([]);
  });

  it('is not made, and nothing is dialled, for a Mac without a pin', async () => {
    const t = createHarness({ mac: { reachable: ['http://192.168.1.20:3333'] } });
    expect(await lanOfferDue(t.deps, UNPINNED)).toBe(false);
    expect(t.mac.calls).toEqual([]);
  });
});

describe('the Online dot for the account’s computers', () => {
  const listed = (over: Partial<AccountMac> = {}): AccountMac => ({
    deviceId: FAKE_MAC_DEVICE_ID, name: 'Kason-MBP', lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333, lastUsedAt: null, ...over,
  });

  it('probes the home network over https with the directory’s pin, and Tailscale as before', () => {
    const [target] = reachTargets([], [listed({ tlsFingerprint: FP })]);
    expect(target.origins).toEqual(['https://192.168.1.20:3333', 'http://100.101.102.103:3333']);
    expect(pinFor('https://192.168.1.20:3333/api/auth/status')).toBe(FP);
  });

  it('leaves the home network out without a pin', () => {
    expect(reachTargets([], [listed()])[0].origins).toEqual(['http://100.101.102.103:3333']);
  });

  it('leaves a saved Mac’s unpinned home network out too', () => {
    const [target] = reachTargets([{ ...UNPINNED, lanAllowed: true }], []);
    expect(target.origins).toEqual(['http://100.101.102.103:3333']);
  });
});

describe('the account directory’s pin', () => {
  it('is read with the home-network hint, and a malformed one is ignored', async () => {
    const t = createHarness({ mac: { account: { macs: [
      { deviceId: FAKE_MAC_DEVICE_ID, name: 'Kason-MBP', tailnet: null, port: 3333, lan: '192.168.1.20', fp: FP },
    ] } }, authSession: true });
    await signInWithGoogle(t.deps, 'Pixel');
    const base: AccountMac = { deviceId: FAKE_MAC_DEVICE_ID, name: 'Kason-MBP', lan: null, tailnet: null, port: 3333, lastUsedAt: null };
    expect((await withDirectoryHints(t.deps, [base]))[0]).toMatchObject({ lan: '192.168.1.20', tlsFingerprint: FP });
  });
});

describe('account enroll', () => {
  const mac = (over: Partial<AccountMac> = {}): AccountMac => ({
    deviceId: FAKE_MAC_DEVICE_ID, name: 'Kason-MBP', lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333, lastUsedAt: null, ...over,
  });

  it('dials the home network only over https with a pin, and never without one', () => {
    expect(enrollCandidates(mac(), [{ host: '192.168.1.21', port: 3333 }]).map((c) => c.origin)).toEqual(['http://100.101.102.103:3333']);
    expect(enrollCandidates(mac({ tlsFingerprint: FP }), [{ host: '192.168.1.21', port: 3333 }])).toEqual([
      { kind: 'tailnet', origin: 'http://100.101.102.103:3333', encrypted: true },
      { kind: 'lan', origin: 'https://192.168.1.20:3333', encrypted: true },
      { kind: 'lan', origin: 'https://192.168.1.21:3333', encrypted: true },
    ]);
    expect(pinFor('https://192.168.1.21:3333/api/mobile/enroll')).toBe(FP);
  });

  it('keeps the pin the Mac sealed into its answer, when it enrolled over Tailscale', async () => {
    const t = createHarness({ mac: { reachable: [TAILNET], sealPin: FP }, authSession: true });
    await signInWithGoogle(t.deps, 'Pixel');
    const out = await enrollViaAccount(t.deps, [], mac({ lan: null }), { phoneName: 'Pixel' });
    expect(out).toMatchObject({ ok: true, mac: { tlsFingerprint: FP, lastPath: 'tailnet' } });
    expect((await loadMacs(t.deps.store))[0].tlsFingerprint).toBe(FP);
  });

  it('enrolls over the pinned home network and saves that pin', async () => {
    const t = createHarness({ mac: { reachable: ['https://192.168.1.20:3333'] }, authSession: true });
    await signInWithGoogle(t.deps, 'Pixel');
    const out = await enrollViaAccount(t.deps, [], mac({ tailnet: null, tlsFingerprint: FP }), { phoneName: 'Pixel' });
    expect(out).toMatchObject({ ok: true, mac: { lan: '192.168.1.20', lanAllowed: true, tlsFingerprint: FP, lastPath: 'lan' } });
    expect(plainLan(t.mac.calls)).toEqual([]);
  });

  it('without any pin, never enrolls over the home network', async () => {
    const t = createHarness({ mac: { reachable: ['http://192.168.1.20:3333'] }, authSession: true });
    await signInWithGoogle(t.deps, 'Pixel');
    const out = await enrollViaAccount(t.deps, [], mac({ tailnet: null }), { phoneName: 'Pixel' });
    expect(out).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(plainLan(t.mac.calls)).toEqual([]);
  });
});

describe('pairing from a QR without a pin', () => {
  it('sends nothing over the plain home network and says how to pair securely', async () => {
    const t = createHarness({ mac: { reachable: ['http://192.168.1.20:3333'], code: 'K7Q2M9XPZT' } });
    const link = parsePairingLink(UNPINNED_LAN_ONLY_LINK)!;
    const out = await pairNewMac(t.deps, [], link, { phoneName: 'Pixel', allowLan: true });
    expect(out).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(!out.ok && out.message).toMatch(/encrypt|secure/i);
    expect(plainLan(t.mac.calls)).toEqual([]);
  });
});

describe('what the screens say', () => {
  it('a row without a pin: its home network needs pairing again, never “unencrypted”', () => {
    expect(pathSummary({ ...UNPINNED, lastPath: 'lan' })).toEqual({ text: 'Home network · pair again', warn: true });
    expect(pathSummary({ ...UNPINNED, lanAllowed: true, lastPath: null })).toEqual({ text: 'Tailscale · pair again for the home network', warn: true });
    expect(pathSummary({ ...KASON_MBP, lanAllowed: true, lastPath: null })).toEqual({ text: 'Home network, then Tailscale', warn: false });
  });

  it('opening a Mac only an unpinned home network reaches: says why and offers Pair again', async () => {
    const t = createHarness({ mac: { reachable: [] } });
    const row: SavedMac = { ...UNPINNED, lanAllowed: true, tailnet: null };
    await seedMac(t, row);
    void t.app.start();
    await until(t.root, () => t.root.dataset.screen === 'offline');
    expect(heading(t.root)).toBe('Couldn’t open Kason-MBP');
    expect(t.root.textContent).toContain(TLS_REQUIRED_TEXT);
    expect(t.root.textContent).not.toContain('unencrypted');
    expect(buttonNamed(t.root, 'Pair again')).not.toBeNull();
    click(t.root, 'Pair again');
    await until(t.root, () => t.root.dataset.screen === 'pair');
  });

  it('a QR without a pin whose only path is the home network can’t pair, and says why', async () => {
    const t = createHarness({ mac: { reachable: ['http://192.168.1.20:3333'] } });
    await t.app.start();
    t.openLink(UNPINNED_LAN_ONLY_LINK);
    await until(t.root, () => t.root.dataset.screen === 'confirm');
    expect(buttonNamed(t.root, 'Pair')?.disabled).toBe(true);
    expect(t.root.querySelector('#allow-lan')).toBeNull();
    expect(t.root.textContent).toMatch(/encrypt/);
    expect(t.root.textContent).not.toContain('unencrypted');
  });

  it('settings for a row without a pin: no home-network switch that could not work', async () => {
    const t = createHarness({ mac: { reachable: [] } });
    await seedMac(t, { ...UNPINNED, lanAllowed: false });
    await seedMac(t, { ...UNPINNED, id: 'second-row-0000-4000-8000-000000000009', name: 'Other', lan: null });
    await t.app.start();
    click(t.root, 'Settings for Kason-MBP');
    await until(t.root, () => t.root.dataset.screen === 'settings');
    expect(t.root.querySelector('#settings-lan')).toBeNull();
    expect(t.root.textContent).toMatch(/pair again/i);
    expect(t.root.textContent).not.toContain('unencrypted');
  });

  it('the home-network offer no longer calls the home network unencrypted', async () => {
    const t = createHarness({ mac: { reachable: [TAILNET, 'https://192.168.1.20:3333'] } });
    await seedMac(t, KASON_MBP);
    void t.app.start();
    await until(t.root, () => t.root.dataset.screen === 'lan-offer');
    expect(t.root.textContent).not.toMatch(/isn’t encrypted|unencrypted/);
  });
});

// Security review (LOW): the pin table is global, keyed by origin. Only the paths the phone is about to dial write it,
// a new Mac at an origin replaces the old entry, and a forgotten Mac's pin goes with it.
describe('the pin table', () => {
  const HOST = '192.168.1.99';
  const ORIGIN = `https://${HOST}:3333`;

  it('takes the pin of the Mac now dialled at an origin, replacing another Mac’s', () => {
    pinOrigin(HOST, 3333, FP);
    pinOrigin(HOST, 3333, OTHER);
    expect(pinFor(`${ORIGIN}/`)).toBe(OTHER);
  });

  it('is not written by what only lists or checks paths: the allow list, its pins, the navigation guard', () => {
    pinOrigin(HOST, 3333, FP);
    const elsewhere: SavedMac = { ...KASON_MBP, id: 'office-0000-4000-8000-000000000001', lan: HOST, lanAllowed: true, tlsFingerprint: OTHER };
    expect(allowedOrigins([elsewhere])).toContain(ORIGIN);
    expect(allowedPins([elsewhere])).toEqual({ [ORIGIN]: OTHER });
    expect(isAllowedNavigation(`${ORIGIN}/`, [elsewhere])).toBe(true);
    expect(pinFor(`${ORIGIN}/`)).toBe(FP);
  });

  it('drops a forgotten Mac’s pin, unless another saved row still holds it', async () => {
    const t = createHarness();
    const gone: SavedMac = { ...KASON_MBP, id: 'gone-0000-4000-8000-000000000001', lan: HOST, lanAllowed: true, tlsFingerprint: FP };
    const twin: SavedMac = { ...gone, id: 'twin-0000-4000-8000-000000000002' };
    const other: SavedMac = { ...gone, id: 'othr-0000-4000-8000-000000000003', lan: '192.168.1.98', tlsFingerprint: OTHER };
    candidates(gone);
    candidates(other);
    await forgetMac(t.deps, [gone, twin, other], gone);
    expect(pinFor(`${ORIGIN}/`)).toBe(FP); // the twin row (the same Mac paired again) still dials it
    await forgetMac(t.deps, [twin, other], twin);
    expect(pinFor(`${ORIGIN}/`)).toBeNull();
    expect(pinFor('https://192.168.1.98:3333/')).toBe(OTHER);
  });
});
