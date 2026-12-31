// remoteHandlersOpenWindow.test.ts — what the remote:* handlers do once a computer's window is open. Every sign-in
// mints a session and the server keeps only the newest four per computer, so a list checking on an open dashboard used
// to sign that dashboard out within two minutes, in every edition.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

// These run as on a computer with Tailscale on, whatever this machine's own state is (localTailnet.ts, Dec 24 2026).
vi.mock('../electron/remote/localTailnet.js', () => ({ hasLocalTailnet: () => true }));

const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent-test-path', isPackaged: false, on: vi.fn() },
  dialog: {},
  crashReporter: {},
  ipcMain: { handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  safeStorage: { isEncryptionAvailable: () => true },
  BrowserWindow: { getAllWindows: () => [] },
  session: {},
  shell: {},
}));

/** Paired with its TLS pin (Dec 24 2026): its home-network address is https. */
const PIN = 'ab'.repeat(32);
const COMPUTER = { id: 'abc', name: 'Studio', lan: '192.168.1.20', tailnet: null, port: 3334, status: 'active', tlsFingerprint: PIN };
const ORIGIN = 'https://192.168.1.20:3334';
const TAILNET_IP = '100.64.0.20';
const TAILNET_ORIGIN = `http://${TAILNET_IP}:3334`;
const store = {
  get: vi.fn(() => COMPUTER),
  list: vi.fn(() => [COMPUTER]),
  credentials: vi.fn(() => ({ deviceId: 'd', deviceToken: 't' })),
  update: vi.fn(),
  remove: vi.fn(),
  canStore: () => true,
  add: vi.fn(),
};

vi.mock('../electron/remote/remoteStore.js', () => ({ createRemoteStore: () => store, REMOTE_ID: /^[a-z0-9-]+$/ }));

const SUMMARY = vi.hoisted(() => ({ id: 's1', title: 'api', status: 'working', agent: 'claude', lastActivityAt: 1 }));
const client = vi.hoisted(() => ({
  signIn: vi.fn(),
  remoteSessionState: vi.fn(),
  fetchPaths: vi.fn(async () => null),
  sharedSnapshot: vi.fn(async () => ({ sharedSessions: 3, needsYou: 1, sessions: [SUMMARY] })),
}));
vi.mock('../electron/remote/remoteClient.js', async (actual) => ({ ...await actual<object>(), ...client }));

const windows = vi.hoisted(() => ({
  focusRemoteWindow: vi.fn(() => false),
  openRemoteWindow: vi.fn(async () => undefined),
  forgetRemoteWindow: vi.fn(async () => undefined),
  openRemoteOrigin: vi.fn((): string | null => null),
  remoteSessionToken: vi.fn(async (): Promise<string | null> => 'cookie-token'),
  signBackIn: vi.fn(async () => undefined),
  closeRemoteWindows: vi.fn(),
  isLocalAppSenderUrl: () => true,
}));
vi.mock('../electron/remote/remoteWindow.js', () => windows);

const SIGNED_IN = { state: 'ok', token: 'fresh-token', expiresIn: 3600, origin: ORIGIN, via: 'lan' };
const fromApp = { senderFrame: { url: 'aasc-client://home/' } } as unknown as IpcMainInvokeEvent;

async function setUp(options: Record<string, unknown> = {}) {
  handlers.clear();
  vi.resetModules();
  const { registerRemoteHandlers, keepOpenWindowsSignedIn } = await import('../electron/ipc/remoteHandlers.js');
  registerRemoteHandlers({ isAppSender: () => true, ...options });
  return {
    check: () => handlers.get('remote:check')!(fromApp, 'abc') as Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>,
    open: () => handlers.get('remote:open')!(fromApp, 'abc') as Promise<{ ok: boolean; error?: string }>,
    openAt: (sessionId: unknown) => handlers.get('remote:open')!(fromApp, 'abc', sessionId) as Promise<{ ok: boolean; error?: string }>,
    keepOpenWindowsSignedIn,
  };
}

// No handler here may reach the network: every call to another computer goes through the client above. The machine's
// proof (plan 18) is not mocked: these computers were paired by link, and for those it asks nothing.
const realFetch = vi.fn(async () => { throw new Error('a test reached the network'); });
vi.stubGlobal('fetch', realFetch);
afterEach(() => expect(realFetch).not.toHaveBeenCalled());

