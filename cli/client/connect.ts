/**
 * From a stored server to a signed-in connection: an origin to call and a bearer token.
 *
 *   paired  challenge → HMAC(SHA-256(device key), nonce) → /session, at the first address
 *           that answers: home LAN → Tailscale → public. The home LAN and public addresses are
 *           dialled only over HTTPS by the server's TLS pin (pinnedTransport.ts checks the
 *           certificate before a byte goes out); with no pin, only Tailscale (Dec 24 2026).
 *           Where it is safe to, that sign-in is kept for the next command: see below.
 *   ssh     the owner token, read over SSH, through a fresh `ssh -L` tunnel to the server's
 *           loopback: a private Unix socket (TCP only for aasc open). close() kills the tunnel.
 *           Nothing of it is kept: the token is read again each time and stays in memory.
 *
 * What a paired sign-in leaves on disk, and why. Every command used to spend three round trips
 * (challenge, session, address check) before its own request, which on a slow link is most of
 * its time. So a sign-in made over Tailscale or a public address is saved in
 * keys/<id>.session: the session token, the one address it was obtained from, how that address
 * was reached, and when it ends. It is written like the device key beside it: 0600 in the 0700
 * folder, temp file + rename, never through a symlink (store.ts). That is no wider than the
 * key already there. Whoever can read that file can read the key next to it, and the key signs
 * in whenever it likes. The token is the smaller secret: an hour at most, only the sessions
 * shared with this computer, and dead on the server the moment the device is revoked or the
 * server restarts.
 *
 * A sign-in made over the home LAN is never kept and never reused. A private address names
 * whoever holds it on the network this computer is on now. On a foreign network that reuses
 * the home subnet, a saved bearer token would go to some other host, where signing in sends
 * only a challenge proof. And a home round trip is cheap, so signing in every time loses
 * nothing there. So: such a sign-in is not written; one found saved (an earlier build's, or
 * planted) is removed unread (store.ts has no place for it); and signing in over the home LAN
 * clears whatever was saved, which by then is a sign-in whose address just failed to answer.
 *
 * A sign-in made over Tailscale is tied to this computer's own Tailscale address. A
 * 100.64.0.0/10 address is only the server's while this computer is on the tailnet. With
 * Tailscale off, the same address is ordinary carrier-NAT space reached through the default
 * route, and whatever accepts a connection on that port would be handed a live bearer token,
 * where signing in sends only a challenge. So: it is kept only if an interface of this
 * computer holds a Tailscale address at that moment, and that address is written beside the
 * token as `self`; with none, nothing is saved. It is used only while an interface still holds
 * exactly that `self`; otherwise it is dropped unsent and the command signs in as before. One
 * with no `self`, or a `self` that is not a Tailscale address, is removed unread (store.ts).
 * Public and hosted sign-ins carry no `self` and are not affected.
 *
 * How a saved sign-in is used:
 *   - only for an address the server record still has, on the same port, with a minute or more
 *     left; one that fails that is dropped and the command signs in as before;
 *   - only ever sent to the address it was saved for. A token and its address are one value
 *     here, so neither can be paired with another's. It also stays on that address while it
 *     lasts: the order home LAN → Tailscale → public is walked when signing in, not per command;
 *   - believed only once it works. On its first call, no answer in the time a sign-in gives an
 *     address, a 401, or an answer that isn't AASC's falls back to the usual sign-in, once, and
 *     the call is repeated once. After silence only a GET is repeated (a write may have
 *     landed); after a 401 any call is, because the server refused before acting. A second 401
 *     is reported as it always was: there is no loop;
 *   - forgotten when the server refuses it (401, or a socket closed for it), when a sign-in
 *     ends pending, revoked or in error, on aasc remove, and when the record's addresses, port
 *     or device id change. Not when its address merely doesn't answer: the next sign-in that
 *     works replaces it, or clears it when that one may not be kept.
 *
 * The address check (POST /paths: the server proves its Tailscale address with this device's
 * key, and a changed one is saved) no longer stands in a command's way either. It runs at most
 * once in 24 hours per server (keys/<id>.checked), starts beside the command's own request,
 * never ahead of it, and keeps its own deadline. A command that finishes first waits for it at
 * most that long before exiting (backgroundDone), so its answer is not thrown away.
 *
 * A call that fails on the wire (no answer, a dropped tunnel, an answer past its size cap)
 * becomes exit 2, or 5 over SSH: never the generic exit 1.
 */
