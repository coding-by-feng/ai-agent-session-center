/**
 * A pretend AASC server behind a fake fetch, for the `aasc` client tests: never the network.
 *
 * Unlike a fixed-answer fake it keeps sessions the way the real one does: every sign-in mints a
 * new session token, only tokens it minted (and still holds) are accepted, and `restart()` forgets
 * them all. That is what lets a test tell "reused the saved sign-in" from "signed in again".
 */
import { deviceProof, PATHS_PROOF_PREFIX, setLocalTailnetProbe, type FetchLike, type FetchResponse } from '../../electron/remote/remoteClient.js';
import type { ConnectDeps } from '../../cli/client/connect.js';
import type { Ctx } from '../../cli/client/context.js';
import type { Store } from '../../cli/client/store.js';

export const DEVICE_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
export const DEVICE_TOKEN = 'dGhpcyBpcyBhIGRldmljZSB0b2tlbiBmb3IgdGVzdHM';
/** The server's TLS pin: its home and public addresses are dialled only over HTTPS by it. */
export const PIN = 'ab'.repeat(32);
export const LAN = 'https://192.168.1.20:3333';
export const TS = 'http://100.101.102.103:3333';
export const PUBLIC = 'https://45.63.31.79:3333';
/** This computer's own Tailscale address in the tests, unless one says otherwise. */
export const OWN_TAILNET = '100.64.0.7';
export const SIGN_IN_NONCE = 'srvNonce_abcdefghijklmnopqrstuv';
/** 2026-11-17T10:00:00Z: where the tests' clock starts. */
export const T0 = Date.UTC(2026, 10, 17, 10, 0, 0);

export interface Call {
  method: string;
  url: string;
  origin: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  /** The bearer token the call carried, if any. */
  bearer: string | null;
}

type FetchInit = Parameters<FetchLike>[1];
export type Reply = FetchResponse | 'network-error';

export interface RemoteState {
  /** Origins that give no answer at all. */
  down: Set<string>;
  /** How /session answers a correct proof. */
  signIn: 'ok' | 'pending' | 'revoked' | 'unknown' | 'rate-limited';
  /** The lifetime /session reports; undefined leaves the field out. */
  expiresIn: number | undefined;
  sessions: Record<string, unknown>;
  /** What /paths proves: this address and port. 'missing' answers 404, like an older server. */
  paths: { tailnet: string | null; port: number } | 'missing';
  /** Answer a call some other way; undefined lets the server answer as usual. */
  intercept?: (call: Call, init: FetchInit) => Reply | undefined | Promise<Reply | undefined>;
}

export interface FakeRemote {
  fetch: FetchLike;
  state: RemoteState;
  calls: Call[];
  /** Every session token this server has minted, oldest first. */
  minted: string[];
  /** The paths asked so far, in order; with `origin`, only at that address. */
  asked(origin?: string): string[];
  /** How many sign-ins were completed (a /session call that minted a token). */
  signIns(): number;
  /** Forget every session, as a restart does. */
  restart(): void;
  /** Forget the calls so far. */
  clear(): void;
}

export function reply(status: number, data: unknown): FetchResponse {
  return { status, text: async () => (typeof data === 'string' ? data : JSON.stringify(data)) };
}

/** An answer that never comes: settles only when the caller gives up (aborts). */
export function hang(init: FetchInit): Promise<FetchResponse> {
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
}

const DEFAULT_SESSIONS = {
  's-1': { sessionId: 's-1', status: 'waiting', title: 'shared one', terminalId: 'term-1', lastActivityAt: T0 - 5_000 },
};