beforeEach(() => {
  vi.clearAllMocks();
  client.signIn.mockResolvedValue(SIGNED_IN);
  client.remoteSessionState.mockResolvedValue('signed-in');
  store.get.mockReturnValue(COMPUTER);
  windows.focusRemoteWindow.mockReturnValue(false);
  windows.openRemoteOrigin.mockReturnValue(null);
});

// Full and Lite pass nothing; a Client passes keepSignedIn.
describe.each([
  ['Full and Lite', {}],
  ['a Client', { keepSignedIn: true }],
])('checking on a computer in %s', (_edition, options) => {
  it('signs in when no window is open, as ever', async () => {
    const { check } = await setUp(options);
    const res = await check();
    expect(client.signIn).toHaveBeenCalledOnce();
    expect(res.data).toMatchObject({ state: 'online', via: 'lan', sharedSessions: 3, needsYou: 1 });
  });

  it('moves "last seen" while its window is open, at most once a minute, and not when nothing answers', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { check } = await setUp(options);
    store.get.mockReturnValue({ ...COMPUTER, lastSeenAt: Date.now() - 61_000 } as never);
    await check();
    expect(store.update).toHaveBeenCalledExactlyOnceWith('abc', { lastSeenAt: expect.closeTo(Date.now(), -4) });
    store.get.mockReturnValue({ ...COMPUTER, lastSeenAt: Date.now() - 5_000 } as never);
    await check();
    store.get.mockReturnValue({ ...COMPUTER, lastSeenAt: 1 } as never);
    client.remoteSessionState.mockResolvedValue('no-answer');
    await check();
    expect(store.update).toHaveBeenCalledOnce();
  });

  it('still says online when "last seen" can\'t be saved', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    store.update.mockImplementationOnce(() => { throw new Error('ENOSPC'); });
    const { check } = await setUp(options);
    expect(await check()).toMatchObject({ ok: true, data: { state: 'online' } });
    expect(store.update).toHaveBeenCalledOnce();
  });

  it('spends no session while its window is open and signed in', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { check } = await setUp(options);
    for (let i = 0; i < 6; i++) await check();
    expect(client.signIn).not.toHaveBeenCalled();
    expect(client.fetchPaths).not.toHaveBeenCalled();
  });

  it('asks with the window\'s own cookie', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { check } = await setUp(options);
    await check();
    expect(windows.remoteSessionToken).toHaveBeenCalledWith('abc', ORIGIN);
    expect(client.remoteSessionState).toHaveBeenCalledWith(expect.anything(), ORIGIN, 'cookie-token');
  });

  it('still tells the truth about it: online, over which address, and how many it shares', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { check } = await setUp(options);
    expect((await check()).data).toEqual({ state: 'online', via: 'lan', sharedSessions: 3, needsYou: 1, sessions: [SUMMARY], message: null });
    expect(client.sharedSnapshot).toHaveBeenCalledWith(expect.anything(), ORIGIN, 'cookie-token', { teamMember: false });
  });

  it('says offline, with the reason, and spends no session when no address answers', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    store.get.mockReturnValue({ ...COMPUTER, tailnet: TAILNET_IP });
    client.remoteSessionState.mockResolvedValue('no-answer');
    const { check } = await setUp(options);
    const { data } = await check();
    expect(data).toMatchObject({ state: 'offline', sharedSessions: null, needsYou: null, sessions: null });
    expect(String(data?.message)).toMatch(/No answer from/);
    expect(client.remoteSessionState.mock.calls.map(([, origin]) => origin)).toEqual([ORIGIN, TAILNET_ORIGIN]);
    expect(client.signIn).not.toHaveBeenCalled();
  });

  // Left home with Tailscale up: the row must not call the computer offline because the window's address went quiet.
  it('finds the computer on another address, still with the window\'s session and no sign-in', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    store.get.mockReturnValue({ ...COMPUTER, tailnet: TAILNET_IP });
    client.remoteSessionState.mockImplementation(async (_deps: unknown, origin: string) => (origin === ORIGIN ? 'no-answer' : 'signed-in'));
    const { check } = await setUp(options);
    expect((await check()).data).toEqual({ state: 'online', via: 'tailnet', sharedSessions: 3, needsYou: 1, sessions: [SUMMARY], message: null });
    expect(client.remoteSessionState).toHaveBeenLastCalledWith(expect.anything(), TAILNET_ORIGIN, 'cookie-token');
    expect(client.sharedSnapshot).toHaveBeenCalledWith(expect.anything(), TAILNET_ORIGIN, 'cookie-token', { teamMember: false });
    expect(client.signIn).not.toHaveBeenCalled();
  });

  // new URL drops :443, so the window's origin isn't spelled the way the address plan spells it.
  it('still names the address on port 443, or a public address would lose its "unencrypted" warning', async () => {
    windows.openRemoteOrigin.mockReturnValue('https://192.168.1.20');
    store.get.mockReturnValue({ ...COMPUTER, port: 443 });
    const { check } = await setUp(options);
    expect((await check()).data).toMatchObject({ state: 'online', via: 'lan' });
  });

  // The remote answers authenticated: true, then refuses every remote request: only a sign-in hears why.
  it('hears the refusal when the remote has dropped its password', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('no-password');
    client.signIn.mockResolvedValue({ state: 'error', message: 'That computer has no password.' });
    const { check } = await setUp(options);
    expect(await check()).toEqual({ ok: false, error: 'That computer has no password.' });
    expect(client.signIn).toHaveBeenCalledOnce();
  });
});

