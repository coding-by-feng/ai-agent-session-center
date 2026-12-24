/**
 * One read from a paired computer's /api/peer-control (peer control, Dec 8 2026, docs/feature/server/peer-control.md).
 *
 * Signed in through `PeerAccess` (the desktop app's proved sign-in, its held session reused), a Bearer GET with this
 * computer's central named in `X-AASC-Central` (percent-encoded: a header carries only Latin-1). Never followed through a
 * redirect (the Bearer would go along), sent only over Tailscale or HTTPS (the security review of Dec 8 2026: a held
 * session's plain-HTTP LAN address can belong to someone else on another network), bounded in time and size. Every failure comes back as a fixed reason; the
 * other computer's own words are never passed on.
 */
import type { PeerAccess, PeerInfo, PeerSession } from './peerAccess.js';
import { pinnedFetch } from './pinnedFetch.js';

export const PEER_TIMEOUT_MS = 8_000;
export const PEER_MAX_BYTES = 2 * 1024 * 1024;

export type PeerRefusal =
  | 'unknown' // no paired computer by that name
  | 'pending' // waiting for Allow there
  | 'revoked' // removed there
  | 'offline' // no address answered
  | 'insecure' // reachable only over plain HTTP (a LAN or public address)
  | 'not-allowed' // that computer's owner has not allowed this computer's centrals
  | 'not-found' // no shared session by that id there
  | 'ambiguous' // the id's start matches more than one shared session there
  | 'old-version' // that computer's AASC has no peer control (or, for an ask, no asks: before Dec 10 2026)
  // R2 asks (Dec 10 2026): why that computer would not type the ask. Nothing was typed in any of these.
  | 'dialog' // the session is waiting for an answer to a dialog
  | 'busy' // another prompt is already waiting to be typed there
  | 'not-running' // its agent is not running or not ready
  | 'person-driving' // a person there is driving the session
  | 'key-reused' // the ask's key was used for another ask (a client bug)
  | 'refused' // refused for another reason
  | 'bad-request' // Dec 19 2026: that computer refused the action's arguments
  | 'error';

