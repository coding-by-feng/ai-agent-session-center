import { hostedOriginAllowed } from './hostedConfig.js';
// authManager.ts — Password authentication with scrypt hashing and token sessions
import { scryptSync, randomBytes, timingSafeEqual } from 'crypto';
import { config } from './serverConfig.js';
import { isLocalRequest, PROXIED_KEY_PREFIX, type LocalityRequest } from './requestLocality.js';
import { isOwnerToken } from './ownerToken.js';
import { getHostedConfig } from './hostedConfig.js';
import { authorizeHosted, currentHostedOwner, type HostedIdentity } from './hostedAuthority.js';
import log from './logger.js';
import { setPasswordCommand } from './edition.js';
import type { IncomingMessage } from 'http';
import type { Request, Response, NextFunction } from 'express';

const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const SCRYPT_KEYLEN = 64;

// ---------------------------------------------------------------------------
// Login rate limiting: 5 wrong passwords per address, then a 15-minute block
// that starts at the 5th (Oct 28 2026; it used to run from the first, so a
// block could last a minute). Pairing codes share these buckets.
// ---------------------------------------------------------------------------
export const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // wrong passwords older than this are forgotten
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

interface LoginAttemptBucket {
  count: number;
  windowStart: number;
  /** Epoch ms the block ends; null while under the limit. */
  lockedUntil: number | null;
}

export interface LoginAttemptResult {
  /** Wrong passwords this address may still send before it is blocked. */
  attemptsLeft: number;
  /** Seconds the block lasts; 0 when this attempt did not block. */
  lockedFor: number;
}

const loginAttempts = new Map<string, LoginAttemptBucket>();

/**
 * How many buckets loginAttempts keeps. Each wrong password from a new address adds one; past the
 * cap the oldest unlocked bucket goes first, so a flood can't push a locked one out.
 */
export const MAX_LOGIN_BUCKETS = 10_000;

/**
 * Every bucket keyed by a trusted proxy's X-Forwarded-For entry (requestLocality.ts) together:
 * 30 failures in 15 minutes lock all of them, i.e. the remote-only listener's logins and sign-ins,
 * for 15 minutes. A client behind the proxy that rotates addresses gets 30 tries, not unlimited.
 */
const PROXIED_MAX_FAILURES = 30;
let proxiedFailures: number[] = [];
let proxiedLockedUntil = 0;

const isProxied = (key: string): boolean => key.startsWith(PROXIED_KEY_PREFIX);

function proxiedLockSeconds(now: number): number {
  return proxiedLockedUntil > now ? Math.ceil((proxiedLockedUntil - now) / 1000) : 0;
}

/** Count one proxied failure; true when it locks the proxied buckets. */
function recordProxiedFailure(now: number): boolean {
  proxiedFailures = [...proxiedFailures.filter((t) => now - t <= LOGIN_WINDOW_MS), now];
  if (proxiedFailures.length < PROXIED_MAX_FAILURES) return false;
  proxiedLockedUntil = now + LOGIN_LOCKOUT_MS;
  proxiedFailures = [];
  return true;
}

/** Make room for one more bucket: drop the oldest expired or unlocked one (Map order is insertion order). */
function makeRoomForBucket(now: number): void {
  if (loginAttempts.size < MAX_LOGIN_BUCKETS) return;
  for (const [key, bucket] of loginAttempts) {
    if (bucket.lockedUntil === null || bucketExpired(bucket, now)) {
      loginAttempts.delete(key);
      return;
    }
  }
  // Every bucket is locked: the oldest lock goes.
  const oldest = loginAttempts.keys().next();
  if (!oldest.done) loginAttempts.delete(oldest.value);
}

/** Test-only: how many buckets are kept. */
export function _loginBucketCount(): number {
  return loginAttempts.size;
}

function bucketExpired(bucket: LoginAttemptBucket, now: number): boolean {
  return bucket.lockedUntil !== null
    ? now >= bucket.lockedUntil
    : now - bucket.windowStart > LOGIN_WINDOW_MS;
}

