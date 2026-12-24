/**
 * Part A at the commands that open a WebSocket or a browser: `aasc attach`, `aasc watch`, `aasc open`.
 * The socket itself and the browser launcher are replaced (attach.js, child_process), so no socket is
 * opened and no program is started; everything else is the real command code over a fake fetch.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { main } from '../cli/client/index.js';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import type { AttachOptions, AttachResult } from '../cli/client/attach.js';
import { addPaired, fakeRemote, testCtx, PUBLIC, TS, type FakeRemote, type TestCtx } from './helpers/aascRemote.js';

const mocks = vi.hoisted(() => ({ attach: vi.fn(), openWebSocket: vi.fn(), execFile: vi.fn() }));

vi.mock('../cli/client/attach.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../cli/client/attach.js')>();
  return { ...real, attach: mocks.attach, openWebSocket: mocks.openWebSocket };
});
vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>();
  return { ...real, default: { ...real, execFile: mocks.execFile }, execFile: mocks.execFile };
});

/** A pretend client socket: the test fires its events. */
class FakeSocket extends EventEmitter {
  readyState = 0;
  ping = vi.fn();
  terminate = vi.fn();
  close = vi.fn();
}

const REFUSED: AttachResult = { code: 3, reason: 'refused', message: 'The server refused this computer’s sign-in.' };
const own = (remote: FakeRemote, origin?: string): string[] => remote.asked(origin).filter((p) => p !== '/api/mobile/paths');
const SIGN_IN = ['/api/mobile/challenge', '/api/mobile/session'];