import { randomBytes } from 'crypto';
import { hostname, networkInterfaces } from 'os';
import { isTailnetAddress } from '../../electron/remote/pairingLinkRules.js';
import {
  addressPlan, fetchPaths, lacksPin, signIn, TRY_TIMEOUT_MS, type FetchLike, type RemoteClientDeps, type RemoteTarget, type Via,
} from '../../electron/remote/remoteClient.js';
import { pinnedFetch } from '../../electron/remote/pinnedTransport.js';
import { createRequester, unixSocketFetch, type ApiAnswer, type ApiAuth, type Requester } from './http.js';
import { openTunnel, parseSshTarget, readOwnerToken, type SpawnLike } from './ssh.js';
import type { SavedSignIn, ServerRecord, Store } from './store.js';
import { CliError, EXIT } from './exitCodes.js';
import type { Ctx } from './context.js';

/** How a socket opened with a connection's sign-in failed: closed for its token (HTTP 401, close 4001), or never opened. */
export type SocketFailure = 'refused' | 'no-answer';

export interface Connection {
  server: ServerRecord;
  /** Read `auth` and `via` when they are used: a paired connection that signs in again changes both. */
  auth: ApiAuth;
  via: Via | 'ssh';
  /** Set when the tunnel's local end is a Unix socket: HTTP and the WebSocket go through it. */
  socketPath?: string;
  /** The server's TLS pin when `auth.origin` is its https address: every socket there checks it first. */
  pin?: string;
  request: Requester;
  /**
   * Tell the connection that a socket opened with its sign-in failed. True when that sign-in
   * was a saved one and a fresh one has replaced it: open the socket again. False when there
   * is nothing to replace: report the failure as it is. True at most once per connection.
   */
  retry(why: SocketFailure): Promise<boolean>;
  /**
   * Start the day's address check, if one is due (never over SSH). `request` does this beside
   * its first call; a command whose own work is a socket or a browser calls it once that is
   * under way. Returns at once: the check never holds the caller up.
   */
  checkAddress(): void;
  close(): void;
}

export interface ConnectDeps {
  store: Store;
  fetch?: FetchLike;
  spawn?: SpawnLike;
  /** SSH only: 'tcp' for aasc open (a browser can't dial a socket). Default: a Unix socket. */
  transport?: 'unix' | 'tcp';
  /** The clock a saved sign-in's lifetime is read against. Default: Date.now. */
  now?: () => number;
  /** This computer's network interfaces: where its own Tailscale address is read. Default: os.networkInterfaces. */
  networkInterfaces?: typeof networkInterfaces;
  /**
   * Paired only. False signs in from scratch even when a sign-in is saved: for aasc open, which
   * makes no request of its own and must name the address that answers now.
   */
  reuse?: boolean;
}

/** What connect() takes from a command's context. */
export function connectDeps(ctx: Pick<Ctx, 'store' | 'fetch' | 'spawn' | 'now' | 'networkInterfaces'>): ConnectDeps {
  return { store: ctx.store, fetch: ctx.fetch, spawn: ctx.spawn, now: ctx.now, networkInterfaces: ctx.networkInterfaces };
}

/** Turn a failure on the wire into the right exit code; an HTTP status still comes back as an answer. */
function guarded(request: Requester, server: ServerRecord, overSsh: boolean): Requester {
  return async (method, path, body) => {
    try {
      return await request(method, path, body);
    } catch (err) {
      // A paired request that had to sign in again and couldn't already says why.
      if (err instanceof CliError) throw err;
      const tooLarge = err instanceof Error && err.message === 'answer too large';
      throw new CliError(overSsh ? EXIT.SSH : EXIT.UNREACHABLE, tooLarge
        ? `${server.name} sent an answer too large to read.`
        : `Lost the connection to ${server.name}${overSsh ? ' (the ssh tunnel)' : ''}.`);
    }
  };
}

const VIA_LABEL: Record<Via | 'ssh', string> = { lan: 'home LAN', tailnet: 'Tailscale', public: 'public address', https: 'hosted HTTPS', ssh: 'SSH' };
export const viaLabel = (via: Via | 'ssh'): string => VIA_LABEL[via];

