// remoteHandlersRelay.test.ts — the in-window relay's sign-in (Dec 3 2026) and how the other remote:* handlers share
// its session. A computer keeps only its newest four sessions per paired computer, so a check or a window that signed
// in again would push the relay's out and drop the terminal shown in this window.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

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

const client = vi.hoisted(() => ({
  signIn: vi.fn(),
  unpair: vi.fn(async () => true),
  remoteSessionState: vi.fn(),
  fetchPaths: vi.fn(async () => null),
  sharedSnapshot: vi.fn(async () => ({ sharedSessions: 1, needsYou: 0, sessions: [] })),
}));
vi.mock('../electron/remote/remoteClient.js', async (actual) => ({ ...await actual<object>(), ...client }));

const windows = vi.hoisted(() => ({
  focusRemoteWindow: vi.fn(() => false),
  openRemoteWindow: vi.fn(async () => undefined),
  forgetRemoteWindow: vi.fn(async () => undefined),
  openRemoteOrigin: vi.fn((): string | null => null),
  remoteSessionToken: vi.fn(async (): Promise<string | null> => null),
  signBackIn: vi.fn(async () => undefined),
  closeRemoteWindows: vi.fn(),
  isLocalAppSenderUrl: () => true,
}));
vi.mock('../electron/remote/remoteWindow.js', () => windows);

const fromApp = { senderFrame: { url: 'http://localhost:3333/' } } as unknown as IpcMainInvokeEvent;
const signedIn = (token: string) => ({ state: 'ok', token, expiresIn: 3600, origin: ORIGIN, via: 'lan' });

async function setUp() {
  handlers.clear();
  vi.resetModules();
  const mod = await import('../electron/ipc/remoteHandlers.js');
  mod.registerRemoteHandlers({ isAppSender: () => true });
  const held = await import('../electron/remote/heldSessions.js');
  return {
    relaySignIn: mod.relaySignIn,
    held,
    check: () => handlers.get('remote:check')!(fromApp, 'abc') as Promise<{ ok: boolean; data?: Record<string, unknown> }>,
    open: (sessionId?: string) => handlers.get('remote:open')!(fromApp, 'abc', sessionId) as Promise<{ ok: boolean }>,
    remove: () => handlers.get('remote:remove')!(fromApp, 'abc') as Promise<{ ok: boolean }>,
  };
}

const realFetch = vi.fn(async () => { throw new Error('a test reached the network'); });
vi.stubGlobal('fetch', realFetch);
afterEach(() => expect(realFetch).not.toHaveBeenCalled());

beforeEach(() => {
  vi.clearAllMocks();
  client.signIn.mockResolvedValueOnce(signedIn('tok-1')).mockResolvedValue(signedIn('tok-2'));
  client.remoteSessionState.mockResolvedValue('signed-in');
  store.get.mockReturnValue(COMPUTER);
  windows.openRemoteOrigin.mockReturnValue(null);
  windows.remoteSessionToken.mockResolvedValue(null);
});

describe('relaySignIn', () => {
  it('signs in once and holds the session; the next ask reuses it', async () => {
    const { relaySignIn, held } = await setUp();
    expect(await relaySignIn('abc', false)).toEqual({ ok: true, origin: ORIGIN, token: 'tok-1', pin: PIN });
    expect(await relaySignIn('abc', false)).toEqual({ ok: true, origin: ORIGIN, token: 'tok-1', pin: PIN });
    expect(client.signIn).toHaveBeenCalledOnce();
    expect(held.heldSession('abc')).toMatchObject({ origin: ORIGIN, token: 'tok-1', expiresIn: 3600 });
  });

  it('signs in afresh when the computer refused the held session', async () => {
    const { relaySignIn } = await setUp();
    await relaySignIn('abc', false);
    expect(await relaySignIn('abc', true)).toEqual({ ok: true, origin: ORIGIN, token: 'tok-2', pin: PIN });
    expect(client.signIn).toHaveBeenCalledTimes(2);
  });

  it('borrows an open dashboard window\'s session while it is still signed in', async () => {
    windows.openRemoteOrigin.mockReturnValue(ORIGIN);
    windows.remoteSessionToken.mockResolvedValue('window-token');
    const { relaySignIn } = await setUp();
    expect(await relaySignIn('abc', false)).toEqual({ ok: true, origin: ORIGIN, token: 'window-token', pin: PIN });
    expect(client.signIn).not.toHaveBeenCalled();
  });

  it('a computer that removed this one answers revoked, and nothing is held', async () => {
    client.signIn.mockReset().mockResolvedValue({ state: 'revoked', verified: true, origin: ORIGIN, via: 'lan' });
    const { relaySignIn, held } = await setUp();
    expect(await relaySignIn('abc', false)).toMatchObject({ ok: false, state: 'revoked' });
    expect(held.heldSession('abc')).toBeNull();
  });
});

describe('the other handlers share the relay\'s session', () => {
  it('checks ask with it and spend no session', async () => {
    const { relaySignIn, check } = await setUp();
    await relaySignIn('abc', false);
    for (let i = 0; i < 6; i++) expect((await check()).data).toMatchObject({ state: 'online' });
    expect(client.signIn).toHaveBeenCalledOnce();
    expect(client.remoteSessionState).toHaveBeenCalledWith(expect.anything(), ORIGIN, 'tok-1');
  });

  it('a dashboard window opened later is given it instead of a new sign-in', async () => {
    const { relaySignIn, open } = await setUp();
    await relaySignIn('abc', false);
    expect(await open('s1')).toEqual({ ok: true, data: null });
    expect(client.signIn).toHaveBeenCalledOnce();
    expect(windows.openRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({ origin: ORIGIN, token: 'tok-1', sessionId: 's1' }));
  });

  it('a held session about to expire is not handed on: the window signs in itself', async () => {
    const { relaySignIn, held, open } = await setUp();
    await relaySignIn('abc', false);
    held.holdSession('abc', { origin: ORIGIN, token: 'tok-1', expiresIn: 3600, issuedAt: Date.now() - 3500_000 });
    await open();
    expect(client.signIn).toHaveBeenCalledTimes(2);
    expect(windows.openRemoteWindow).toHaveBeenCalledWith(expect.objectContaining({ token: 'tok-2' }));
  });

  it('removing the computer drops the held session and tells the relay', async () => {
    const { relaySignIn, held, remove } = await setUp();
    const forgotten = vi.fn();
    held.whenForgotten(forgotten);
    await relaySignIn('abc', false);
    await remove();
    expect(held.heldSession('abc')).toBeNull();
    expect(forgotten).toHaveBeenCalledWith('abc');
  });
});
