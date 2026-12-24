import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Only the pure helpers are under test; Electron itself never loads.
vi.mock('electron', () => ({ BrowserWindow: class {}, session: {}, shell: {} }));

const {
  remoteWindowWebPreferences, remotePartition, classifyRemoteUrl, remotePermissionAllowed, remoteOriginsToTreatAsSecure, pairedSecureOriginsValue,
  pinnedCertVerdict, applyRemotePin, CERT_ACCEPT, CERT_REFUSE, CERT_CHROMIUM,
  mayOpenRemoteWindow, mayOpenExternal, remoteStartUrl, MAX_REMOTE_WINDOWS, EXTERNAL_OPEN_GAP_MS, isLocalAppSenderUrl, isPasteShortcut, attachPasteShortcut,
} = await import('../electron/remote/remoteWindow.js');
import type { RemoteTarget } from '../electron/remote/remoteClient.js';
import { createSelfSignedCertificate } from '../server/lanTlsCert.js';
import { fingerprintOf } from '../server/lanTls.js';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const ORIGIN = 'http://192.168.1.20:3333';

describe('remoteWindowWebPreferences', () => {
  it('never gives a remote page a preload or Node', () => {
    const prefs = remoteWindowWebPreferences(ID);
    expect(prefs).not.toHaveProperty('preload');
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.nodeIntegrationInSubFrames).toBe(false);
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.webviewTag).toBe(false);
    expect(prefs.webSecurity).toBe(true);
  });

  it('puts each remote in its own persistent partition', () => {
    const other = '9f1c2c7e-0000-4000-8000-000000000000';
    expect(remoteWindowWebPreferences(ID).partition).toBe(`persist:aasc-remote-${ID}`);
    expect(remoteWindowWebPreferences(ID).partition).toBe(remotePartition(ID));
    expect(remoteWindowWebPreferences(other).partition).not.toBe(remoteWindowWebPreferences(ID).partition);
    // Never the default session the local dashboard uses.
    expect(remoteWindowWebPreferences(ID).partition).toMatch(/^persist:aasc-remote-/);
  });
});

describe('classifyRemoteUrl', () => {
  it.each([
    [`${ORIGIN}/`],
    [`${ORIGIN}/history?x=1#frag`],
    [`${ORIGIN}/?popout=session&id=abc`],
  ])('keeps the remote’s own origin in the app: %s', (url) => {
    expect(classifyRemoteUrl(url, ORIGIN)).toBe('same-origin');
  });

  it.each([
    ['http://192.168.1.20:3000/', 'same host, other port'],
    ['https://192.168.1.20:3333/', 'same host and port, https'],
    ['http://192.168.1.21:3333/', 'other LAN host'],
    ['https://github.com/anthropics', 'a website'],
    ['http://192.168.1.20.evil.example:3333/', 'host merely starting with the remote’s'],
    ['http://localhost.evil.example/', 'host merely starting with localhost'],
    ['http://notlocalhost/', 'host merely ending in localhost'],
    ['http://127.0.0.1.evil.example/', 'host merely starting with a loopback address'],
    ['http://128.0.0.1/', 'the address after the loopback block'],
    ['http://[::ffff:8.8.8.8]/', 'a mapped address that isn’t loopback'],
  ])('sends %s to the system browser (%s)', (url) => {
    expect(classifyRemoteUrl(url, ORIGIN)).toBe('external');
  });

  it.each([
    ['javascript:alert(1)'],
    ['file:///etc/passwd'],
    ['data:text/html,<script>1</script>'],
    [`blob:${ORIGIN}/0b7c`],
    ['ms-msdt:/id PCWDiagnostic'],
    ['vscode://file/etc/passwd'],
    ['about:blank'],
    ['not a url'],
    [''],
  ])('drops %s', (url) => {
    expect(classifyRemoteUrl(url, ORIGIN)).toBe('drop');
  });

  // A browser navigation to this computer counts as local on its own AASC (namesThisMachine), so a remote page must
  // not get a route into it. The spellings are what `new URL` leaves of them: 127.1 and 2130706433 reach it as 127.0.0.1.
  it.each([
    ['http://localhost:3333/', 'this computer’s own dashboard'],
    ['https://localhost/', 'https'],
    ['http://LOCALHOST:3333/', 'upper case'],
    ['http://user:pw@localhost:3333/', 'with a user name'],
    ['http://localhost.:3333/', 'a trailing dot'],
    ['http://app.localhost:3333/', 'a subdomain'],
    ['http://app.localhost.:3333/', 'a subdomain and a trailing dot'],
    ['http://127.0.0.1:3333/', 'IPv4'],
    ['http://127.0.0.1.:3333/', 'IPv4 and a trailing dot'],
    ['http://127.8.9.10/', 'anywhere in the loopback block'],
    ['http://127.1:3333/', 'short form'],
    ['http://2130706433:3333/', 'decimal'],
    ['http://0x7f.0.0.1:3333/', 'hex'],
    ['http://0.0.0.0:3333/', 'the any address'],
    ['http://0:3333/', 'the any address, short form'],
    ['http://[::1]:3333/', 'IPv6'],
    ['http://[0:0:0:0:0:0:0:1]:3333/', 'IPv6, long form'],
    ['http://[::]:3333/', 'the IPv6 any address'],
    ['http://[::ffff:127.0.0.1]:3333/', 'IPv4 mapped into IPv6'],
    ['http://[::ffff:0.0.0.0]:3333/', 'the any address mapped into IPv6'],
  ])('drops a link to this computer: %s (%s)', (url) => {
    expect(classifyRemoteUrl(url, ORIGIN)).toBe('drop');
  });

  it('keeps a remote that really is on this computer in the app', () => {
    expect(classifyRemoteUrl('http://127.0.0.1:3333/history', 'http://127.0.0.1:3333')).toBe('same-origin');
  });

  it('drops everything when the origin itself is malformed', () => {
    expect(classifyRemoteUrl(`${ORIGIN}/`, 'nope')).toBe('drop');
  });
});