/** `aasc on <hostname>`: how this computer is named in the server's devices list and presence. */
export function clientLabel(): string {
  const host = hostname().replace(/\.local$/i, '').replace(/[\x00-\x1F\x7F\p{Cf}]/gu, '').trim().slice(0, 64);
  return `aasc on ${host || 'a terminal'}`;
}

/** The global fetch, except an https call with a pin, which goes over a socket checked against it first. */
const defaultFetch: FetchLike = (url, init) => pinnedFetch(url, init) as ReturnType<FetchLike>;

export function remoteDeps(f: FetchLike = defaultFetch): RemoteClientDeps {
  return { fetch: f, randomHex: (n) => randomBytes(n).toString('hex') };
}

export function targetOf(server: ServerRecord): RemoteTarget {
  return {
    lan: server.addresses?.lan ?? null,
    tailnet: server.addresses?.tailnet ?? null,
    publicAddress: server.addresses?.public ?? null,
    port: server.port,
    tlsFingerprint: server.tlsFingerprint ?? null,
  };
}

const PLAN_NAME: Record<Via, string> = { lan: 'the home LAN', tailnet: 'Tailscale', public: 'its public address', https: 'HTTPS' };

/** The addresses this command dialled, by name: with no pin, only Tailscale. */
function reachNames(server: ServerRecord): string {
  const names = addressPlan(targetOf(server)).map((a) => PLAN_NAME[a.via]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : (names[0] ?? 'any address');
}

/** What to do when only an unencrypted connection is left: add the server again with a new link. */
export function pairAgainMessage(name: string): string {
  return `${name} can only be reached without encryption from here, so nothing was sent. `
    + `aasc remove ${name}, then add it again with a new pairing link to connect securely (or sign both computers in to Tailscale).`;
}

/** Address checks still out. No command waits for one before its own work; main() gives them their deadline before it exits. */
const checksOut = new Set<Promise<void>>();

function inBackground(work: Promise<void>): void {
  const tracked: Promise<void> = work.catch(() => { /* best effort */ }).finally(() => { checksOut.delete(tracked); });
  checksOut.add(tracked);
}

/**
 * Resolves once the address checks started so far have ended. Each has its own deadline
 * (TRY_TIMEOUT_MS from its start); `capMs` backs that up, so a finished command is never kept
 * from exiting for longer than that, whatever the fetch underneath does. A check still out
 * after the cap has had its time: it is not waited for again.
 */
export async function backgroundDone(capMs: number = TRY_TIMEOUT_MS): Promise<void> {
  const waited = [...checksOut];
  if (waited.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, capMs); });
  try {
    await Promise.race([Promise.all(waited), cap]);
  } finally {
    clearTimeout(timer);
    for (const check of waited) checksOut.delete(check);
  }
}

/** A saved sign-in is used only with this much life left: enough for the command it starts. */
export const MIN_SIGN_IN_LEFT_MS = 60_000;
/** The address check runs at most this often per server. */
export const ADDRESS_CHECK_EVERY_MS = 24 * 60 * 60_000;
/** No sign-in lasts longer (remoteClient caps a lifetime at a day): a later expiry is not one aasc wrote. */
const LONGEST_SIGN_IN_MS = 24 * 60 * 60_000;

/** A sign-in in use by a connection: one read from disk, or one just made (over the home LAN too). */
interface SignedIn {
  token: string;
  origin: string;
  via: Via;
  expiresAt: number;
}

/**
 * This computer's own Tailscale addresses right now: every IPv4 in Tailscale's range on any
 * interface. Interfaces that can't be read count as none.
 */
function ownTailnetAddresses(read: typeof networkInterfaces): string[] {
  try {
    return Object.values(read())
      .flatMap((entries) => entries ?? [])
      .filter((entry) => entry.family === 'IPv4' && isTailnetAddress(entry.address))
      .map((entry) => entry.address);
  } catch {
    return [];
  }
}

/**
 * Keep a sign-in for the next command, where one may be kept (see the header for each why):
 * never one made over the home LAN, and one made over Tailscale only with this computer's own
 * Tailscale address beside it. A sign-in that is not kept clears what was saved. Keeping and
 * forgetting never decide a command: a store that fails is the same as nothing saved.
 */