/**
 * Check if a login IP is blocked. Returns remaining seconds if locked out, 0 otherwise.
 */
export function checkLoginRateLimit(ip: string): number {
  const now = Date.now();
  const shared = isProxied(ip) ? proxiedLockSeconds(now) : 0;
  const bucket = loginAttempts.get(ip);
  if (!bucket || bucket.lockedUntil === null || bucketExpired(bucket, now)) return shared;
  return Math.max(shared, Math.ceil((bucket.lockedUntil - now) / 1000));
}

/**
 * Record a failed login attempt for an IP. A try during a block never extends it.
 */
export function recordLoginAttempt(ip: string): LoginAttemptResult {
  const now = Date.now();
  if (isProxied(ip)) {
    const shared = proxiedLockSeconds(now);
    if (shared > 0) return { attemptsLeft: 0, lockedFor: shared };
    if (recordProxiedFailure(now)) return { attemptsLeft: 0, lockedFor: LOGIN_LOCKOUT_MS / 1000 };
  }
  const prev = loginAttempts.get(ip);
  if (!prev) makeRoomForBucket(now);
  if (prev && prev.lockedUntil !== null && !bucketExpired(prev, now)) {
    return { attemptsLeft: 0, lockedFor: Math.ceil((prev.lockedUntil - now) / 1000) };
  }
  const fresh = !prev || bucketExpired(prev, now);
  const count = fresh ? 1 : prev.count + 1;
  const windowStart = fresh ? now : prev.windowStart;
  if (count >= LOGIN_MAX_ATTEMPTS) {
    loginAttempts.set(ip, { count, windowStart, lockedUntil: now + LOGIN_LOCKOUT_MS });
    return { attemptsLeft: 0, lockedFor: LOGIN_LOCKOUT_MS / 1000 };
  }
  loginAttempts.set(ip, { count, windowStart, lockedUntil: null });
  return { attemptsLeft: LOGIN_MAX_ATTEMPTS - count, lockedFor: 0 };
}

/** The 429 sentence for a block with `seconds` left, in whole minutes. */
export function loginLockedMessage(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

/**
 * Clear login attempts for an IP (called on successful login).
 */
export function clearLoginAttempts(ip: string): void {
  loginAttempts.delete(ip);
}

// ---------------------------------------------------------------------------
// Password complexity validation
// ---------------------------------------------------------------------------

export interface PasswordValidation {
  valid: boolean;
  errors: string[];
}

/**
 * Validate password complexity. Requirements:
 * - At least 8 characters
 * - At least 1 uppercase letter
 * - At least 1 lowercase letter
 * - At least 1 digit
 * - At least 1 special character
 */
export function validatePasswordComplexity(password: string): PasswordValidation {
  const errors: string[] = [];
  if (password.length < 8) errors.push('at least 8 characters');
  if (!/[A-Z]/.test(password)) errors.push('at least 1 uppercase letter');
  if (!/[a-z]/.test(password)) errors.push('at least 1 lowercase letter');
  if (!/[0-9]/.test(password)) errors.push('at least 1 digit');
  if (!/[^A-Za-z0-9]/.test(password)) errors.push('at least 1 special character');
  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Token store
// ---------------------------------------------------------------------------

// In-memory token store: Map<token, { createdAt, lineage, deviceId? }>.
// `lineage` survives refresh: a login and every token rotated from it share one,
// so a remote device id can be tied to the sign-in that first used it
// (clientBinding.ts, AASC-27) without breaking at the hourly refresh.
// `deviceId` is set for sessions a paired phone obtained (server/mobile), so
// revoking the phone can end every session it holds (`revokeTokensForDevice`).
// `computerId` is set instead for a paired computer (another AASC desktop, Oct 28
// 2026): it signs in with a device key like a phone, but its session is a password
// session's in every other respect (no phone allow-list, no phone-only limits), so
// it never carries `deviceId`; revoking it ends its sessions all the same.
// `chain` (Dec 19 2026) is one sign-in and its refreshes, narrower than `lineage` (a phone's sign-ins all share
// one): a live socket holds its chain (`holdToken`), so the per-device cap drops other sign-ins first.
type TokenEntry = { createdAt: number; lineage: string; chain: string; deviceId?: string; computerId?: string; hosted?: HostedIdentity; hostedExpiresAt?: number; hostedLaunchId?: string };
const tokens = new Map<string, TokenEntry>();
/** Live sockets per sign-in chain. */
const heldChains = new Map<string, number>();

/**
 * Hash a plaintext password with a random salt.
 * @returns "salt:hash" (both hex-encoded)
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verify a plaintext password against a stored "salt:hash" string.
 * Uses timing-safe comparison to prevent timing attacks.
 */
export function verifyPassword(password: string, stored: string): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt, storedHash] = stored.split(':');
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  if (derived.length !== storedHash.length) return false;
  return timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(storedHash, 'hex'));
}

