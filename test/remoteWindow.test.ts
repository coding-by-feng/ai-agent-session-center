import { describe, it, expect, vi } from 'vitest';

// Only the pure helpers are under test; Electron itself never loads.
vi.mock('electron', () => ({ BrowserWindow: class {}, session: {}, shell: {} }));

const {
  remoteWindowWebPreferences, remotePartition, classifyRemoteUrl, remotePermissionAllowed,
  mayOpenRemoteWindow, mayOpenExternal, remoteStartUrl, MAX_REMOTE_WINDOWS, EXTERNAL_OPEN_GAP_MS, isLocalAppSenderUrl, isPasteShortcut, attachPasteShortcut,
} = await import('../electron/remote/remoteWindow.js');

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