describe('remotePermissionAllowed', () => {
  it('allows only a sanitized clipboard write', () => {
    expect(remotePermissionAllowed('clipboard-sanitized-write')).toBe(true);
    for (const p of ['clipboard-read', 'media', 'notifications', 'geolocation', 'openExternal', 'fullscreen', 'midi']) {
      expect(remotePermissionAllowed(p)).toBe(false);
    }
  });

  // A session call from a remote's window (Dec 2 2026): the microphone, never the camera.
  it('allows the microphone alone for a call', () => {
    expect(remotePermissionAllowed('media', { mediaTypes: ['audio'] })).toBe(true);
    expect(remotePermissionAllowed('media', { mediaType: 'audio' })).toBe(true);
    expect(remotePermissionAllowed('media', { mediaTypes: ['video'] })).toBe(false);
    expect(remotePermissionAllowed('media', { mediaTypes: ['audio', 'video'] })).toBe(false);
    expect(remotePermissionAllowed('media', { mediaTypes: [] })).toBe(false);
    expect(remotePermissionAllowed('media', { mediaType: 'video' })).toBe(false);
    expect(remotePermissionAllowed('media', { mediaType: 'unknown' })).toBe(false);
    expect(remotePermissionAllowed('media', {})).toBe(false);
    expect(remotePermissionAllowed('notifications', { mediaTypes: ['audio'] })).toBe(false);
  });
});

describe('remoteOriginsToTreatAsSecure', () => {
  const remote = (over: Partial<RemoteTarget>): RemoteTarget => ({ lan: null, tailnet: null, publicAddress: null, port: 3333, ...over });

  // Since Dec 24 2026 a home-network address is reached only over HTTPS by its pin (secure already), never plain HTTP.
  it('names the Tailscale addresses of each paired computer, and never a home-network one', () => {
    expect(remoteOriginsToTreatAsSecure([
      remote({ lan: '192.168.4.20', tailnet: '100.64.1.2' }),
      remote({ tailnet: '100.100.7.9', port: 4444 }),
      remote({ lan: '192.168.4.21', tlsFingerprint: 'ab'.repeat(32) }),
    ])).toEqual(['http://100.64.1.2:3333', 'http://100.100.7.9:4444']);
  });

  it('never a public address, an https one (already secure) or a bad one', () => {
    expect(remoteOriginsToTreatAsSecure([
      remote({ publicAddress: '203.0.113.5' }),
      remote({ httpsOrigin: 'https://x.aasc.work', port: 443 }),
      remote({ lan: '8.8.8.8', tailnet: '10.0.0.1' }),
      remote({ lan: '192.168.4.20', port: 0 }),
    ])).toEqual([]);
  });

  it('reads the addresses from the store file at launch, with no keychain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aasc-secure-'));
    try {
      const file = join(dir, 'remote-computers.json');
      expect(pairedSecureOriginsValue(file)).toBeNull();
      const rec = { id: ID, name: 'Studio', deviceId: 'd', token: 'enc', lan: '192.168.4.20', tailnet: '100.64.1.2', port: 3333,
        status: 'active', confirmCode: null, addedAt: 1, lastSeenAt: null };
      writeFileSync(file, JSON.stringify({ version: 1, computers: [rec, { ...rec, id: 'bad' }] }));
      expect(pairedSecureOriginsValue(file)).toBe('http://100.64.1.2:3333');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists each origin once', () => {
    expect(remoteOriginsToTreatAsSecure([remote({ tailnet: '100.64.1.2' }), remote({ tailnet: '100.64.1.2' })]))
      .toEqual(['http://100.64.1.2:3333']);
  });
});