/**
 * Create a new auth token with 1h TTL.
 */
/** Live sessions one paired phone may hold (app + extensions); older ones are dropped. */
const MAX_SESSIONS_PER_DEVICE = 4;

/** The lineage every sign-in of this paired phone carries. */
export function deviceLineage(deviceId: string): string {
  return `device:${deviceId}`;
}

export function createToken(deviceId?: string, hosted?: HostedIdentity): string {
  // A paired phone's sign-ins share one lineage: it signs in again after an app reinstall or a
  // lapsed session and keeps its client id, which stays bound to the lineage that first used it
  // (clientBinding.ts). A fresh lineage per sign-in locked the phone out of its own id for up to
  // an hour. Another phone still can't borrow it: its lineage names a different device.
  const token = issueToken(deviceId ? deviceLineage(deviceId) : randomBytes(16).toString('hex'), deviceId);
  if (hosted) tokens.get(token)!.hosted = hosted;
  return token;
}

/**
 * A paired computer's session (Oct 28 2026): its own lineage, like a phone's, and no
 * `deviceId`, so every phone rule (phoneProfile, the phone's terminal limits, phone
 * push confirms) leaves it alone and it reaches what a password sign-in reaches.
 */
export function createComputerToken(computerId: string, hosted?: HostedIdentity): string {
  const token = issueToken(`computer:${computerId}`, undefined, computerId);
  if (hosted) tokens.get(token)!.hosted = hosted;
  return token;
}

/** Hosted customer identity survives new iframe sessions and token rotation. Never a local identity. */
export function createHostedToken(orderId: string, principalHash: string, authority?: HostedIdentity, launchId?: string): string {
  const token = issueToken(`hosted:${orderId}:${principalHash}`);
  tokens.get(token)!.hostedExpiresAt = Date.now() + TOKEN_TTL_MS;
  if (launchId) tokens.get(token)!.hostedLaunchId = launchId;
  if (authority) tokens.get(token)!.hosted = authority;
  return token;
}
/** Per-launch revocation remains narrower than the shared principal/client lineage. */
export function getTokenHostedLaunchId(token: string | null): string | null {
  return token && validateToken(token) ? tokens.get(token)?.hostedLaunchId ?? null : null;
}
export function revokeHostedLaunch(orderId: string, launchId: string): void {
  for (const [token, entry] of tokens) {
    if (entry.lineage.startsWith(`hosted:${orderId}:`) && entry.hostedLaunchId === launchId) tokens.delete(token);
  }
}
export function getTokenHostedIdentity(token: string | null): HostedIdentity | null {
  return token && validateToken(token) ? tokens.get(token)?.hosted ?? null : null;
}

/** An authoritative order claim ends all previous hosted owner sessions. */
export function revokeHostedTokens(orderId: string): void {
  for (const [token, entry] of tokens) if (entry.lineage.startsWith(`hosted:${orderId}:`)) tokens.delete(token);
}

