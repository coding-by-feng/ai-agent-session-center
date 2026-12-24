// dev.ts — the shell in a desktop browser, development builds only (AASC-17).
//
// main.ts loads this only when the build mode is "development"; a release build
// drops it. Everything is in memory (a reload forgets every pairing), the Mac is
// a fake (dev/fakeMac.ts), and leaving for a Mac's page does nothing.
//
// Query switches for trying screens by hand or from a render check:
//   ?scenario=offline   no path answers
//   ?scenario=lan       only the home network answers
//   ?scenario=wait      the Mac never answers the approval
//   ?scenario=deny      the Mac denies this phone at the first check
//   ?seed=1             start with two paired Macs (Studio and Kason-MBP)
//   ?share=text|image   an item waiting in the share inbox (AASC-21)
//   ?lock=1             the biometric lock on; the pretend prompt always passes (AASC-21)
//   ?google=cancel      Sign in with Google comes back cancelled (plan 17); otherwise it signs in to the
//                       fake account, whose Mac (Kason-MBP) enrolls over its Tailscale address
//   ?delete=other       Delete AASC Cloud account… ends with another Google account deleted (this one stays);
//                       otherwise the fake account itself is deleted and the phone signs out
//   ?directory=forbidden|absent   the account's directory (GET /v1/machines, plan 18) answers 403 (a phone that
//                       signed in before the backend listed computers) or 404 (a backend without it), so no Mac
//                       gets a home-network hint. Otherwise the directory answers, and with ?scenario=lan it
//                       hints at Kason-MBP's home-network address: its Tailscale address does not answer there,
//                       so Connect enrolls over the home network
import type { FakeAccountOptions } from '../dev/fakeAccount.js';
import { createFakeMac, FAKE_MAC_DEVICE_ID } from '../dev/fakeMac.js';
import type { DeviceVault, RawShare, ShellDeps } from '../native.js';
import type { KeyValueStore } from '../pushRegistration.js';
import { LAST_MAC_KEY, saveMacs, writeMacCredentials, type SavedMac } from '../savedMacs.js';

const TAILNET = 'http://100.101.102.103:3333';
/** The fake Mac's home network: https, checked against its pin (Dec 24 2026, encrypted-only). */
const LAN = 'https://192.168.1.20:3333';
const DEV_PIN = 'e5'.repeat(32);
/** A 1×1 PNG. */
const DOT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const STUDIO_TAILNET = 'http://100.88.1.7:3333';

function memoryMap(): { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; delete(k: string): Promise<void> } {
  const values = new Map<string, string>();
  return {
    get: async (k) => values.get(k) ?? null,
    set: async (k, v) => {
      values.set(k, v);
    },
    delete: async (k) => {
      values.delete(k);
    },
  };
}

export async function devDeps(search: string): Promise<ShellDeps> {
  const q = new URLSearchParams(search);
  const scenario = q.get('scenario');
  const reachable = scenario === 'offline' ? [] : scenario === 'lan' ? [LAN] : [TAILNET, LAN, STUDIO_TAILNET];
  const directory = q.get('directory');
  const account: FakeAccountOptions = {
    ...(q.get('delete') === 'other' ? { deletes: 'another' as const } : {}),
    ...(directory === 'forbidden' || directory === 'absent' ? { directory } : {}),
    // At home (?scenario=lan) the directory also has the Mac's home-network address, the only one that answers.
    ...(scenario === 'lan'
      ? { macs: [{ deviceId: FAKE_MAC_DEVICE_ID, name: 'Kason-MBP', lan: new URL(LAN).hostname, tailnet: new URL(TAILNET).hostname, port: 3333, fp: DEV_PIN }] }
      : {}),
  };
  const mac = createFakeMac({
    reachable,
    approveAfter: scenario === 'wait' || scenario === 'deny' ? null : 2,
    denyAfter: scenario === 'deny' ? 0 : null,
    confirmCode: '482913',
    account,
    sessions: [
      { sessionId: 'dev-a', status: 'approval', title: 'Fix the failing build', lastActivityAt: Date.now() - 60_000 },
      { sessionId: 'dev-b', status: 'working', title: 'Write the release notes', lastActivityAt: Date.now() },
      { sessionId: 'dev-c', status: 'idle', title: 'Refactor the queue', lastActivityAt: Date.now() - 3_600_000 },
    ],
  });
  const vault: DeviceVault = memoryMap();
  const store: KeyValueStore = memoryMap();

  if (q.get('seed') === '1') {
    const seeded: SavedMac[] = [
      { id: 'dev-studio-0001', name: 'Studio', port: 3333, lan: null, tailnet: '100.88.1.7', lanAllowed: false, backendDeviceId: null, status: 'active', confirmCode: null, phoneName: 'Android phone', lastPath: 'tailnet' },
      { id: 'dev-kason-mbp-01', name: 'Kason-MBP', port: 3333, lan: '192.168.1.20', tailnet: '100.101.102.103', lanAllowed: true, backendDeviceId: null, status: 'active', confirmCode: null, phoneName: 'Android phone', lastPath: 'lan', tlsFingerprint: DEV_PIN },
    ];
    for (const m of seeded) await writeMacCredentials(vault, m.id, mac.seedDevice('active'));
    await saveMacs(store, seeded);
    await store.set(LAST_MAC_KEY, 'dev-kason-mbp-01');
  }

  if (q.get('lock') === '1') await store.set('aasc.lock.settings', JSON.stringify({ enabled: true, relockAfterMinutes: 5 }));
  const shareKind = q.get('share');
  let pendingShare: RawShare | null = shareKind === 'image'
    ? { images: [{ name: 'screenshot.png', mimeType: 'image/png', base64: DOT_PNG }], text: 'What is wrong here?' }
    : shareKind ? { text: 'TypeError: Cannot read properties of undefined (reading \'map\')\n    at QueueTab (QueueTab.tsx:212:18)' } : null;

  return {
    os: 'web',
    vault,
    store,
    http: mac.http,
    requester: mac.requester,
    cookies: { set: async () => undefined, clear: async () => undefined },
    scanner: { available: false, scan: async () => null },
    navigator: {
      allowOrigins: async () => undefined,
      go: () => undefined,
      search: () => search,
      launchUrl: async () => q.get('link'),
      onLinkOpened: () => () => undefined,
    },
    newId: () => crypto.randomUUID(),
    share: {
      take: async () => {
        const taken = pendingShare;
        pendingShare = null;
        return taken;
      },
    },
    // Plan 17: the sign-in sheet, through the fake backend's Google redirect.
    authSession: {
      start: async (url) => {
        const back = q.get('google') === 'cancel' ? null : mac.googleRedirect(url);
        return back ? { url: back } : { cancelled: true };
      },
    },
    biometric: q.get('lock') === '1'
      ? { available: async () => true, authenticate: async () => true, bootId: async () => 'dev-boot' }
      : undefined,
  };
}