describe('a dead session behind an open window', () => {
  it('a Client reports it as online: it answered, and keeping it signed in is another job', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { check } = await setUp({ keepSignedIn: true });
    expect((await check()).data).toMatchObject({ state: 'online', sharedSessions: null, needsYou: null });
    expect(client.signIn).not.toHaveBeenCalled();
    expect(client.sharedSnapshot).not.toHaveBeenCalled();
  });

  it('Full and Lite sign in as ever: there is nothing left to evict', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { check } = await setUp();
    expect((await check()).data).toMatchObject({ state: 'online', via: 'lan', sharedSessions: 3, needsYou: 1 });
    expect(client.signIn).toHaveBeenCalledOnce();
  });

  it('Full and Lite leave the window on its login form: it may be a log-out the person chose', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { check } = await setUp();
    await check();
    expect(windows.signBackIn).not.toHaveBeenCalled();
    expect(windows.closeRemoteWindows).not.toHaveBeenCalled();
  });

  it('is how Full and Lite still learn the remote removed this computer', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    client.signIn.mockResolvedValue({ state: 'revoked', verified: true, origin: ORIGIN, via: 'lan' });
    const { check } = await setUp();
    expect((await check()).data).toMatchObject({ state: 'revoked' });
    expect(store.update).toHaveBeenCalledWith('abc', expect.objectContaining({ status: 'revoked' }));
  });
});

describe('opening a computer', () => {
  it('hands a Client\'s UI to the new window, then says it opened', async () => {
    const beforeLoad = vi.fn();
    const onOpened = vi.fn();
    const { open } = await setUp({ beforeLoad, onOpened });
    expect((await open()).ok).toBe(true);
    expect(windows.openRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({ id: 'abc', origin: ORIGIN, token: 'fresh-token', beforeLoad }));
    expect(onOpened).toHaveBeenCalledWith('abc');
  });

  it('says it opened when it only focused an open window, so the list still gets out of the way', async () => {
    windows.focusRemoteWindow.mockReturnValue(true);
    const onOpened = vi.fn();
    const { open } = await setUp({ onOpened });
    expect((await open()).ok).toBe(true);
    expect(onOpened).toHaveBeenCalledWith('abc');
    expect(windows.openRemoteWindow).not.toHaveBeenCalled();
  });

  // Nov 29 2026: a remote session's card in the session strip opens its computer at that session.
  it('opens a new window at the session a strip card names', async () => {
    const { openAt } = await setUp();
    expect((await openAt('sess_1-a')).ok).toBe(true);
    expect(windows.openRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({ id: 'abc', sessionId: 'sess_1-a' }));
  });

  it('only brings an open window forward: it never reloads a dashboard someone is working in', async () => {
    windows.focusRemoteWindow.mockReturnValue(true);
    const { openAt } = await setUp();
    expect((await openAt('sess_1')).ok).toBe(true);
    expect(windows.openRemoteWindow).not.toHaveBeenCalled();
  });

  it.each([['a path', '../x'], ['a query', 's?x=1'], ['too long', 'x'.repeat(65)], ['not text', 7]])('opens the dashboard itself for an id that is %s', async (_name, id) => {
    const { openAt } = await setUp();
    expect((await openAt(id)).ok).toBe(true);
    expect(windows.openRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined }));
  });

  it('opens one window when two asks arrive together', async () => {
    let finish: () => void = () => {};
    windows.openRemoteWindow.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    const { open } = await setUp();
    const both = [open(), open()];
    await vi.waitFor(() => expect(windows.openRemoteWindow).toHaveBeenCalledOnce());
    finish();
    expect((await Promise.all(both)).map((r) => r.ok)).toEqual([true, true]);
    expect(client.signIn).toHaveBeenCalledOnce();
    expect(windows.openRemoteWindow).toHaveBeenCalledOnce();
  });

  it('signs a dead dashboard back in rather than focusing a password form', async () => {
    windows.focusRemoteWindow.mockReturnValue(true);
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { open } = await setUp({ keepSignedIn: true });
    expect((await open()).ok).toBe(true);
    expect(windows.signBackIn).toHaveBeenCalledWith('abc', ORIGIN, 'fresh-token', 3600);
  });

  it('leaves a live dashboard alone', async () => {
    windows.focusRemoteWindow.mockReturnValue(true);
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { open } = await setUp({ keepSignedIn: true });
    await open();
    expect(client.signIn).not.toHaveBeenCalled();
    expect(windows.signBackIn).not.toHaveBeenCalled();
  });

  // Pairing asks for no password, so the person may not have one to type. Pressing Open is them asking to be signed in.
  it('signs a dead dashboard back in on Open in Full and Lite too, which never do it unasked', async () => {
    windows.focusRemoteWindow.mockReturnValue(true);
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { open } = await setUp();
    await open();
    expect(windows.signBackIn).toHaveBeenCalledWith('abc', ORIGIN, 'fresh-token', 3600);
  });
});