// The window partition's certificate check (Dec 24 2026): setCertificateVerifyProc calls this on every handshake.
describe('pinnedCertVerdict', () => {
  const paired = createSelfSignedCertificate({ commonName: 'AASC paired', ipAddresses: ['192.168.4.20'] });
  const other = createSelfSignedCertificate({ commonName: 'AASC other', ipAddresses: ['192.168.4.20'] });
  const PIN = fingerprintOf(paired.certPem);
  const pinned = { pin: PIN, hosts: ['192.168.4.20'] };
  const ask = (hostname: string, certPem: string) => ({ hostname, certificate: { data: certPem } });

  it('accepts the pinned certificate at the paired host, whatever CA signed it', () => {
    expect(pinnedCertVerdict(ask('192.168.4.20', paired.certPem), pinned)).toBe(CERT_ACCEPT);
  });

  it('refuses any other certificate at the paired host, so the cookie never goes to it', () => {
    expect(pinnedCertVerdict(ask('192.168.4.20', other.certPem), pinned)).toBe(CERT_REFUSE);
    expect(pinnedCertVerdict(ask('192.168.4.20', 'not a certificate'), pinned)).toBe(CERT_REFUSE);
  });

  it('leaves every other host to Chromium’s own CA check: never a blanket accept', () => {
    expect(pinnedCertVerdict(ask('cdn.jsdelivr.net', paired.certPem), pinned)).toBe(CERT_CHROMIUM);
    expect(pinnedCertVerdict(ask('192.168.4.21', paired.certPem), pinned)).toBe(CERT_CHROMIUM);
    expect(pinnedCertVerdict(ask('192.168.4.20', paired.certPem), null)).toBe(CERT_CHROMIUM);
    expect(pinnedCertVerdict(ask('192.168.4.20', paired.certPem), { pin: 'nope', hosts: ['192.168.4.20'] })).toBe(CERT_CHROMIUM);
  });

  it('matches an IPv6 host with or without brackets, and a name in any case', () => {
    expect(pinnedCertVerdict(ask('fe80::1', paired.certPem), { pin: PIN, hosts: ['[fe80::1]'] })).toBe(CERT_ACCEPT);
    expect(pinnedCertVerdict(ask('Mac-Mini.local', paired.certPem), { pin: PIN, hosts: ['mac-mini.local'] })).toBe(CERT_ACCEPT);
  });
});

describe('flood limits', () => {
  it('caps the windows one remote may hold open', () => {
    expect(mayOpenRemoteWindow(0)).toBe(true);
    expect(mayOpenRemoteWindow(MAX_REMOTE_WINDOWS - 1)).toBe(true);
    expect(mayOpenRemoteWindow(MAX_REMOTE_WINDOWS)).toBe(false);
  });

  it('lets a remote page reach the system browser at most once per gap', () => {
    expect(mayOpenExternal(undefined, 1_000)).toBe(true);
    expect(mayOpenExternal(1_000, 1_000 + EXTERNAL_OPEN_GAP_MS - 1)).toBe(false);
    expect(mayOpenExternal(1_000, 1_000 + EXTERNAL_OPEN_GAP_MS)).toBe(true);
  });
});

describe('isLocalAppSenderUrl', () => {
  it('accepts only the dashboard on this machine', () => {
    for (const u of ['http://localhost:3333/', 'http://localhost:3332/?popout=queue', 'http://127.0.0.1:3333/']) {
      expect(isLocalAppSenderUrl(u)).toBe(true);
    }
    for (const u of [`${ORIGIN}/`, 'https://localhost:3333/', 'http://localhost.evil.example/', 'file:///tmp/x.html', '', 'nope']) {
      expect(isLocalAppSenderUrl(u)).toBe(false);
    }
  });
});