function issueToken(lineage: string, deviceId?: string, computerId?: string, chain = randomBytes(8).toString('hex')): string {
  const token = randomBytes(32).toString('hex');
  const createdAt = Date.now();
  tokens.set(token, deviceId
    ? { createdAt, lineage, chain, deviceId }
    : computerId ? { createdAt, lineage, chain, computerId } : { createdAt, lineage, chain });
  const owner = deviceId ?? computerId;
  if (owner) {
    // Every sign-in mints a session; keep only the newest few per phone so repeated sign-ins can't pile up live
    // tokens. Oldest first (Map order is insertion order), but a token a live socket holds goes last (Dec 19 2026:
    // the phone's background sign-ins pushed out the sign-in of a page it keeps loaded).
    const mine = [...tokens.entries()].filter(([t, e]) => t !== token && (e.deviceId ?? e.computerId) === owner);
    const isHeld = (e: TokenEntry) => (heldChains.get(e.chain) ?? 0) > 0;
    const order = [...mine.filter(([, e]) => !isHeld(e)), ...mine.filter(([, e]) => isHeld(e))];
    for (const [old] of order.slice(0, Math.max(0, mine.length + 1 - MAX_SESSIONS_PER_DEVICE))) tokens.delete(old);
  }
  return token;
}

/**
 * A live socket signed in with `token` (Dec 19 2026): its sign-in, refreshes included, is the last the per-device cap
 * drops. Call the returned function when the socket closes. An unknown token holds nothing.
 */