describe('keeping open dashboards signed in', () => {
  it('asks with the window\'s own cookie and spends nothing while the session lives', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(client.remoteSessionState).toHaveBeenCalledWith(expect.anything(), ORIGIN, 'cookie-token');
    expect(client.signIn).not.toHaveBeenCalled();
    expect(windows.signBackIn).not.toHaveBeenCalled();
  });

  it('ignores a computer with no window', async () => {
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(client.remoteSessionState).not.toHaveBeenCalled();
    expect(client.signIn).not.toHaveBeenCalled();
  });

  // Tokens live only in the server's memory, so restarting the remote ends every session.
  it('signs back in when the session has died, on the window\'s own address', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    client.signIn.mockResolvedValue({ ...SIGNED_IN, origin: 'http://100.64.0.20:3334', via: 'tailnet' });
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(windows.signBackIn).toHaveBeenCalledWith('abc', ORIGIN, 'fresh-token', 3600);
  });

  it('does nothing while the remote doesn\'t answer: the page\'s socket is already retrying', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('no-answer');
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(client.signIn).not.toHaveBeenCalled();
    expect(windows.closeRemoteWindows).not.toHaveBeenCalled();
  });

  it('leaves the window when the sign-in couldn\'t reach it after all', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    client.signIn.mockResolvedValue({ state: 'offline', message: 'No answer' });
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(windows.signBackIn).not.toHaveBeenCalled();
    expect(windows.closeRemoteWindows).not.toHaveBeenCalled();
  });

  it('closes the dashboard when the remote removed this computer, so the list can say so', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    client.signIn.mockResolvedValue({ state: 'revoked', verified: true, origin: ORIGIN, via: 'lan' });
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await keepOpenWindowsSignedIn();
    expect(store.update).toHaveBeenCalledWith('abc', expect.objectContaining({ status: 'revoked' }));
    expect(windows.closeRemoteWindows).toHaveBeenCalledWith('abc');
  });

  it('never throws, so one bad computer can\'t stop the next round', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockRejectedValue(new Error('boom'));
    const { keepOpenWindowsSignedIn } = await setUp({ keepSignedIn: true });
    await expect(keepOpenWindowsSignedIn()).resolves.toBeUndefined();
  });
});

describe('"last seen" of an open window whose session has died', () => {
  it('stays put in a Client, which keeps saying online: that computer no longer takes the session', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    client.remoteSessionState.mockResolvedValue('signed-out');
    const { check } = await setUp({ keepSignedIn: true });
    expect((await check()).data).toMatchObject({ state: 'online' });
    expect(store.update).not.toHaveBeenCalled();
  });
});