export type PeerResult<T> = { ok: true; data: T } | { ok: false; reason: PeerRefusal; message: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface PeerClientDeps {
  access: PeerAccess;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** A body read in chunks: its text, 'too-large' past `max` bytes, or 'cut-off' (a timeout or a dropped connection). */
async function readCapped(res: Response, max: number): Promise<string | 'too-large'> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const REFUSALS: Record<string, PeerRefusal> = {
  'not-allowed': 'not-allowed',
  'insecure-channel': 'insecure',
  'not-found': 'not-found',
  ambiguous: 'ambiguous',
  dialog: 'dialog',
  busy: 'busy',
  'not-running': 'not-running',
  'person-driving': 'person-driving',
  'key-reused': 'key-reused',
  refused: 'refused',
  'bad-act': 'bad-request',
  'bad-id': 'bad-request',
  'bad-request': 'bad-request',
};

interface PeerRequest {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  body?: unknown;
  /** Dec 19 2026: a person at this computer's window, not a central (X-AASC-Actor: person). */
  person?: boolean;
}

function refusal(reason: PeerRefusal, message: string): PeerResult<never> {
  return { ok: false, reason, message };
}

type Attempt<T> = PeerResult<T> | { retry: true };

/** An https origin with a pin goes through the pin (that computer's certificate is self-signed); anything else, fetch. */
function fetchFor(session: Extract<PeerSession, { ok: true }>): FetchLike {
  if (session.fp && session.origin.startsWith('https:')) return pinnedFetch(session.fp);
  return (url, init) => fetch(url, init);
}

async function attempt<T>(deps: PeerClientDeps, peer: PeerInfo, request: PeerRequest, central: string, fresh: boolean): Promise<Attempt<T>> {
  const session = await deps.access.session(peer.id, fresh);
  if (!session.ok) {
    const reason: PeerRefusal = session.state === 'error' ? 'error' : session.state;
    return refusal(reason, session.message);
  }
  if (session.via !== 'tailnet' && session.via !== 'https') return refusal('insecure', 'only plain HTTP');
  const doFetch = deps.fetch ?? fetchFor(session);
  let res: Response;
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${session.token}`, Accept: 'application/json', 'X-AASC-Central': encodeURIComponent(central) };
    if (request.body !== undefined) headers['Content-Type'] = 'application/json';
    if (request.person) headers['X-AASC-Actor'] = 'person';
    res = await doFetch(`${session.origin}/api/peer-control${request.path}`, {
      method: request.method,
      redirect: 'error',
      headers,
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      signal: AbortSignal.timeout(deps.timeoutMs ?? PEER_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return refusal('offline', timedOut ? 'no answer in time' : 'the connection failed');
  }
  if (res.status === 401 && !fresh) {
    await res.body?.cancel().catch(() => undefined);
    return { retry: true };
  }
  const text = await readCapped(res, PEER_MAX_BYTES).catch(() => 'cut-off' as const);
  // Kept apart from "no peer control there": a body that is too big or cut off is a failure of this answer only.
  if (text === 'too-large') return refusal('error', 'the answer was too large');
  if (text === 'cut-off') return refusal('offline', 'the answer was cut off');
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const record = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  if (res.ok && record?.success === true && 'data' in record) return { ok: true, data: record.data as T };
  // Own keys only: the other computer's `error` could be `__proto__`.
  const said = typeof record?.error === 'string' && Object.hasOwn(REFUSALS, record.error) ? REFUSALS[record.error] : undefined;
  if (said) return refusal(said, record?.error as string);
  // A 404 with no peer-control answer: an AASC from before Dec 8 2026 (its SPA fallback, or its own 404) — or a held
  // session that is not a computer's (a password sign-in borrowed from the remote window), which the other computer
  // answers with 404 rather than 401. So the first such 404 signs in afresh (`fresh` skips the held and window sessions)
  // and only a second one means an older AASC.
  if (res.status === 404 && !fresh) return { retry: true };
  if (res.status === 404 || (res.ok && record === null)) return refusal('old-version', `answered ${res.status}`);
  if (res.status === 401) return refusal('error', 'the sign-in was refused');
  return refusal('error', `answered ${res.status}`);
}

async function send<T>(deps: PeerClientDeps, peer: PeerInfo, request: PeerRequest, central: string): Promise<PeerResult<T>> {
  if (peer.status === 'revoked') return refusal('revoked', 'removed there');
  if (peer.status === 'pending') return refusal('pending', 'waiting for Allow there');
  const first = await attempt<T>(deps, peer, request, central, false);
  if (!('retry' in first)) return first;
  const second = await attempt<T>(deps, peer, request, central, true);
  return 'retry' in second ? refusal('error', 'the sign-in was refused') : second;
}

/** GET `/api/peer-control<path>` on one paired computer. */
export function peerGet<T>(deps: PeerClientDeps, peer: PeerInfo, path: string, central: string): Promise<PeerResult<T>> {
  return send<T>(deps, peer, { method: 'GET', path }, central);
}

/**
 * POST JSON to `/api/peer-control<path>` on one paired computer (R2 asks), by the same rules as `peerGet`. A retry after
 * a refused sign-in sends the same body again; an ask carries its own key, so that computer types it at most once.
 */
export function peerPost<T>(deps: PeerClientDeps, peer: PeerInfo, path: string, body: unknown, central: string): Promise<PeerResult<T>> {
  return send<T>(deps, peer, { method: 'POST', path, body }, central);
}

/**
 * A person at this computer's window (plan Part A, Dec 19 2026): the same GET or POST, sent as `X-AASC-Actor: person`,
 * so that computer applies the level its owner set for people, not for centrals.
 */
export function peerRequestAsPerson<T>(deps: PeerClientDeps, peer: PeerInfo, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<PeerResult<T>> {
  return send<T>(deps, peer, { method, path, ...(body !== undefined ? { body } : {}), person: true }, 'a person');
}

/** A paired computer by its name (any case) or the start of its record id; null when none or several match. */
export function findPeer(peers: readonly PeerInfo[], ref: string): PeerInfo | 'ambiguous' | null {
  const wanted = ref.trim().toLowerCase();
  if (wanted === '') return null;
  const byName = peers.filter((p) => p.name.trim().toLowerCase() === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return 'ambiguous';
  const byId = peers.filter((p) => p.id.toLowerCase().startsWith(wanted));
  if (byId.length > 1) return 'ambiguous';
  return byId[0] ?? null;
}