describe('isPasteShortcut (a remote window turns ⌘V into a native paste)', () => {
  const key = (over: Partial<{ type: string; key: string; meta: boolean; control: boolean; shift: boolean; alt: boolean }>) =>
    ({ type: 'keyDown', key: 'v', meta: false, control: false, shift: false, alt: false, ...over });

  it('is ⌘V on macOS and Ctrl+V elsewhere, either case of V', () => {
    expect(isPasteShortcut(key({ meta: true }), 'darwin')).toBe(true);
    expect(isPasteShortcut(key({ meta: true, key: 'V' }), 'darwin')).toBe(true);
    expect(isPasteShortcut(key({ control: true }), 'linux')).toBe(true);
    expect(isPasteShortcut(key({ control: true }), 'win32')).toBe(true);
  });

  it('is nothing else: the other platform\'s modifier, Shift/Alt chords, key-up, other keys', () => {
    expect(isPasteShortcut(key({ control: true }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({ meta: true }), 'linux')).toBe(false);
    expect(isPasteShortcut(key({ meta: true, shift: true }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({ meta: true, alt: true }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({ meta: true, control: true }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({ meta: true, type: 'keyUp' }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({ meta: true, key: 'c' }), 'darwin')).toBe(false);
    expect(isPasteShortcut(key({}), 'darwin')).toBe(false);
  });

  it('the window turns the key into one native paste and keeps it from the page; nothing else', () => {
    let listener: ((event: { preventDefault(): void }, input: Parameters<typeof isPasteShortcut>[0]) => void) | null = null;
    const wc = { on: vi.fn((_name: string, l: typeof listener) => { listener = l; }), paste: vi.fn() };
    attachPasteShortcut(wc);
    expect(wc.on).toHaveBeenCalledWith('before-input-event', expect.any(Function));
    const fire = (input: ReturnType<typeof key>) => {
      const event = { preventDefault: vi.fn() };
      listener!(event, input);
      return event.preventDefault;
    };
    const paste = process.platform === 'darwin' ? { meta: true } : { control: true };
    expect(fire(key(paste))).toHaveBeenCalled();
    expect(wc.paste).toHaveBeenCalledTimes(1);
    expect(fire(key({ ...paste, type: 'keyUp' }))).not.toHaveBeenCalled();
    expect(fire(key({ ...paste, key: 'c' }))).not.toHaveBeenCalled();
    expect(wc.paste).toHaveBeenCalledTimes(1);
  });
});

describe('remoteStartUrl', () => {
  it('opens the dashboard, or the dashboard at one session (its deep link, src/lib/deepLink.ts)', () => {
    expect(remoteStartUrl(ORIGIN)).toBe(`${ORIGIN}/`);
    expect(remoteStartUrl(ORIGIN, 'sess_1-a')).toBe(`${ORIGIN}/?session=sess_1-a`);
  });

  it.each(['../x', 's?x=1', 's#x', '', 'x'.repeat(65)])('never puts %j in the address', (id) => {
    expect(remoteStartUrl(ORIGIN, id)).toBe(`${ORIGIN}/`);
  });
});

// Security review (Dec 24 2026): Chromium keeps connections (and their verdicts) per partition, so a changed pin or
// pinned host must not ride on a connection that was checked against the old one.
describe('applyRemotePin', () => {
  const PIN_A = 'aa'.repeat(32);
  const PIN_B = 'bb'.repeat(32);
  type Proc = (req: { hostname: string; certificate: { data: string } }, cb: (verdict: number) => void) => void;
  function fakeSession() {
    let proc: Proc | null = null;
    return {
      setCertificateVerifyProc: vi.fn((p: Proc) => { proc = p; }),
      closeAllConnections: vi.fn(async () => undefined),
      verdict: (hostname: string, certPem: string) => {
        let out = NaN;
        proc?.({ hostname, certificate: { data: certPem } }, (v) => { out = v; });
        return out;
      },
    };
  }
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

  it('closes the partition’s connections when the pin or the pinned host changes, and only then', async () => {
    const ses = fakeSession();
    await applyRemotePin(ses, id(1), 'https://192.168.4.20:3333', PIN_A);
    expect(ses.closeAllConnections).toHaveBeenCalledTimes(1);
    await applyRemotePin(ses, id(1), 'https://192.168.4.20:3333', PIN_A);
    expect(ses.closeAllConnections).toHaveBeenCalledTimes(1);
    await applyRemotePin(ses, id(1), 'https://192.168.4.20:3333', PIN_B);
    expect(ses.closeAllConnections).toHaveBeenCalledTimes(2);
    await applyRemotePin(ses, id(1), 'https://203.0.113.7:3333', PIN_B);
    expect(ses.closeAllConnections).toHaveBeenCalledTimes(3);
    await applyRemotePin(ses, id(1), 'http://100.64.1.2:3333', null);
    expect(ses.closeAllConnections).toHaveBeenCalledTimes(4);
  });

  it('checks every handshake against the pin as it is now', async () => {
    const paired = createSelfSignedCertificate({ commonName: 'AASC a', ipAddresses: ['192.168.4.20'] });
    const ses = fakeSession();
    await applyRemotePin(ses, id(2), 'https://192.168.4.20:3333', fingerprintOf(paired.certPem));
    expect(ses.verdict('192.168.4.20', paired.certPem)).toBe(CERT_ACCEPT);
    await applyRemotePin(ses, id(2), 'https://192.168.4.20:3333', PIN_B);
    expect(ses.verdict('192.168.4.20', paired.certPem)).toBe(CERT_REFUSE);
  });
});