export function holdToken(token: string | null): () => void {
  const chain = token ? tokens.get(token)?.chain : undefined;
  if (!chain) return () => undefined;
  heldChains.set(chain, (heldChains.get(chain) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (heldChains.get(chain) ?? 1) - 1;
    if (left > 0) heldChains.set(chain, left);
    else heldChains.delete(chain);
  };
}

/** The sign-in a valid token descends from, or null. */
export function getTokenLineage(token: string | null): string | null {
  if (!token || !validateToken(token)) return null;
  return tokens.get(token)?.lineage ?? null;
}

/** Does any valid token of this sign-in still exist? */
export function isLineageAlive(lineage: string): boolean {
  const now = Date.now();
  for (const entry of tokens.values()) {
    if (entry.lineage === lineage && now - entry.createdAt <= TOKEN_TTL_MS && (entry.hostedExpiresAt === undefined || now < entry.hostedExpiresAt)) return true;
  }
  return false;
}

/** The paired device a session token belongs to, or null for a password login. */
export function getTokenDeviceId(token: string | null): string | null {
  if (!token || !validateToken(token)) return null;
  return tokens.get(token)?.deviceId ?? null;
}

/** The paired computer a session token belongs to, or null (Oct 28 2026). */
export function getTokenComputerId(token: string | null): string | null {
  if (!token || !validateToken(token)) return null;
  return tokens.get(token)?.computerId ?? null;
}

let deviceSeen: ((deviceId: string, at: number) => void) | null = null;

/** Who to tell when a paired phone or computer uses its session (deviceAuth.noteSeen). */
export function setDeviceSeenListener(listener: ((deviceId: string, at: number) => void) | null): void {
  deviceSeen = listener;
}

/** A paired device used this computer, at `at`. Never fails the request it came with. */
export function noteDeviceSeen(deviceId: string | null, at = Date.now()): void {
  if (!deviceId || !deviceSeen) return;
  try {
    deviceSeen(deviceId, at);
  } catch (err) {
    log.warn('auth', `Could not note when a device was last seen: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** End every session a paired device (phone or computer) holds. Returns how many tokens were removed. */
export function revokeTokensForDevice(deviceId: string): number {
  let removed = 0;
  for (const [token, entry] of tokens) {
    if (entry.deviceId === deviceId || entry.computerId === deviceId) {
      tokens.delete(token);
      removed++;
    }
  }
  return removed;
}

/**
 * Refresh an existing valid token: revoke the old one, return a new one.
 * Returns null if the old token is invalid/expired.
 */
export function refreshToken(oldToken: string | null, renewHosted = false): string | null {
  if (!oldToken || !validateToken(oldToken)) return null;
  const entry = tokens.get(oldToken);
  const lineage = entry?.lineage ?? randomBytes(16).toString('hex');
  tokens.delete(oldToken);
  const token = issueToken(lineage, entry?.deviceId, entry?.computerId, entry?.chain);
  if (entry?.hosted) tokens.get(token)!.hosted = entry.hosted;
  if (entry?.hostedLaunchId) tokens.get(token)!.hostedLaunchId = entry.hostedLaunchId;
  if (entry?.hostedExpiresAt) tokens.get(token)!.hostedExpiresAt = renewHosted ? Date.now() + TOKEN_TTL_MS : entry.hostedExpiresAt;
  return token;
}

/**
 * Validate a token exists and has not expired.
 * Expired tokens are removed on check.
 */
export function validateToken(token: string | null): boolean {
  if (!token) return false;
  const entry = tokens.get(token);
  if (!entry) return false;
  if (Date.now() - entry.createdAt > TOKEN_TTL_MS || (entry.hostedExpiresAt !== undefined && Date.now() >= entry.hostedExpiresAt)) {
    tokens.delete(token);
    return false;
  }
  return true;
}

/**
 * Get remaining TTL for a token in milliseconds. Returns 0 if invalid/expired.
 */
export function getTokenTTL(token: string | null): number {
  if (!token) return 0;
  const entry = tokens.get(token);
  if (!entry) return 0;
  const remaining = Math.min(TOKEN_TTL_MS - (Date.now() - entry.createdAt), entry.hostedExpiresAt === undefined ? Infinity : entry.hostedExpiresAt - Date.now());
  return remaining > 0 ? remaining : 0;
}

/**
 * Remove a token (logout).
 */
export function removeToken(token: string): void {
  if (token) tokens.delete(token);
}

/**
 * Check if password authentication is enabled.
 */
export function isPasswordEnabled(): boolean {
  return Boolean(config.passwordHash);
}

/**
 * Use a new password hash in this run (Nov 27 2026, POST /api/auth/password). The caller has
 * already written it to server-config.json; every gate reads `isPasswordEnabled()` live.
 */
export function setPasswordHash(hash: string): void {
  config.passwordHash = hash;
}

/**
 * End every password sign-in (a browser's, or a window's that logged in), so a session opened
 * with the old password doesn't outlive a change. Paired phones, paired computers and hosted
 * sessions sign in with their own keys, not the password, and are kept. Returns the lineages
 * removed, so their open sockets can be closed too. `keepLineage` (the sign-in that made the
 * change) is kept, so the window that changed it stays signed in.
 */
export function revokePasswordSessions(keepLineage: string | null = null): string[] {
  const lineages = new Set<string>();
  for (const [token, entry] of tokens) {
    if (entry.deviceId || entry.computerId || entry.hosted) continue;
    if (keepLineage !== null && entry.lineage === keepLineage) continue;
    tokens.delete(token);
    lineages.add(entry.lineage);
  }
  return [...lineages];
}

/**
 * A session token was seen in clear (an old client's plain-HTTP request from the network, refused by plainHttpGate.ts,
 * Dec 24 2026): end it and every token of its sign-in, since whoever read it could have refreshed it over HTTPS.
 * True when something was ended.
 */
export function revokeExposedToken(token: string): boolean {
  if (!token) return false;
  const lineage = tokens.get(token)?.lineage;
  if (lineage === undefined) return false;
  revokeLineages(new Set([lineage]));
  return true;
}

/** End every token of these sign-ins (Dec 18 2026: a removed passkey's sessions). Returns the lineages that had one. */
export function revokeLineages(lineages: ReadonlySet<string>): string[] {
  const ended = new Set<string>();
  for (const [token, entry] of tokens) {
    if (!lineages.has(entry.lineage)) continue;
    tokens.delete(token);
    ended.add(entry.lineage);
  }
  return [...ended];
}

/**
 * Parse the auth_token cookie from a raw Cookie header string.
 */
export function parseCookieToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(/(?:^|;\s*)auth_token=([^;]+)/);
  return match ? match[1] : null;
}

/**
 * Extract token from request: cookie, Authorization header, or query string.
 */
export function extractToken(req: IncomingMessage): string | null {
  // 1. Cookie
  const cookieToken = parseCookieToken(req.headers.cookie);
  if (cookieToken) return cookieToken;
  // 2. Authorization: Bearer <token>
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.slice(7);
  // 3. Query string (?token=xxx) — used by WebSocket
  if (req.url && req.url.includes('token=')) {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      return url.searchParams.get('token');
    } catch { /* ignore parse errors */ }
  }
  return null;
}

/**
 * Who signed this request in, by its `Authorization: Bearer` header ONLY
 * (AASC-52): null without a valid one, `deviceId: null` for a password sign-in,
 * else the paired phone the session belongs to. Unlike authMiddleware it never
 * reads the cookie or `?token=`: a phone's HttpOnly session cookie sits in the
 * shell's WebView next to the dashboard page, so any script there could send it,
 * while only the shell's own native request carries the Bearer header.
 */
export function bearerSession(req: IncomingMessage): { deviceId: string | null; computerId: string | null } | null {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
  return validateToken(token) ? { deviceId: getTokenDeviceId(token), computerId: getTokenComputerId(token) } : null;
}

/**
 * The box's owner (D7, ownerToken.ts): `Authorization: Bearer <owner.token>` on a request
 * isLocalRequest calls local. Checked beside validateToken, not inside it, because validateToken
 * has no request to judge locality by. The same token through the remote-only listener, with a
 * forwarding header, from another address or naming another Host is just a wrong token.
 *
 * Only the Authorization header carries it: a cookie or `?token=` could be planted by a page or
 * end up in a log, and the admin CLI, the one client that holds the file, sends the header.
 * An owner request reaches what a signed-in dashboard on this machine reaches; the local-only gates
 * downstream (isLocalResourceRequest, isSameOriginWrite) still judge it on its own headers.
 */
export function isOwnerRequest(req: LocalityRequest): boolean {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return isOwnerToken(header.slice(7)) && isLocalRequest(req);
}

/**
 * Express middleware: protect routes that require authentication.
 * Checks cookie, Authorization header, and query string.
 * Skips auth check if password is not enabled.
 */
/**
 * Message shown to a remote client that is blocked purely because no password
 * has been configured. Deliberately actionable: a bare "Forbidden" is
 * indistinguishable from a bug at the other end.
 */
/**
 * Names `npm run set-password` (`aasc-server set-password` on a headless
 * server, edition.ts), NOT `npm run setup`: the wizard only writes the folder
 * its own resolver picks, so on an installed desktop it can write a password
 * the app never reads, which looks like the password "not working".
 */
export const REMOTE_REQUIRES_PASSWORD =
  'This dashboard is not reachable from other devices until a password is set. '
  + `Run \`${setPasswordCommand()}\` on the host machine to configure one.`;

/**
 * True when this request did NOT come from the machine running the server.
 *
 * Delegates to `isLocalRequest` (requestLocality.ts), the one rule every gate
 * shares: loopback peer, main listener, and no proxy forwarding headers. A
 * tunnel on this machine connects from 127.0.0.1, so the address alone would
 * hand every tunnel visitor password-free access. An empty address is REMOTE.
 */
function isRemoteRequest(req: Request): boolean {
  return !isLocalRequest(req);
}

/**
 * Gate every `/api` route.
 *
 * Two dimensions, not one. Previously this opened with
 * `if (!isPasswordEnabled()) next()`, so an install with no `passwordHash` —
 * the default — served **everything** to anyone who could reach the port:
 * every session's content, PTY write, and kill. The server binds `0.0.0.0`,
 * printed a "SECURITY: ... DANGEROUS" warning at startup, and then served the
 * requests anyway.
 *
 *   loopback + no password  → ALLOW  (the desktop app and a local browser tab;
 *                                     unchanged, and what keeps the normal
 *                                     workflow password-free)
 *   loopback + password     → validate token
 *   REMOTE   + no password  → 403, refuse. The new branch.
 *   REMOTE   + password     → validate token
 *
 * 403 rather than 401 for the no-password case on purpose: 401 invites a login
 * prompt, and there is no credential that would work — nothing has been
 * configured to log in *with*.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const hosted = getHostedConfig();
  if (hosted) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !hostedOriginAllowed(hosted, req.headers.origin)) {
      res.status(403).json({ error: 'Same origin required' }); return;
    }
    const token = extractToken(req);
    if (!validateToken(token) || !(getTokenLineage(token)?.startsWith(`hosted:${hosted.orderId}:`) || getTokenDeviceId(token) || (getTokenComputerId(token) && getTokenHostedIdentity(token)))) {
      res.status(401).json({ error: 'Open this order on xclaude.dev to connect.' }); return;
    }
    const identity = getTokenHostedIdentity(token) ?? (getTokenDeviceId(token) ? currentHostedOwner(hosted) : null);
    void authorizeHosted(hosted, identity).then((allowed) => {
      if (allowed && validateToken(token)) { noteDeviceSeen(getTokenDeviceId(token) ?? getTokenComputerId(token)); next(); }
      else { removeToken(token ?? ''); res.status(401).json({ error: 'Order access is no longer authorized. Open xclaude.dev.' }); }
    });
    return;
  }
  if (!isPasswordEnabled()) {
    if (isRemoteRequest(req)) {
      log.warn('auth', `Blocked remote request (no password configured): ${req.method} ${req.originalUrl} from ${req.ip || req.socket?.remoteAddress}`);
      res.status(403).json({ error: REMOTE_REQUIRES_PASSWORD, code: 'REMOTE_PASSWORD_REQUIRED' });
      return;
    }
    next();
    return;
  }
  const token = extractToken(req);
  if (validateToken(token) || isOwnerRequest(req)) {
    noteDeviceSeen(getTokenDeviceId(token) ?? getTokenComputerId(token));
    next();
    return;
  }
  log.debug('auth', `Unauthorized request: ${req.method} ${req.originalUrl}`);
  res.status(401).json({ error: 'Unauthorized' });
}

/**
 * Express middleware: restrict access to localhost/loopback only.
 * Used to protect hook endpoints from external access.
 */
export function localhostOnlyMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Same rule as every other gate (it used to carry its own inline loopback
  // compare). The hook script posts directly to localhost and never sends
  // forwarding headers; a request relayed by a tunnel does.
  if (isLocalRequest(req)) {
    next();
    return;
  }
  log.debug('auth', `Blocked non-localhost hook request from ${req.ip || req.socket?.remoteAddress || 'unknown'}`);
  res.status(403).json({ error: 'Hook endpoint restricted to localhost' });
}

/**
 * Periodic cleanup of expired tokens (runs every 15 minutes for 1h tokens).
 */
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

export function startTokenCleanup(): void {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [token, entry] of tokens) {
      if (now - entry.createdAt > TOKEN_TTL_MS || (entry.hostedExpiresAt !== undefined && now >= entry.hostedExpiresAt)) {
        tokens.delete(token);
      }
    }
    // Also clean up expired login attempt buckets
    for (const [ip, bucket] of loginAttempts) {
      if (bucketExpired(bucket, now)) {
        loginAttempts.delete(ip);
      }
    }
  }, 15 * 60 * 1000); // every 15 minutes
}

export function stopTokenCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

/** Export token TTL for use in cookie Max-Age */
export const TOKEN_TTL_SECONDS = TOKEN_TTL_MS / 1000;