export function fakeRemote(init: Partial<RemoteState> = {}): FakeRemote {
  const state: RemoteState = {
    down: new Set(), signIn: 'ok', expiresIn: 3600, sessions: DEFAULT_SESSIONS, paths: 'missing', ...init,
  };
  const calls: Call[] = [];
  const minted: string[] = [];
  const live = new Set<string>();

  const answer = (call: Call): FetchResponse => {
    if (call.path === '/api/mobile/challenge') return reply(200, { success: true, data: { nonce: SIGN_IN_NONCE } });
    if (call.path === '/api/mobile/session') {
      const proof = (call.body as { proof?: unknown } | null)?.proof;
      if (proof !== deviceProof(DEVICE_TOKEN, SIGN_IN_NONCE)) return reply(401, { code: 'DEVICE_UNKNOWN' });
      if (state.signIn === 'pending') return reply(403, { code: 'DEVICE_PENDING' });
      if (state.signIn === 'revoked') return reply(401, { code: 'DEVICE_REVOKED' });
      if (state.signIn === 'unknown') return reply(401, { code: 'DEVICE_UNKNOWN' });
      if (state.signIn === 'rate-limited') return reply(429, { error: 'Too many attempts' });
      const token = `sess${String(minted.length + 1).padStart(3, '0')}${'x'.repeat(40)}`;
      minted.push(token);
      live.add(token);
      return reply(200, { success: true, data: { token, ...(state.expiresIn === undefined ? {} : { expiresIn: state.expiresIn }) } });
    }
    if (call.path === '/api/mobile/unpair') return reply(200, { success: true });
    // Everything below needs a session this server still holds.
    if (!call.bearer || !live.has(call.bearer)) return reply(401, { error: 'Unauthorized' });
    if (call.path === '/api/mobile/paths') {
      if (state.paths === 'missing') return reply(404, {});
      const nonce = (call.body as { nonce?: unknown } | null)?.nonce;
      const { tailnet, port } = state.paths;
      const proof = deviceProof(DEVICE_TOKEN, `${PATHS_PROOF_PREFIX}${String(nonce)}:${tailnet ?? '-'}:${port}`);
      return reply(200, { success: true, data: { tailnet, port, proof } });
    }
    if (call.path === '/api/sessions') return reply(200, state.sessions);
    if (call.method === 'POST' && call.path.endsWith('/prompt')) return reply(202, { success: true, data: { accepted: true } });
    if (call.path.includes('/prompt/')) return reply(200, { success: true, data: { state: 'submitted' } });
    if (call.path.endsWith('/write') || call.path.endsWith('/queue/items')) return reply(200, { ok: true });
    return reply(404, { error: 'not here' });
  };

  const fetch: FetchLike = async (url, fetchInit) => {
    const u = new URL(url);
    const call: Call = {
      method: fetchInit.method,
      url,
      origin: u.origin,
      path: `${u.pathname}${u.search}`,
      headers: fetchInit.headers,
      body: fetchInit.body ? JSON.parse(fetchInit.body) : null,
      bearer: /^Bearer (.+)$/.exec(fetchInit.headers.Authorization ?? '')?.[1] ?? null,
    };
    calls.push(call);
    // What the pinned transport does: an https call without the right pin never reaches the server.
    if (u.protocol === 'https:' && fetchInit.pin !== PIN) throw new Error('certificate');
    const other = await state.intercept?.(call, fetchInit);
    if (other === 'network-error') throw new TypeError('fetch failed');
    if (other) return other;
    if (state.down.has(u.origin)) throw new TypeError('fetch failed');
    return answer(call);
  };

  return {
    fetch,
    state,
    calls,
    minted,
    asked: (origin) => calls.filter((c) => origin === undefined || c.origin === origin).map((c) => c.path.replace(/\/prompt\/aasc-.+$/, '/prompt/:key')),
    signIns: () => minted.length,
    restart: () => live.clear(),
    clear: () => { calls.length = 0; },
  };
}

type Interfaces = ReturnType<typeof import('os').networkInterfaces>;

/** What os.networkInterfaces() would say on a computer with a loopback, a home network and these Tailscale addresses. */
export function interfacesWith(tailnet: readonly string[]): Interfaces {
  const entry = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4', internal = false) => ({
    address, family, internal, netmask: family === 'IPv4' ? '255.255.255.0' : 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00',
    cidr: `${address}/${family === 'IPv4' ? 24 : 64}`, ...(family === 'IPv6' ? { scopeid: 0 } : {}),
  });
  return {
    lo0: [entry('127.0.0.1', 'IPv4', true), entry('::1', 'IPv6', true)],
    en0: [entry('192.168.1.7'), entry('fe80::1c2d:3e4f', 'IPv6')],
    ...(tailnet.length > 0 ? { utun4: tailnet.map((address) => entry(address)) } : {}),
  } as Interfaces;
}

export interface TestCtx {
  make: () => Ctx;
  /** What a test hands connect() when it calls it directly: the same store, fetch, clock and interfaces. */
  deps: (extra?: Partial<ConnectDeps>) => ConnectDeps;
  out: string[];
  err: string[];
  sleeps: number[];
  /** The clock commands read: move it by assigning `now`. */
  clock: { now: number };
  /** This computer's own Tailscale addresses, as its interfaces report them: assign to change them. Never the real machine's. */
  net: { tailnet: string[] };
}

/** A command context over a real store in a temp folder, a fake fetch and a clock the test owns. */
export function testCtx(store: Store, fetch: FetchLike, extra: Partial<Ctx> = {}): TestCtx {
  const out: string[] = [];
  const err: string[] = [];
  const sleeps: number[] = [];
  const clock = { now: T0 };
  const net = { tailnet: [OWN_TAILNET] };
  const networkInterfaces = (): Interfaces => interfacesWith(net.tailnet);
  setLocalTailnetProbe(() => true); // never whether this machine happens to have Tailscale on
  const make = (): Ctx => ({
    store,
    out: (l) => { out.push(l); },
    err: (l) => { err.push(l); },
    confirm: async () => false,
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => clock.now,
    fetch,
    networkInterfaces,
    env: {},
    ...extra,
  });
  const deps = (more: Partial<ConnectDeps> = {}): ConnectDeps => ({ store, fetch, now: () => clock.now, networkInterfaces, ...more });
  return { make, deps, out, err, sleeps, clock, net };
}

/**
 * A paired server as `aasc add` leaves it: a record and its device key. By default it is reached
 * over Tailscale alone, the way a sign-in is kept between commands (one made over the home LAN
 * never is). Name `lan` or `public` for a test about the order of addresses.
 */
export function addPaired(store: Store, name = 'vps', addresses: { lan?: string | null; tailnet?: string | null; public?: string | null } = {}) {
  return store.addServer({
    name,
    mode: 'paired',
    deviceId: DEVICE_ID,
    port: 3333,
    tlsFingerprint: PIN,
    addresses: { lan: null, tailnet: '100.101.102.103', public: null, ...addresses },
  }, DEVICE_TOKEN);
}