function keepSignIn(store: Store, id: string, signedIn: SignedIn, ownTailnet: () => string[]): void {
  const { token, origin, via, expiresAt } = signedIn;
  try {
    if (via === 'lan') {
      store.forgetSignIn(id);
    } else if (via !== 'tailnet') {
      store.writeSignIn(id, { token, origin, via, expiresAt });
    } else {
      const [self] = ownTailnet();
      if (self) store.writeSignIn(id, { token, origin, via, expiresAt, self });
      else store.forgetSignIn(id);
    }
  } catch { /* the next command signs in */ }
}

function dropSignIn(store: Store, id: string): void {
  try {
    store.forgetSignIn(id);
  } catch { /* it is checked again before any use */ }
}

/** Is the day's address check due? A last check dated ahead of the clock (it was set back) counts as none. */
function addressCheckDue(store: Store, id: string, now: number): boolean {
  let last: number | null = null;
  try {
    last = store.readAddressCheck(id);
  } catch {
    return true;
  }
  return last === null || last > now || now - last >= ADDRESS_CHECK_EVERY_MS;
}

/**
 * The saved sign-in, when it may be used now. One that may not is dropped. The store never
 * returns a home-LAN one, nor a Tailscale one without the address it is tied to.
 */
function usableSignIn(store: Store, server: ServerRecord, now: number, ownTailnet: () => string[]): SavedSignIn | null {
  let saved: SavedSignIn | null = null;
  try {
    saved = store.readSignIn(server.id);
  } catch {
    return null;
  }
  if (!saved) return null;
  const { origin, via, expiresAt } = saved;
  // The plan holds only this record's addresses, at its port: the same test a sign-in's own target passes.
  const known = addressPlan(targetOf(server)).some((p) => p.origin === origin && p.via === via);
  const left = expiresAt - now;
  const alive = left >= MIN_SIGN_IN_LEFT_MS && left <= LONGEST_SIGN_IN_MS;
  // A Tailscale address is the server's only while this computer is on the tailnet it was saved on.
  const onTailnet = saved.via !== 'tailnet' || ownTailnet().includes(saved.self);
  if (known && alive && onTailnet) return saved;
  dropSignIn(store, server.id);
  return null;
}

/**
 * A fetch that gives up when no answer has begun within `ms`: the time a sign-in gives each
 * address, for a saved sign-in's first call. `began` runs once the status is in; from then on
 * only the call's own deadline applies.
 */
