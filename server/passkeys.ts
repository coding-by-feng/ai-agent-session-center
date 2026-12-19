/**
 * @module passkeys
 * Fingerprint / face sign-in for the dashboard (Dec 18 2026): WebAuthn passkeys beside the password.
 *
 * A browser on a laptop, iPad or phone signs in with the device's own unlock (Touch ID, Face ID,
 * Windows Hello, an Android fingerprint). The server keeps only each passkey's public key; the
 * browser proves it holds the private key by signing a one-use challenge, and a good signature gets
 * the same session cookie a password does (`createToken`). Wrong answers count toward the same
 * 5-try lockout as wrong passwords.
 *
 * The password stays the root:
 * - A passkey can be added only by a password sign-in made in the last 10 minutes (the lineage
 *   `notePasswordSignIn` recorded), never by a phone, a paired computer, a hosted box or another passkey.
 * - Each passkey records the password it was added under (`epoch`, a hash of the password hash). Any
 *   password change, from the devices panel or `npm run set-password`, makes every older passkey
 *   inert, as it unpairs phones and computers.
 * - Listing and removing passkeys is this computer's (`isLocalRequest`), like setting the password.
 *
 * WebAuthn needs a secure context and a domain: `https://<name>` (Tailscale's *.ts.net, a real
 * domain) or `http://localhost`. On `http://<LAN IP>` the browser has no `navigator.credentials`
 * for this, so the routes answer UNSUPPORTED and the login screen hides the button.
 *
 * Passkeys live in `<data dir>/passkeys.json` (0600, atomic writes), not SQLite: a handful of rows.
 */
import { createHash, randomBytes } from 'crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { isIP } from 'net';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransport, RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  checkLoginRateLimit,
  clearLoginAttempts,
  createToken,
  extractToken,
  getTokenComputerId,
  getTokenDeviceId,
  getTokenHostedIdentity,
  getTokenLineage,
  isPasswordEnabled,
  loginLockedMessage,
  recordLoginAttempt,
  revokeLineages,
  TOKEN_TTL_SECONDS,
  validateToken,
} from './authManager.js';
import { config } from './serverConfig.js';
import log from './logger.js';

export const PASSKEYS_FILE = 'passkeys.json';
/** How long a challenge may be answered. */
export const CHALLENGE_TTL_MS = 2 * 60_000;
/** How recent the password sign-in must be to add a passkey. */
export const ADD_WINDOW_MS = 10 * 60_000;
export const MAX_PASSKEYS = 50;
const MAX_CHALLENGES = 500;
const MAX_FRESH_SIGN_INS = 500;
const MAX_LABEL = 60;
/** Open sign-in challenges one client may hold: a flood from one address can't push out everyone else's. */
const MAX_CHALLENGES_PER_CLIENT = 5;
/** Sign-in sessions remembered per passkey, so removing it ends them. */
const MAX_LINEAGES_PER_PASSKEY = 20;
/** One user: the dashboard. The browser keeps one passkey per site under this handle. */
const USER_ID = new TextEncoder().encode('aasc-dashboard');

export interface StoredPasskey {
  /** base64url credential id. */
  id: string;
  /** base64url COSE public key. */
  publicKey: string;
  counter: number;
  transports?: string[];
  /** The host it belongs to (WebAuthn's RP ID). */
  rpId: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** The password it was added under (`passwordEpoch`). */
  epoch: string;
}

/** What the devices panel lists. */
export interface PasskeySummary {
  id: string;
  label: string;
  rpId: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** A hash of the current password hash: changes whenever the password does. Empty without a password. */
export function passwordEpoch(hash: string | null | undefined = config.passwordHash): string {
  return hash ? createHash('sha256').update(`aasc-passkey:${hash}`).digest('hex').slice(0, 24) : '';
}

// ---------------------------------------------------------------------------
// Where a request can use a passkey
// ---------------------------------------------------------------------------

export interface PasskeySite {
  rpId: string;
  origin: string;
}

/** The Host header's name, lowercased, without port or IPv6 brackets. */
function hostName(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') > 0 ? h.indexOf(']') : undefined);
  const colon = h.lastIndexOf(':');
  return colon > 0 && h.indexOf(':') === colon ? h.slice(0, colon) : h;
}