describe('aasc attach / watch / open and the saved sign-in', () => {
  let root: string;
  let store: Store;
  let server: ServerRecord;
  let remote: FakeRemote;
  let t: TestCtx;
  let tty: [PropertyDescriptor | undefined, PropertyDescriptor | undefined];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-socket-'));
    store = createStore(join(root, 'aasc'));
    server = addPaired(store);
    remote = fakeRemote();
    t = testCtx(store, remote.fetch);
    mocks.attach.mockReset();
    mocks.openWebSocket.mockReset();
    mocks.execFile.mockReset();
    // aasc attach insists on a terminal at both ends.
    tty = [Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'), Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')];
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  });
  afterEach(() => {
    for (const [stream, was] of [[process.stdin, tty[0]], [process.stdout, tty[1]]] as const) {
      if (was) Object.defineProperty(stream, 'isTTY', was);
      else delete (stream as { isTTY?: boolean }).isTTY;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  const signedIn = async (): Promise<string> => {
    expect(await run('ls')).toBe(0);
    remote.clear();
    t.out.length = 0;
    t.err.length = 0;
    return remote.minted.at(-1)!;
  };
  const bearerOf = (headers: Record<string, string>): string => headers.Authorization.replace(/^Bearer /, '');

  describe('attach', () => {
    const attachCalls = (): AttachOptions[] => mocks.attach.mock.calls.map((c) => c[0] as AttachOptions);

    it('a socket refused for its sign-in, on a saved one: sign in once and attach again once', async () => {
      const old = await signedIn();
      mocks.attach
        .mockResolvedValueOnce({ ...REFUSED, unauthorized: true })
        .mockResolvedValueOnce({ code: 0, reason: 'detached' });
      expect(await run('attach', 'vps:1')).toBe(0);
      expect(attachCalls().map((o) => bearerOf(o.headers))).toEqual([old, remote.minted[1]]);
      expect(own(remote)).toEqual(['/api/sessions', ...SIGN_IN]);
      expect(t.err.at(-1)).toBe('Detached from vps:1.');
      // The token rides in a header: never in the socket's address.
      for (const o of attachCalls()) {
        expect(o.url.startsWith('ws://100.101.102.103:3333/?')).toBe(true);
        for (const token of remote.minted) expect(o.url).not.toContain(token);
      }
      expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
    });

    it('a saved sign-in refused at the session list: the socket then opens with the fresh one', async () => {
      const old = await signedIn();
      remote.restart(); // the list answers 401, and the command signs in again before attaching
      mocks.attach.mockResolvedValue({ code: 0, reason: 'detached' });
      expect(await run('attach', 'vps:1')).toBe(0);
      expect(own(remote)).toEqual(['/api/sessions', ...SIGN_IN, '/api/sessions']);
      expect(attachCalls().map((o) => bearerOf(o.headers))).toEqual([remote.minted[1]]);
      expect(remote.minted[1]).not.toBe(old);
    });

    it('asks the server for terminal output as binary frames (caps=bin)', async () => {
      await signedIn();
      mocks.attach.mockResolvedValue({ code: 0, reason: 'detached' });
      expect(await run('attach', 'vps:1')).toBe(0);
      const params = new URL(attachCalls()[0].url).searchParams;
      expect(params.get('caps')).toBe('bin');
      expect(params.get('role')).toBe('cli');
    });

    it('refused again after that: reported as before, no third try', async () => {
      await signedIn();
      mocks.attach.mockResolvedValue({ ...REFUSED, unauthorized: true });
      expect(await run('attach', 'vps:1')).toBe(3);
      expect(mocks.attach).toHaveBeenCalledTimes(2);
      expect(remote.signIns()).toBe(2);
      expect(t.err.at(-1)).toBe('The server refused this computer’s sign-in. (vps:1)');
    });

    it('a sign-in made in this command that is refused: reported as before, no retry', async () => {
      store.writeLastLs([{ n: 1, server: 'vps', sessionId: 's-1' }]);
      mocks.attach.mockResolvedValue({ ...REFUSED, unauthorized: true });
      expect(await run('attach', 'vps:1')).toBe(3);
      expect(mocks.attach).toHaveBeenCalledTimes(1);
      expect(remote.signIns()).toBe(1);
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('a refusal no sign-in changes (403, close 4003) is not retried and keeps the saved sign-in', async () => {
      const old = await signedIn();
      mocks.attach.mockResolvedValue(REFUSED);
      expect(await run('attach', 'vps:1')).toBe(3);
      expect(mocks.attach).toHaveBeenCalledTimes(1);
      expect(remote.signIns()).toBe(1);
      expect(store.readSignIn(server.id)?.token).toBe(old);
    });
  });

  describe('watch', () => {
    let sockets: { url: string; headers: Record<string, string>; socket: FakeSocket }[];
    /** What each socket does once opened by the command: n counts from 1. */
    let script: (n: number, socket: FakeSocket) => void;
    const snapshot = JSON.stringify({ type: 'snapshot', sessions: { 's-1': { sessionId: 's-1', status: 'waiting', title: 'shared one' } } });
    const refusedByToken = (socket: FakeSocket): void => { socket.emit('open'); socket.emit('close', 4001); };
    const neverOpens = (socket: FakeSocket): void => { socket.emit('error', new Error('connect ECONNREFUSED')); socket.emit('close', 1006); };
    const livesThenDrops = (socket: FakeSocket): void => { socket.emit('open'); socket.emit('message', Buffer.from(snapshot)); socket.emit('close', 1006); };

    beforeEach(() => {
      sockets = [];
      script = (_n, socket) => livesThenDrops(socket);
      mocks.openWebSocket.mockImplementation((url: string, headers: Record<string, string>) => {
        const socket = new FakeSocket();
        sockets.push({ url, headers, socket });
        const n = sockets.length;
        setImmediate(() => script(n, socket));
        return socket;
      });
      // The first back-off ends the test: watch never stops by itself.
      t = testCtx(store, remote.fetch, { sleep: async (ms) => { t.sleeps.push(ms); throw new Error('stop watching'); } });
    });

    it('starts on the saved sign-in with no sign-in round trips', async () => {
      const old = await signedIn();
      expect(await run('watch')).toBe(1); // ended by the test's sleep
      expect(sockets).toHaveLength(1);
      expect(bearerOf(sockets[0].headers)).toBe(old);
      // Watch reads no terminal output: it asks for session patches and nothing else.
      expect(new URL(sockets[0].url).searchParams.get('caps')).toBe('patch');
      expect(own(remote)).toEqual([]);
      expect(t.out.join('\n')).toMatch(/vps · connected · Tailscale · 1 session/);
      expect(t.sleeps).toEqual([2000]);
    });

    it('a socket closed for its sign-in (4001), on a saved one: sign in once and open it again once', async () => {
      const old = await signedIn();
      remote.restart();
      script = (n, socket) => (n === 1 ? refusedByToken(socket) : livesThenDrops(socket));
      await run('watch');
      expect(sockets.map((s) => bearerOf(s.headers))).toEqual([old, remote.minted[1]]);
      expect(own(remote)).toEqual(SIGN_IN);
      expect(t.out.join('\n')).toMatch(/vps · connected · Tailscale · 1 session/);
      expect(t.sleeps).toEqual([2000]); // one back-off, after the second socket's own end
      for (const s of sockets) for (const token of remote.minted) expect(s.url).not.toContain(token);
      expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
    });

    it('an upgrade answered 401 counts the same', async () => {
      const old = await signedIn();
      script = (n, socket) => {
        if (n !== 1) { livesThenDrops(socket); return; }
        socket.emit('unexpected-response', {}, { statusCode: 401, resume: () => {} });
        socket.emit('close', 1006);
      };
      await run('watch');
      expect(sockets.map((s) => bearerOf(s.headers))).toEqual([old, remote.minted[1]]);
      expect(t.err.join('\n')).toMatch(/vps · refused \(401\)/);
    });

    it('refused again after that: back to the usual retry, no third socket first', async () => {
      await signedIn();
      script = (_n, socket) => refusedByToken(socket);
      await run('watch');
      expect(sockets).toHaveLength(2);
      expect(remote.signIns()).toBe(2);
      expect(t.err.join('\n')).toMatch(/vps · disconnected; retrying in 2 s/);
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('a sign-in made in this command that is refused is not retried', async () => {
      script = (_n, socket) => refusedByToken(socket);
      await run('watch');
      expect(sockets).toHaveLength(1);
      expect(remote.signIns()).toBe(1);
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('a saved address whose socket never opens: the usual sign-in finds the address that answers', async () => {
      store.updateServer({ ...server, addresses: { lan: null, tailnet: '100.101.102.103', public: '45.63.31.79' } });
      const old = await signedIn(); // saved over Tailscale
      remote.state.down = new Set([TS]);
      script = (n, socket) => (n === 1 ? neverOpens(socket) : livesThenDrops(socket));
      await run('watch');
      expect(sockets.map((s) => new URL(s.url).host)).toEqual(['100.101.102.103:3333', '45.63.31.79:3333']);
      expect(sockets.map((s) => bearerOf(s.headers))).toEqual([old, remote.minted[1]]);
      expect(own(remote, PUBLIC)).toEqual(SIGN_IN);
      expect(t.out.join('\n')).toMatch(/vps · connected · public address · 1 session/);
    });

    it('a socket that opened and later dropped is the usual retry: no extra sign-in', async () => {
      await signedIn();
      await run('watch');
      expect(sockets).toHaveLength(1);
      expect(remote.signIns()).toBe(1);
      expect(t.err.join('\n')).toMatch(/vps · disconnected; retrying in 2 s/);
    });

    it('part B: the address check starts beside the socket, never before it', async () => {
      const order: string[] = [];
      const real = mocks.openWebSocket.getMockImplementation()!;
      mocks.openWebSocket.mockImplementation((...args: unknown[]) => { order.push('socket'); return real(...args); });
      remote.state.intercept = (call) => { if (call.path === '/api/mobile/paths') order.push('check'); return undefined; };
      await run('watch');
      expect(order).toEqual(['socket', 'check']);
      expect(store.readAddressCheck(server.id)).toBe(t.clock.now);
    });
  });

  describe('open', () => {
    it('signs in from scratch even with a sign-in saved, and opens the address that answers now', async () => {
      store.updateServer({ ...server, addresses: { lan: null, tailnet: '100.101.102.103', public: '45.63.31.79' } });
      // Saved over the public address while Tailscale was down; now Tailscale answers again.
      remote.state.down = new Set([TS]);
      const old = await signedIn();
      expect(store.readSignIn(server.id)).toMatchObject({ origin: PUBLIC });
      remote.state.down = new Set();

      expect(await run('open', 'vps')).toBe(0);
      expect(own(remote)).toEqual(SIGN_IN);
      expect(remote.calls.some((c) => c.bearer === old)).toBe(false);
      expect(t.out[0]).toBe(`Opening ${TS}/. Sign in there with vps’s dashboard password.`);
      expect(mocks.execFile).toHaveBeenCalledTimes(1);
      const [, args] = mocks.execFile.mock.calls[0] as [string, string[]];
      expect(args.at(-1)).toBe(`${TS}/`);
      for (const token of remote.minted) expect(JSON.stringify(mocks.execFile.mock.calls[0])).not.toContain(token);
      // The new sign-in took the old one's place.
      expect(store.readSignIn(server.id)).toMatchObject({ origin: TS, token: remote.minted.at(-1) });
    });

    it('part B: the browser opens first; the address check follows and is waited for', async () => {
      const order: string[] = [];
      mocks.execFile.mockImplementation(() => { order.push('browser'); });
      remote.state.intercept = (call) => { if (call.path === '/api/mobile/paths') order.push('check'); return undefined; };
      expect(await run('open', 'vps')).toBe(0);
      expect(order).toEqual(['browser', 'check']);
      expect(store.readAddressCheck(server.id)).toBe(t.clock.now);
    });
  });
});