function withinTryBudget(f: FetchLike, began: () => void, ms: number = TRY_TIMEOUT_MS): FetchLike {
  return async (url, init) => {
    const early = new AbortController();
    const timer = setTimeout(() => early.abort(), ms);
    try {
      const res = await f(url, { ...init, signal: AbortSignal.any([init.signal, early.signal]) });
      began();
      return res;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Every AASC answer is a JSON object. A saved address that sends anything else is some other box now. */
function isAascAnswer(data: unknown): boolean {
  return !!data && typeof data === 'object' && !Array.isArray(data);
}

async function connectPaired(server: ServerRecord, deps: ConnectDeps): Promise<Connection> {
  const { store } = deps;
  const key = store.readKey(server.id);
  if (!key || !server.deviceId) {
    throw new CliError(EXIT.NOT_SIGNED_IN, `${server.name} has no device key here. Remove it and add it again with a new pairing link.`);
  }
  const rd = remoteDeps(deps.fetch);
  const creds = { deviceId: server.deviceId, deviceToken: key };
  const now = deps.now ?? Date.now;
  const ownTailnet = (): string[] => ownTailnetAddresses(deps.networkInterfaces ?? networkInterfaces);
  const label = clientLabel();

  const target = targetOf(server);
  const pin = server.tlsFingerprint ?? null;
  /** The pin for an https address: the transport checks the certificate against it before anything is sent. */
  const pinFor = (origin: string): string | undefined => (origin.startsWith('https:') && pin ? pin : undefined);
  const fetchFor = (s: SignedIn): FetchLike => {
    const httpsPin = pinFor(s.origin);
    return httpsPin ? (url, init) => rd.fetch(url, { ...init, pin: httpsPin }) : rd.fetch;
  };

  /** Sign in the way every command used to, and keep the result for the next one where it may be kept. */
  const signInNow = async (): Promise<SignedIn> => {
    const asked = now();
    const r = await signIn(rd, target, creds);
    if (r.state === 'offline') {
      // An unpinned server's home LAN and public addresses weren't tried: say so, or "can't reach" reads as a network fault.
      const skipped = lacksPin(target) && (target.lan || target.publicAddress)
        ? ` Its home LAN and public addresses are used only over HTTPS: aasc remove ${server.name}, then add it again with a new pairing link.`
        : '';
      throw new CliError(EXIT.UNREACHABLE, `Can’t reach ${server.name} on ${reachNames(server)}.${skipped}`);
    }
    if (r.state !== 'ok') {
      // The server won't have this computer as things stand: no saved sign-in outlives that.
      dropSignIn(store, server.id);
      if (r.state === 'pair-again') throw new CliError(EXIT.NOT_SECURE, pairAgainMessage(server.name));
      if (r.state === 'pending') throw new CliError(EXIT.NOT_SIGNED_IN, `Press Allow on ${server.name} first.`);
      if (r.state === 'revoked') {
        throw new CliError(EXIT.NOT_SIGNED_IN, r.verified
          ? `${server.name} revoked this computer. aasc remove ${server.name}, then add it again with a new link.`
          : `${server.name} doesn’t know this computer any more. aasc remove ${server.name}, then add it again with a new link.`);
      }
      throw new CliError(EXIT.NOT_SIGNED_IN, `${server.name}: ${r.message}`);
    }
    // The lifetime is the server's own, counted from before the question left: its clock started no earlier.
    const fresh: SignedIn = { token: r.token, origin: r.origin, via: r.via, expiresAt: asked + r.expiresIn * 1000 };
    keepSignIn(store, server.id, fresh, ownTailnet);
    return fresh;
  };

  const saved = deps.reuse === false ? null : usableSignIn(store, server, now(), ownTailnet);
  let current: SignedIn = saved ?? await signInNow();
  /** The saved sign-in is in use and nothing has come back for it yet. */
  let untried = saved !== null;
  const onSaved = (): boolean => saved !== null && current === saved;
  /** The one fall-back to a real sign-in. Everything that needs it shares it, so it can only happen once. */
  let renewal: Promise<void> | null = null;
  const renew = (): Promise<void> => (renewal ??= signInNow().then((fresh) => { current = fresh; }));

  const authFor = (s: SignedIn): ApiAuth => ({ origin: s.origin, bearer: s.token, clientId: server.clientId, label });
  const ask = (s: SignedIn, f: FetchLike, ...call: Parameters<Requester>): Promise<ApiAnswer> => createRequester({ fetch: f }, authFor(s))(...call);

  // A server added before HTTPS learns its pin from this check (over Tailscale), so it is due until it has one.
  const checkDue = lacksPin(target) || addressCheckDue(store, server.id, now());
  /** The sign-in the check last went out with: one check per sign-in, so one made with a token the server then refused is made again. */
  let checkedWith: SignedIn | null = null;
  const checkAddress = (): void => {
    if (!checkDue || checkedWith === current) return;
    const used = current;
    checkedWith = used;
    // Like the desktop: keep the Tailscale address and the TLS pin current, but only on the server's proof.
    inBackground(fetchPaths({ ...rd, tlsFingerprint: pin }, used.origin, used.token, creds).then((paths) => {
      try {
        store.writeAddressCheck(server.id, now());
      } catch { /* asked again next time */ }
      const tailnetMoved = !!paths && paths.port === server.port && paths.tailnet !== (server.addresses?.tailnet ?? null);
      const pinLearnt = !!paths?.tlsFingerprint && paths.tlsFingerprint !== pin;
      if (paths && (tailnetMoved || pinLearnt)) {
        try {
          deps.store.updateServer({
            ...server,
            ...(tailnetMoved ? { addresses: { lan: server.addresses?.lan ?? null, public: server.addresses?.public ?? null, tailnet: paths.tailnet } } : {}),
            ...(pinLearnt ? { tlsFingerprint: paths.tlsFingerprint } : {}),
          });
          // More addresses may be used from now on: the next command looks for the nearest instead of reusing this one.
          if (pinLearnt) dropSignIn(store, server.id);
        } catch { /* a refresh is best effort */ }
      }
    }));
  };

  const request: Requester = async (method, path, body) => {
    const used = current;
    const fromDisk = onSaved();
    // A saved sign-in's first call is its trial. Only a GET can be one: a write is never sent twice on a guess.
    const trial = fromDisk && untried && method === 'GET';
    let began = false;
    let answer: ApiAnswer | null = null;
    // The command's own request is on its way before the address check is: beside it, never ahead.
    const asked = ask(used, trial ? withinTryBudget(fetchFor(used), () => { began = true; }) : fetchFor(used), method, path, body);
    checkAddress();
    try {
      answer = await asked;
    } catch (err) {
      // Silence from a saved address that has yet to work may only mean another network. Anything else is a lost connection.
      if (!trial || began) throw err;
    }
    if (answer) {
      // The sign-in this call went out with is refused: forget it, unless a newer one has already taken its place.
      if (answer.status === 401 && used === current) dropSignIn(store, server.id);
      const good = answer.status !== 401 && (!trial || (answer.status === 200 && isAascAnswer(answer.data)));
      if (good && fromDisk) untried = false;
      // A sign-in made in this command is reported as it always was, whatever it says.
      if (good || !fromDisk) return answer;
    }
    await renew();
    const repeated = ask(current, fetchFor(current), method, path, body);
    checkAddress();
    const again = await repeated;
    if (again.status === 401) dropSignIn(store, server.id);
    return again;
  };

  const retry = async (why: SocketFailure): Promise<boolean> => {
    const fromDisk = onSaved();
    if (why === 'refused') dropSignIn(store, server.id);
    // Silence only counts against a saved sign-in that has yet to work.
    if (!fromDisk || (why === 'no-answer' && !untried)) return false;
    await renew();
    return true;
  };

  return {
    server,
    get auth() { return authFor(current); },
    get via() { return current.via; },
    get pin() { return pinFor(current.origin); },
    request: guarded(request, server, false),
    retry,
    checkAddress,
    close: () => {},
  };
}

/**
 * Run `attempt`, which opens a socket with the connection's sign-in. When it fails for that
 * sign-in and the connection can replace a saved one, run it once more: never a third time.
 */
export async function withSignInRetry<T>(
  conn: Connection, attempt: () => Promise<T>, failure: (result: T) => SocketFailure | null,
): Promise<T> {
  const first = await attempt();
  const why = failure(first);
  if (!why || !(await conn.retry(why))) return first;
  const second = await attempt();
  // Refused though fresh: the connection is told (it keeps nothing), and the caller reports it.
  if (failure(second) === 'refused') await conn.retry('refused');
  return second;
}

async function connectSsh(server: ServerRecord, deps: ConnectDeps): Promise<Connection> {
  const target = server.sshTarget ? parseSshTarget(server.sshTarget) : null;
  if (!target) throw new CliError(EXIT.USAGE, `${server.name}’s SSH target isn’t valid. Remove it and add it again.`);
  try {
    const token = await readOwnerToken(target, { spawn: deps.spawn, remoteDataDir: server.remoteDataDir });
    const tunnel = await openTunnel(target, { remotePort: server.port, spawn: deps.spawn, transport: deps.transport });
    const socketPath = tunnel.socketPath;
    const auth: ApiAuth = {
      origin: socketPath ? 'http://localhost' : `http://127.0.0.1:${tunnel.port}`,
      bearer: token, clientId: server.clientId, label: clientLabel(),
    };
    const fetchVia = deps.fetch ?? (socketPath ? unixSocketFetch(socketPath) : defaultFetch);
    return {
      server, auth, via: 'ssh', socketPath,
      request: guarded(createRequester({ fetch: fetchVia }, auth), server, true),
      // The owner token is read afresh on every connect: there is no saved sign-in to replace,
      // and the tunnel reaches the server's loopback, so there is no address to keep current.
      retry: async () => false,
      checkAddress: () => {},
      close: () => tunnel.close(),
    };
  } catch (err) {
    if (err instanceof CliError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError(EXIT.SSH, message);
  }
}

export function connect(server: ServerRecord, deps: ConnectDeps): Promise<Connection> {
  return server.mode === 'ssh' ? connectSsh(server, deps) : connectPaired(server, deps);
}