/**
 * The passkey site for this request, or null where a browser can't use one: an IP address (no RP ID),
 * or plain HTTP anywhere but localhost (no secure context).
 */
export function passkeySiteOf(req: Pick<Request, 'headers' | 'secure'>): PasskeySite | null {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
  if (!host || !/^[a-z0-9.:[\]-]+$/.test(host)) return null;
  const name = hostName(host);
  if (!name || isIP(name) || name.endsWith('.')) return null;
  const https = req.secure || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
  if (https) return { rpId: name, origin: `https://${host}` };
  if (name === 'localhost') return { rpId: name, origin: `http://${host}` };
  return null;
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

const storedSchema = z.object({
  id: z.string().min(1).max(1024),
  publicKey: z.string().min(1).max(4096),
  counter: z.number().int().min(0),
  transports: z.array(z.string().max(32)).max(10).optional(),
  rpId: z.string().min(1).max(253),
  label: z.string().max(MAX_LABEL),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  epoch: z.string(),
});

export interface PasskeyStore {
  /** Passkeys still in force (added under the current password). */
  all(): StoredPasskey[];
  forSite(rpId: string): StoredPasskey[];
  get(id: string): StoredPasskey | null;
  add(passkey: StoredPasskey): void;
  update(id: string, patch: Partial<Pick<StoredPasskey, 'counter' | 'lastUsedAt'>>): void;
  remove(id: string): boolean;
}

export function createPasskeyStore(path: string): PasskeyStore {
  let rows: StoredPasskey[] = load();

  function load(): StoredPasskey[] {
    if (!existsSync(path)) return [];
    try {
      const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
      const list = Array.isArray((raw as { passkeys?: unknown })?.passkeys) ? (raw as { passkeys: unknown[] }).passkeys : [];
      return list.flatMap((row) => {
        const parsed = storedSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
    } catch (err) {
      log.warn('auth', `Could not read ${PASSKEYS_FILE}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  function save(next: StoredPasskey[]): void {
    const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ passkeys: next }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
    try { chmodSync(path, 0o600); } catch { /* best effort */ }
    rows = next;
  }

  const live = (): StoredPasskey[] => {
    const epoch = passwordEpoch();
    return epoch ? rows.filter((p) => p.epoch === epoch) : [];
  };

  return {
    all: live,
    forSite: (rpId) => live().filter((p) => p.rpId === rpId),
    get: (id) => live().find((p) => p.id === id) ?? null,
    add(passkey) {
      // Passkeys from an older password are dropped on the first write after the change.
      const kept = live().filter((p) => p.id !== passkey.id);
      if (kept.length >= MAX_PASSKEYS) throw new Error(`At most ${MAX_PASSKEYS} passkeys.`);
      save([...kept, passkey]);
    },
    update(id, patch) {
      save(rows.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    },
    remove(id) {
      if (!rows.some((p) => p.id === id)) return false;
      save(rows.filter((p) => p.id !== id));
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// One-use challenges and recent password sign-ins
// ---------------------------------------------------------------------------

interface Challenge {
  kind: 'login' | 'add';
  site: PasskeySite;
  /** The rate-limit address that asked for it. */
  client: string;
  lineage?: string;
  expires: number;
}

/** Newest-last Map with a cap: past it, the oldest entry goes. */
function capSet<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** The challenge a browser answered, read from its clientDataJSON; null when unreadable. */
function answeredChallenge(clientDataJSON: string): string | null {
  try {
    const data = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown };
    return typeof data.challenge === 'string' && data.challenge.length <= 256 ? data.challenge : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Routes: /api/auth/passkey
// ---------------------------------------------------------------------------

const credentialSchema = z.object({
  id: z.string().min(1).max(1024),
  rawId: z.string().min(1).max(1024),
  type: z.literal('public-key'),
  response: z.object({ clientDataJSON: z.string().min(1).max(8192) }).passthrough(),
}).passthrough();

const verifySchema = z.object({ credential: credentialSchema }).strict();
const addVerifySchema = z.object({ credential: credentialSchema, label: z.string().max(MAX_LABEL).optional() }).strict();

export interface PasskeyRouteDeps {
  store: PasskeyStore;
  isHosted: () => boolean;
  /** This computer (`isLocalRequest`): the only caller that may list or remove passkeys, or use a `localhost` one. */
  isLocal: (req: Request) => boolean;
  /** The login limiter's key (`rateLimitAddress`). */
  clientIp: (req: Request) => string;
  /** Recent password sign-ins (`createPasskeyFreshness`). */
  freshness: PasskeyFreshness;
  /** Close the open sockets of sessions a removed passkey ended. */
  onSessionsEnded?: (lineages: string[]) => void;
  now?: () => number;
}

export interface PasskeyFreshness {
  /** A password sign-in just made this lineage. */
  note(lineage: string | null): void;
  /** Was this lineage signed in with the password within ADD_WINDOW_MS? */
  isFresh(lineage: string | null): boolean;
}

export function createPasskeyFreshness(now: () => number = Date.now): PasskeyFreshness {
  const signIns = new Map<string, number>();
  return {
    note(lineage) {
      if (lineage) capSet(signIns, lineage, now(), MAX_FRESH_SIGN_INS);
    },
    isFresh(lineage) {
      const at = lineage ? signIns.get(lineage) : undefined;
      return at !== undefined && now() - at <= ADD_WINDOW_MS;
    },
  };
}

function fail(res: Response, status: number, error: string, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ success: false, error, ...extra });
}

function isSameOrigin(req: Request): boolean {
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
  return site === '' || site === 'same-origin';
}

function sessionCookie(req: Request, token: string): string {
  const secure = req.secure || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
  return `auth_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TOKEN_TTL_SECONDS}${secure ? '; Secure' : ''}`;
}

const summary = (p: StoredPasskey): PasskeySummary => ({ id: p.id, label: p.label, rpId: p.rpId, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt });

/** For /api/auth/status: does this browser's site have a passkey to offer? */
export function passkeyStatus(store: PasskeyStore, req: Request): { passkeys: boolean } {
  const site = passkeySiteOf(req);
  return { passkeys: Boolean(site && isPasswordEnabled() && store.forSite(site.rpId).length > 0) };
}

export function createPasskeyRouter(deps: PasskeyRouteDeps): Router {
  const router = Router();
  const now = deps.now ?? Date.now;
  const challenges = new Map<string, Challenge>();
  /** Which sign-ins each passkey opened, so removing it ends them. */
  const openedBy = new Map<string, Set<string>>();

  /** Keep a new challenge: expired ones go, and one client holds at most MAX_CHALLENGES_PER_CLIENT. */
  function keepChallenge(value: string, entry: Challenge): void {
    const t = now();
    const mine: string[] = [];
    for (const [key, c] of challenges) {
      if (c.expires < t) challenges.delete(key);
      else if (c.client === entry.client) mine.push(key);
    }
    for (const key of mine.slice(0, Math.max(0, mine.length - MAX_CHALLENGES_PER_CLIENT + 1))) challenges.delete(key);
    capSet(challenges, value, entry, MAX_CHALLENGES);
  }

  /** Take a challenge once; null when unknown, expired, of another kind or for another site. */
  function takeChallenge(value: string | null, kind: Challenge['kind'], site: PasskeySite): Challenge | null {
    if (!value) return null;
    const entry = challenges.get(value);
    challenges.delete(value);
    if (!entry || entry.kind !== kind || entry.expires < now()) return null;
    return entry.site.rpId === site.rpId && entry.site.origin === site.origin ? entry : null;
  }

  /** The common gate of every route. Returns the site, or answers and returns null. */
  function gate(req: Request, res: Response): PasskeySite | null {
    res.set('Cache-Control', 'no-store');
    if (deps.isHosted()) { fail(res, 403, 'This box’s access comes from its order.'); return null; }
    if (!isSameOrigin(req)) { fail(res, 403, 'Same-origin request required'); return null; }
    if (!isPasswordEnabled()) { fail(res, 409, 'Set a dashboard password first.', { code: 'NO_PASSWORD' }); return null; }
    const site = passkeySiteOf(req);
    if (!site) { fail(res, 400, 'Passkeys need https and a name, not an IP address.', { code: 'UNSUPPORTED' }); return null; }
    // A `localhost` passkey is this computer's: through a tunnel any local page on the other machine could ask for it.
    if (site.rpId === 'localhost' && !deps.isLocal(req)) { fail(res, 400, 'Passkeys need https and a name, not an IP address.', { code: 'UNSUPPORTED' }); return null; }
    return site;
  }

  /** Locked out? Answers 429 and returns true. */
  function locked(req: Request, res: Response): boolean {
    const seconds = checkLoginRateLimit(deps.clientIp(req));
    if (seconds <= 0) return false;
    res.setHeader('Retry-After', String(seconds));
    fail(res, 429, loginLockedMessage(seconds), { retryAfter: seconds });
    return true;
  }

  /** A wrong answer: counts toward the lockout. */
  function wrong(req: Request, res: Response, why: string): void {
    const ip = deps.clientIp(req);
    const { attemptsLeft, lockedFor } = recordLoginAttempt(ip);
    log.warn('auth', `Failed passkey sign-in from IP ${ip}: ${why}`);
    if (lockedFor > 0) {
      res.setHeader('Retry-After', String(lockedFor));
      fail(res, 429, loginLockedMessage(lockedFor), { retryAfter: lockedFor });
      return;
    }
    fail(res, 401, 'That passkey wasn’t accepted. Sign in with the password.', { attemptsLeft });
  }

  router.post('/login/options', async (req, res) => {
    const site = gate(req, res);
    if (!site || locked(req, res)) return;
    const mine = deps.store.forSite(site.rpId);
    if (mine.length === 0) return fail(res, 404, 'No passkey for this address yet.', { code: 'NONE' });
    const options = await generateAuthenticationOptions({
      rpID: site.rpId,
      userVerification: 'required',
      allowCredentials: mine.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransport[] | undefined })),
    });
    keepChallenge(options.challenge, { kind: 'login', site, client: deps.clientIp(req), expires: now() + CHALLENGE_TTL_MS });
    res.json({ success: true, options });
  });

  router.post('/login/verify', async (req, res) => {
    const site = gate(req, res);
    if (!site || locked(req, res)) return;
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'Send the passkey’s answer.');
    const answer = parsed.data.credential as unknown as AuthenticationResponseJSON;
    const challengeValue = answeredChallenge(answer.response.clientDataJSON);
    // Not a wrong answer: a slow prompt or a pushed-out challenge must not cost a try.
    if (!takeChallenge(challengeValue, 'login', site) || !challengeValue) return fail(res, 400, 'That took too long. Try again.', { code: 'EXPIRED' });
    const passkey = deps.store.get(answer.id);
    if (!passkey || passkey.rpId !== site.rpId) return wrong(req, res, 'unknown passkey');
    try {
      const result = await verifyAuthenticationResponse({
        response: answer,
        expectedChallenge: challengeValue,
        expectedOrigin: site.origin,
        expectedRPID: site.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.id,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter,
          transports: passkey.transports as AuthenticatorTransport[] | undefined,
        },
      });
      if (!result.verified) return wrong(req, res, 'signature not verified');
      deps.store.update(passkey.id, { counter: result.authenticationInfo.newCounter, lastUsedAt: now() });
    } catch (err) {
      return wrong(req, res, err instanceof Error ? err.message : String(err));
    }
    const ip = deps.clientIp(req);
    clearLoginAttempts(ip);
    log.warn('auth', `Successful passkey sign-in (${passkey.label || 'unnamed'}) from IP ${ip}`);
    const token = createToken();
    const lineage = getTokenLineage(token);
    if (lineage) {
      const opened = openedBy.get(passkey.id) ?? new Set<string>();
      opened.add(lineage);
      while (opened.size > MAX_LINEAGES_PER_PASSKEY) opened.delete(opened.values().next().value as string);
      openedBy.set(passkey.id, opened);
    }
    res.setHeader('Set-Cookie', sessionCookie(req, token));
    res.json({ success: true, expiresIn: TOKEN_TTL_SECONDS });
  });

  /** A password sign-in made in the last 10 minutes, or null (and answered). */
  function freshPasswordSession(req: Request, res: Response): string | null {
    const token = extractToken(req);
    if (!validateToken(token)) { fail(res, 401, 'Sign in first.'); return null; }
    if (getTokenDeviceId(token) || getTokenComputerId(token) || getTokenHostedIdentity(token)) {
      fail(res, 403, 'Only a password sign-in can add a passkey.'); return null;
    }
    const lineage = getTokenLineage(token);
    if (!deps.freshness.isFresh(lineage)) {
      fail(res, 403, 'Sign in with the password again to add a passkey.', { code: 'NOT_FRESH' }); return null;
    }
    return lineage;
  }

  router.post('/add/options', async (req, res) => {
    const site = gate(req, res);
    if (!site) return;
    const lineage = freshPasswordSession(req, res);
    if (!lineage) return;
    const options = await generateRegistrationOptions({
      rpName: 'AI Agent Session Center',
      rpID: site.rpId,
      userName: 'AASC',
      userID: USER_ID,
      attestationType: 'none',
      excludeCredentials: deps.store.forSite(site.rpId).map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    });
    keepChallenge(options.challenge, { kind: 'add', site, client: deps.clientIp(req), lineage, expires: now() + CHALLENGE_TTL_MS });
    res.json({ success: true, options });
  });

  router.post('/add/verify', async (req, res) => {
    const site = gate(req, res);
    if (!site) return;
    const lineage = freshPasswordSession(req, res);
    if (!lineage) return;
    const parsed = addVerifySchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'Send the new passkey.');
    const answer = parsed.data.credential as unknown as RegistrationResponseJSON;
    const challengeValue = answeredChallenge(answer.response.clientDataJSON);
    const challenge = takeChallenge(challengeValue, 'add', site);
    if (!challenge || !challengeValue || challenge.lineage !== lineage) return fail(res, 400, 'That request expired. Try again.', { code: 'EXPIRED' });
    try {
      const result = await verifyRegistrationResponse({
        response: answer,
        expectedChallenge: challengeValue,
        expectedOrigin: site.origin,
        expectedRPID: site.rpId,
        requireUserVerification: true,
      });
      if (!result.verified) return fail(res, 400, 'The passkey couldn’t be checked.');
      const { credential } = result.registrationInfo;
      const label = (parsed.data.label ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_LABEL);
      deps.store.add({
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        ...(credential.transports?.length ? { transports: credential.transports } : {}),
        rpId: site.rpId,
        label: label || 'This device',
        createdAt: now(),
        lastUsedAt: null,
        epoch: passwordEpoch(),
      });
      log.warn('auth', `Passkey added for ${site.rpId} (${label || 'This device'}) from IP ${deps.clientIp(req)}`);
      res.json({ success: true });
    } catch (err) {
      log.warn('auth', `Passkey not added: ${err instanceof Error ? err.message : String(err)}`);
      fail(res, 400, 'The passkey couldn’t be checked.');
    }
  });

  // This computer only, like the password: list and remove.
  router.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (deps.isHosted() || !deps.isLocal(req)) return fail(res, 403, 'Passkeys are managed on the computer itself.', { code: 'LOCAL_ONLY' });
    res.json({ success: true, passkeys: deps.store.all().map(summary) });
  });

  router.delete('/:id', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (deps.isHosted() || !deps.isLocal(req)) return fail(res, 403, 'Passkeys are managed on the computer itself.', { code: 'LOCAL_ONLY' });
    if (!isSameOrigin(req)) return fail(res, 403, 'Same-origin request required');
    const id = String(req.params.id ?? '');
    if (!id || id.length > 1024 || !deps.store.remove(id)) return fail(res, 404, 'No such passkey.');
    // Its sign-ins end too: a lost iPad's open tab must not keep refreshing its session.
    const ended = revokeLineages(openedBy.get(id) ?? new Set());
    openedBy.delete(id);
    if (ended.length > 0) deps.onSessionsEnded?.(ended);
    log.warn('auth', `Passkey removed from this computer (${ended.length} open sign-in(s) ended)`);
    res.json({ success: true });
  });

  return router;
}
