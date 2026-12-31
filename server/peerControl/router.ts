/**
 * /api/peer-control — what the centrals on a paired computer may do on THIS computer (Dec 8 2026,
 * docs/feature/server/peer-control.md).
 *
 *   This computer's owner (loopback only; 404 for anyone else):
 *     GET  /computers               the paired computers, each with its level (off unless the owner turned it on)
 *     PUT  /computers/:computerId   { level: 'off' | 'read' }
 *     GET  /activity                what paired computers' centrals did here, newest first
 *   A paired computer's central (that computer's Bearer session; never a phone, never a cookie):
 *     GET  /sessions[?ended=1]      the sessions shared with other devices, and how many are not
 *     GET  /sessions/:id            one shared session: its card, last prompt, last answer and open request
 *     POST /sessions/:id/ask        (level `ask`, R2 Dec 10 2026) { text, key }: type it into that shared session
 *     GET  /asks/:key               how far that ask got: queued, delivered, answered (with the answer), …
 *     POST /sessions/:id/act        (level `act`, R3 Dec 15 2026) { action, args }: one of acts.ts PEER_ACTIONS
 *
 * The rules, in order, for a paired computer: it is a computer this computer paired (else 404); its level here is at
 * least `read` (else 403 not-allowed); the request came over Tailscale or HTTPS (else 403 insecure-channel: a plain-HTTP
 * LAN address is refused too, as Project Transfer does); only shared sessions are named, a hidden one is 404 like a
 * missing one; at most PEER_REQUESTS_PER_MINUTE per computer (429). Every call past the first gate, allowed or not, is
 * written to the activity log (best effort: a full disk never fails the read) with the name the calling computer gave
 * its central (X-AASC-Central).
 *
 * What a level is NOT: a wall against the paired computer itself. Its session already reaches what a password
 * sign-in reaches (shared sessions) through its window. The level is this owner's consent to automation; Revoke
 * (Phone Pairing) is the wall.
 */
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import log from '../logger.js';
import type { Room, Session } from '../../src/types/index.js';
import type { NewPeerActivity, PairOrigin, PeerActivityLog, PeerActor, PeerLevel, PeerLevelStore, PeerOutcome } from './records.js';
import { PEER_LEVELS, levelAllows } from './records.js';
import { ASK_KEY_RE, ASK_TEXT_MAX, askProgress, promptKeyOf, type AskBook, type AskRecord, type PromptState } from './asks.js';
import { peerSessionDetail, peerRooms, peerSessionRow } from './view.js';
import { ACTION_LEVEL, ACT_DONE, ActBody, actCall, type PeerCall } from './acts.js';
import { applyQueueOp } from './queueOps.js';
import { roomPathOf } from '../../src/lib/roomTree.js';
import { FULL_GRANT, mountMemberRoutes, type MemberGrantView } from './memberRoutes.js';

/** How the request reached this computer. Only `tailnet` and `https` are accepted on the peer routes. */
export type PeerChannel = 'local' | 'lan' | 'tailnet' | 'https' | 'public';

export interface PairedComputer {
  id: string;
  label: string;
  lastSeenAt: number | null;
  /** How it was paired (Dec 19 2026): its default levels follow (records.ts defaultLevels). Absent: a link. */
  origin?: PairOrigin;
}

export interface PeerControlRouterDeps {
  isLocal(req: Request): boolean;
  /** The paired computer whose Bearer session sent this, still active; null for anyone else (a phone, a cookie). */
  computerOf(req: Request): { id: string; label: string } | null;
  channelOf(req: Request): PeerChannel;
  /** Every session this computer holds. */
  sessions(): Session[];
  rooms(): Room[];
  /** May another device see this session? (sessionVisibility.ts, as a remote client.) */
  canSee(session: Session): boolean;
  /** The active paired computers (desktop devices). */
  pairedComputers(): PairedComputer[];
  levels: PeerLevelStore;
  /** May this request turn Full control on? Only this computer's own window, where there is one. Absent: yes. */
  mayGrantFull?(req: Request): boolean;
  /** The owner changed a level: Full control starts or ends at once (wiring.ts). */
  onLevelsChanged?(): void;
  activity: PeerActivityLog;
  /** R2: asks. Absent (tests of R1, a build without them): the ask routes answer 404 as an older computer would. */
  asks?: PeerAskDeps;
  /** R3: acts (acts.ts). Absent: POST /sessions/:id/act answers 404 as an older computer would. */
  acts?: PeerActDeps;
  /** Part A (Dec 19 2026): a session's stored queue, for its detail and single-item edits. Absent: none. */
  queue?: PeerQueueDeps;
  /**
   * Plan Part E (Dec 19 2026): a team member's device (server/groups/). Null for a paired computer. For a member, its
   * team's grants replace both sharing and the owner's levels: the rule names its level on one session, or null when
   * that session is not for it (Private, ended, not granted), which reads exactly like a missing one.
   */
  memberRule?(computerId: string): ((session: Session) => Exclude<PeerLevel, 'off'> | null) | null;
  /** Plan Part E: a member's `files` and `canStart` switches (memberRoutes.ts). Absent: no member file or start route. */
  memberGrant?(computerId: string): MemberGrantView | null;
}

export interface PeerActDeps {
  /**
   * One loopback call to this server's own route: as `mcp:peer:<computerId>` for a central (the central rails), as
   * `peer:<computerId>` for a person (Dec 19 2026). Its status and body.
   */
  call(computerId: string, call: PeerCall, as: 'person' | 'central'): Promise<{ status: number; data: unknown }>;
}

export interface PeerQueueDeps {
  /** The session's stored queue, for reading only (a session's detail). */
  get(sessionId: string): unknown[] | Promise<unknown[]>;
  /**
   * Read the session's stored queue, change it and store it with nothing awaited between the read and the write, so
   * no other save (this computer's window marking an item sent) lands in between and is undone. `change` answers null
   * when the item is gone: nothing is written, and the answer is false. Stored lists tell this computer's windows
   * (QUEUE_UPDATE).
   */
  update(sessionId: string, change: (items: unknown[]) => unknown[] | null): boolean | Promise<boolean>;
}

/** What this computer's prompt route said to an ask: typed later (202), or why not (its refusal code). */
export type PeerDeliverResult = { ok: true } | { ok: false; code: string };

export interface PeerAskDeps {
  book: AskBook;
  /** Hand the text to this computer's prompt route as a central's prompt, under `promptKey`. */
  deliver(sessionId: string, text: string, promptKey: string): Promise<PeerDeliverResult>;
  /** The prompt route's state for that key, or null when it has none. */
  promptState(sessionId: string, promptKey: string): Promise<PromptState>;
}

/** The prompt route's refusal codes, in the words an ask's caller is told. */
const DELIVERY_REFUSALS: Readonly<Record<string, string>> = {
  awaiting_answer: 'dialog',
  busy: 'busy',
  AGENT_NOT_RUNNING: 'not-running',
  agent_not_ready: 'not-running',
  not_started: 'not-running',
  control_held: 'person-driving',
};

const AskBody = z.object({ text: z.string().max(ASK_TEXT_MAX), key: z.string().regex(ASK_KEY_RE) }).strict();

const str = (v: string | string[] | undefined, fallback = ''): string => (Array.isArray(v) ? (v[0] ?? fallback) : (v ?? fallback));

/** Dec 19 2026: `people` sets the level for a person at that computer's window; `level` stays the centrals'. */
const LevelBody = z.object({ level: z.enum(PEER_LEVELS).optional(), people: z.enum(PEER_LEVELS).optional() })
  .strict()
  .refine((b) => b.level !== undefined || b.people !== undefined);
const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const MIN_PREFIX = 6;
export const CENTRAL_NAME_MAX = 60;
/** Calls one paired computer may make here per minute; a central polling every few seconds stays well under it. */
export const PEER_REQUESTS_PER_MINUTE = 120;
const ACCEPTED_CHANNELS: ReadonlySet<PeerChannel> = new Set(['tailnet', 'https']);

/** Who on the calling computer acts (X-AASC-Actor, Dec 19 2026): `person`, else a central as before. */
export function actorOf(req: Request): PeerActor {
  return str(req.headers['x-aasc-actor'] as string | string[] | undefined) === 'person' ? 'people' : 'central';
}

/** A write key's answer is kept this long, so a retry replays it instead of running again. */
export const ACT_KEY_TTL_MS = 10 * 60_000;
/** Per calling computer: one computer's retries never push out another's. */
const ACT_KEYS_PER_COMPUTER = 200;
/** An act's arguments as JSON: a title, a remark, a queued prompt (10 000 characters) fit; a flood of junk does not. */
const ACT_ARGS_MAX = 16_384;

/**
 * The calling computer's name for its central: its own words (sent percent-encoded, since a header is Latin-1),
 * control and format characters dropped, cut to 60.
 */
export function centralNameOf(req: Request): string {
  const raw = str(req.headers['x-aasc-central'] as string | string[] | undefined);
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const clean = decoded.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, CENTRAL_NAME_MAX);
  return clean === '' ? 'a central' : clean;
}

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ success: false, error });
}

/** One shared session by full id, else by a unique start of at least 6 characters. */
function findShared(shared: readonly Session[], ref: string): Session | 'ambiguous' | null {
  const exact = shared.find((s) => s.sessionId === ref);
  if (exact) return exact;
  if (ref.length < MIN_PREFIX) return null;
  const matches = shared.filter((s) => s.sessionId.startsWith(ref));
  if (matches.length > 1) return 'ambiguous';
  return matches[0] ?? null;
}

export function createPeerControlRouter(deps: PeerControlRouterDeps): Router {
  const router = Router();

  // ---- this computer's owner ----
  // A gate on each route, never `router.use`: that would answer a peer's /sessions too.
  const ownerOnly = (req: Request, res: Response, next: () => void): void => (deps.isLocal(req) ? next() : fail(res, 404, 'Not found'));

  router.get('/computers', ownerOnly, (_req, res) => {
    // "Last read": the newest read that was answered, never a refused attempt.
    const used = new Map<string, number>();
    for (const row of deps.activity.list()) if (row.outcome === 'ok' && !used.has(row.computerId)) used.set(row.computerId, row.at);
    const computers = deps.pairedComputers().map((c) => {
      const origin = c.origin ?? 'code';
      const both = deps.levels.levelsOf(c.id, origin);
      return {
        computerId: c.id,
        label: c.label,
        level: both.central,
        people: both.people,
        origin,
        lastSeenAt: c.lastSeenAt,
        lastUsedAt: used.get(c.id) ?? null,
      };
    });
    res.json({ success: true, data: { computers } });
  });

  router.put('/computers/:computerId', ownerOnly, (req, res) => {
    const id = str(req.params.computerId);
    const parsed = LevelBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'level must be off, read, ask, act, manage or full');
    const computer = deps.pairedComputers().find((c) => c.id === id);
    if (!computer) return fail(res, 404, 'No paired computer has that id.');
    // Both levels are written together, the one not named as it reads now: changing one never moves the other.
    const now = deps.levels.levelsOf(computer.id, computer.origin ?? 'code');
    // A program on this computer passes the loopback gate too, and must not hand itself out: raising a level to Full
    // control takes the window (as a phone's switch does). Leaving one that is already full as it is needs nothing.
    const raises = (parsed.data.level === 'full' && now.central !== 'full') || (parsed.data.people === 'full' && now.people !== 'full');
    if (raises && deps.mayGrantFull && !deps.mayGrantFull(req)) {
      return void res.status(403).json({ success: false, error: 'Turn Full control on in the AASC app’s own window on this computer.', code: 'WINDOW_ONLY' });
    }
    try {
      deps.levels.setBoth(computer.id, computer.label, {
        central: parsed.data.level ?? now.central,
        people: parsed.data.people ?? now.people,
      });
    } catch (err) {
      log.error('peer-control', `could not save the level: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'Could not save the setting.');
    }
    deps.onLevelsChanged?.();
    const both = deps.levels.levelsOf(computer.id, computer.origin ?? 'code');
    res.json({ success: true, data: { computerId: computer.id, level: both.central, people: both.people } });
  });

  router.get('/activity', ownerOnly, (_req, res) => {
    res.json({ success: true, data: { activity: deps.activity.list() } });
  });

  // ---- a paired computer's central ----
  type MemberRule = (session: Session) => Exclude<PeerLevel, 'off'> | null;
  type Peer = { id: string; label: string; central: string; actor: PeerActor; member: MemberRule | null; full: boolean };
  /**
   * What this caller may see: its team's grants for a member; sharing for a paired computer, everything with Full
   * control. A central there never gets this computer's own centrals, shared or not: no central steers another
   * (mcp/policy.ts), and theirs would lend it their tools.
   */
  const sees = (p: Peer) => (s: Session): boolean =>
    p.member ? p.member(s) !== null : !(p.actor === 'central' && s.central) && (p.full || deps.canSee(s));
  const recent = new Map<string, number[]>();
  /** A sliding minute per computer; true when this call is over the limit. */
  const overLimit = (computerId: string, now = Date.now()): boolean => {
    const kept = (recent.get(computerId) ?? []).filter((t) => now - t < 60_000);
    if (kept.length >= PEER_REQUESTS_PER_MINUTE) {
      recent.set(computerId, kept);
      return true;
    }
    recent.set(computerId, [...kept, now]);
    return false;
  };
  const peerOf = (req: Request, res: Response): Peer | null => {
    if (deps.isLocal(req)) {
      fail(res, 404, 'Not found');
      return null;
    }
    const computer = deps.computerOf(req);
    if (!computer) {
      fail(res, 404, 'Not found');
      return null;
    }
    if (overLimit(computer.id)) {
      fail(res, 429, 'Too many requests');
      return null;
    }
    const p: Peer = { ...computer, central: centralNameOf(req), actor: actorOf(req), member: deps.memberRule?.(computer.id) ?? null, full: false };
    return { ...p, full: p.member === null && levelFor(p) === 'full' && ACCEPTED_CHANNELS.has(deps.channelOf(req)) };
  };
  const RANK: readonly PeerLevel[] = PEER_LEVELS;
  /**
   * A member's level on one session is its grant's; with no session named, the highest it holds on any session it
   * sees, and at least `read`, so a member with nothing granted lists an empty computer instead of a refusal.
   */
  const memberLevel = (rule: MemberRule, sessionId: string | null): PeerLevel => {
    const visible = deps.sessions().filter((s) => rule(s) !== null);
    if (sessionId) {
      const session = visible.find((s) => s.sessionId === sessionId);
      return session ? rule(session) ?? 'read' : 'read';
    }
    return visible.reduce<PeerLevel>((best, s) => {
      const l = rule(s) ?? 'read';
      return RANK.indexOf(l) > RANK.indexOf(best) ? l : best;
    }, 'read');
  };
  const levelFor = (p: Peer, sessionId: string | null = null): PeerLevel => {
    if (p.member) return memberLevel(p.member, sessionId);
    const origin = deps.pairedComputers().find((c) => c.id === p.id)?.origin ?? 'code';
    const both = deps.levels.levelsOf(p.id, origin);
    return p.actor === 'people' ? both.people : both.central;
  };
  /** The level as another computer is told it: one from before Full control knows no level above `manage`. */
  const told = (level: PeerLevel) => (level === 'full' ? { level: 'manage' as const, full: true } : { level });
  /** Files and new sessions: a member's by its grant, all of them with Full control, else none. */
  const grantFor = (p: Peer): MemberGrantView | null => (p.member ? deps.memberGrant?.(p.id) ?? null : p.full ? FULL_GRANT : null);
  const record = (p: Peer, action: NewPeerActivity['action'], sessionId: string | null, outcome: PeerOutcome, act?: string): void => {
    try {
      deps.activity.add({
        computerId: p.id, label: p.label, central: p.actor === 'people' ? 'a person' : p.central, action, sessionId, outcome,
        actor: p.actor, ...(act ? { act } : {}),
      });
    } catch (err) {
      log.warn('peer-control', `activity not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  /** The level and channel rules; false when refused (and answered). */
  const allowed = (
    req: Request, res: Response, p: Peer, action: NewPeerActivity['action'], sessionId: string | null,
    neededFor?: Exclude<PeerLevel, 'off'>, act?: string,
  ): boolean => {
    const needed = neededFor ?? (action === 'act' ? 'act' : action === 'ask' || action === 'ask-status' ? 'ask' : 'read');
    if (!levelAllows(levelFor(p, sessionId), needed)) {
      record(p, action, sessionId, 'not-allowed', act);
      fail(res, 403, 'not-allowed');
      return false;
    }
    if (!ACCEPTED_CHANNELS.has(deps.channelOf(req))) {
      record(p, action, sessionId, 'insecure-channel', act);
      fail(res, 403, 'insecure-channel');
      return false;
    }
    return true;
  };

  router.get('/sessions', (req, res) => {
    const p = peerOf(req, res);
    if (!p || !allowed(req, res, p, 'list', null)) return;
    const withEnded = str(req.query.ended as string | undefined) === '1';
    const live = deps.sessions().filter((s) => withEnded || s.status !== 'ended');
    const shared = live.filter(sees(p));
    const rooms = deps.rooms();
    record(p, 'list', null, 'ok');
    // A member's grant also says what it may do with files and where it may start sessions (memberRoutes.ts).
    const grant = grantFor(p);
    const files = (s: Session) => (grant && s.projectPath ? { files: grant.files(s) } : {});
    const memberRow = (s: Session) => ({
      // The limit line is about the owner's plan, not this session: a team member isn't told it.
      ...peerSessionRow(s, rooms), usageLimit: null, level: p.member?.(s), ...files(s),
    });
    const startFolders = grant?.startFolders() ?? [];
    res.json({
      success: true,
      data: {
        ...told(levelFor(p)),
        // A member's level differs per session (its grants): each row says it, so its window draws only what's allowed.
        sessions: shared.map((s) => (p.member ? memberRow(s) : { ...peerSessionRow(s, rooms), ...files(s) })),
        rooms: peerRooms(shared, rooms),
        // A team member is never told how much else runs here.
        hidden: p.member ? 0 : live.length - shared.length,
        ...(grant && (startFolders === 'any' || startFolders.length > 0) ? { start: { folders: startFolders } } : {}),
      },
    });
  });

  router.get('/sessions/:id', async (req, res) => {
    const p = peerOf(req, res);
    if (!p) return;
    const ref = str(req.params.id);
    if (!ID_RE.test(ref)) return fail(res, 400, 'bad-id');
    const shared = deps.sessions().filter(sees(p));
    const found = findShared(shared, ref);
    const sessionId = found && found !== 'ambiguous' ? found.sessionId : null;
    if (!allowed(req, res, p, 'get', sessionId)) return;
    if (found === 'ambiguous') {
      record(p, 'get', null, 'ambiguous');
      return fail(res, 409, 'ambiguous');
    }
    if (!found) {
      record(p, 'get', null, 'not-found');
      return fail(res, 404, 'not-found');
    }
    record(p, 'get', found.sessionId, 'ok');
    const queue = (await Promise.resolve(deps.queue?.get(found.sessionId) ?? []).catch(() => [])) ?? [];
    const detail = peerSessionDetail(found, deps.rooms(), queue);
    res.json({ success: true, data: { session: p.member ? { ...detail, usageLimit: null } : detail } });
  });

  // ---- Plan Part E: a team member's files and new sessions (memberRoutes.ts) ----
  // Since Dec 31 2026 a paired computer with Full control too; any other computer gets 404 there.
  mountMemberRoutes(router, {
    peerOf,
    allowed: (req, res, p, action, sessionId, needed, act) => allowed(req, res, p as Peer, action, sessionId, needed, act),
    record: (p, action, sessionId, outcome, act) => record(p as Peer, action, sessionId, outcome, act),
    visible: (p) => deps.sessions().filter((s) => s.status !== 'ended' && sees(p as Peer)(s)),
    grantOf: (p) => grantFor(p as Peer),
    ...(deps.acts ? { acts: deps.acts } : {}),
    fail,
  });

  // ---- R3: acts (Dec 15 2026); people, manage, queue items and write keys (plan Part A, Dec 19 2026) ----
  const acts = deps.acts;
  if (acts) {
    type Answer = { status: number; body: unknown };
    type Keyed = { at: number; fingerprint: string; answer: Promise<Answer> };
    /** Per computer, then key: the answer (or the run still going), so a retry or a double send runs once. */
    const keyed = new Map<string, Map<string, Keyed>>();
    const sweepKeys = (now: number): void => {
      for (const [computerId, keys] of keyed) {
        for (const [k, v] of keys) if (now - v.at > ACT_KEY_TTL_MS) keys.delete(k);
        while (keys.size > ACT_KEYS_PER_COMPUTER) keys.delete(keys.keys().next().value as string);
        if (keys.size === 0) keyed.delete(computerId);
      }
    };
    const fingerprintOf = (text: string): string => createHash('sha256').update(text).digest('hex');

    const runAct = async (p: Peer, found: Session, action: (typeof ActBody)['_output']['action'], args: unknown, key: string | undefined): Promise<Answer> => {
      const refused = (status: number, error: string): Answer => ({ status, body: { success: false, error } });
      const room = roomPathOf(deps.rooms(), found.sessionId);
      const planned = actCall(found.sessionId, action, args, {
        terminalId: typeof found.terminalId === 'string' && found.terminalId ? found.terminalId : null,
        actor: p.actor,
        room: room ? { id: room.room.id, name: room.room.name, path: room.full } : null,
        promptKey: key ? promptKeyOf(p.id, key) : null,
      });
      if (!planned.ok) return refused(400, 'bad-act');
      // A room move: only into a room whose every session this computer shares (or out of any room), so a move never
      // reveals or changes a room the caller can't see whole.
      if (action === 'room_move') {
        const roomId = (args as { roomId?: unknown }).roomId;
        if (typeof roomId === 'string') {
          const target = deps.rooms().find((r) => r.id === roomId);
          const all = deps.sessions();
          const hidden = target?.sessionIds.some((id) => {
            const s = all.find((x) => x.sessionId === id);
            return !s || !sees(p)(s);
          });
          if (!target || hidden) {
            record(p, 'act', found.sessionId, 'not-found', action);
            return refused(404, 'not-found');
          }
        }
      }
      if ('queue' in planned) {
        const q = deps.queue;
        if (!q) return refused(404, 'not-found');
        const op = planned.queue;
        try {
          const saved = await q.update(found.sessionId, (items) => {
            const changed = applyQueueOp(items, op);
            if (!changed.ok && changed.busy) throw new Error('that prompt is being sent');
            return changed.ok ? changed.items : null;
          });
          if (!saved) {
            record(p, 'act', found.sessionId, 'not-found', action);
            return refused(404, 'not-found');
          }
        } catch (err) {
          log.warn('peer-control', `queue not saved: ${err instanceof Error ? err.message : String(err)}`);
          record(p, 'act', found.sessionId, 'refused', action);
          return refused(409, 'refused');
        }
      } else {
        const as = p.actor === 'people' ? 'person' : 'central';
        const answer = await acts.call(p.id, planned.call, as).catch(() => ({ status: 0, data: null }));
        if (answer.status < 200 || answer.status >= 300) {
          // Its own route declined (not started, a central's rails, a bad room): the caller hears only that it was refused.
          record(p, 'act', found.sessionId, 'refused', action);
          return refused(409, 'refused');
        }
        // Switch agent is two steps, as in this computer's own window: restart with the new CLI, then type the handoff.
        const handoff = (answer.data as { prompt?: unknown } | null)?.prompt;
        if (action === 'switch_agent' && typeof handoff === 'string' && handoff.trim() !== '') {
          const sent = await acts
            .call(p.id, { method: 'POST', path: `/sessions/${encodeURIComponent(found.sessionId)}/prompt`, body: { text: handoff, mode: 'now', ...(key ? { key: promptKeyOf(p.id, `${key}.h`.slice(0, 40)) } : {}) } }, as)
            .catch(() => ({ status: 0, data: null }));
          if (sent.status < 200 || sent.status >= 300) log.warn('peer-control', `switched ${found.sessionId.slice(0, 8)}, but its handoff was not typed (${sent.status})`);
        }
      }
      record(p, 'act', found.sessionId, 'ok', action);
      return { status: 200, body: { success: true, data: { sessionId: found.sessionId, action, done: ACT_DONE[action] } } };
    };

    router.post('/sessions/:id/act', async (req, res) => {
      const p = peerOf(req, res);
      if (!p) return;
      const ref = str(req.params.id);
      if (!ID_RE.test(ref)) return fail(res, 400, 'bad-id');
      const body = ActBody.safeParse(req.body);
      if (!body.success) return fail(res, 400, 'bad-act');
      const { action, args, key } = body.data;
      const argsJson = JSON.stringify(args);
      if (argsJson.length > ACT_ARGS_MAX) return fail(res, 400, 'bad-act');
      const shared = deps.sessions().filter(sees(p));
      const found = findShared(shared, ref);
      const sessionId = found && found !== 'ambiguous' ? found.sessionId : null;
      if (!allowed(req, res, p, 'act', sessionId, ACTION_LEVEL[action], action)) return;
      if (found === 'ambiguous') {
        record(p, 'act', null, 'ambiguous', action);
        return fail(res, 409, 'ambiguous');
      }
      if (!found) {
        record(p, 'act', null, 'not-found', action);
        return fail(res, 404, 'not-found');
      }
      const now = Date.now();
      sweepKeys(now);
      // The key names this computer, this session and this action too: a key reused for another call is refused.
      const keys = keyed.get(p.id) ?? new Map<string, Keyed>();
      const fingerprint = fingerprintOf(`${found.sessionId}\u0000${action}\u0000${argsJson}`);
      const held = key ? keys.get(key) : undefined;
      if (held) {
        if (held.fingerprint !== fingerprint) return fail(res, 409, 'key-reused');
        const replay = await held.answer;
        return res.status(replay.status).json(replay.body);
      }
      const running = runAct(p, found, action, args, key).catch((err: unknown): Answer => {
        log.warn('peer-control', `act failed: ${err instanceof Error ? err.message : String(err)}`);
        return { status: 409, body: { success: false, error: 'refused' } };
      });
      if (key) {
        keys.set(key, { at: now, fingerprint, answer: running });
        keyed.set(p.id, keys);
      }
      const answer = await running;
      res.status(answer.status).json(answer.body);
    });
  }

  // ---- R2: asks ----
  const asks = deps.asks;
  if (!asks) return router;

  const askView = (rec: AskRecord, session: Session | null, prompt: PromptState) => {
    const progress = askProgress(rec, session, prompt);
    return {
      key: rec.key,
      session: { id: rec.sessionId, title: session ? peerSessionRow(session, deps.rooms()).title : null },
      askedAt: rec.createdAt,
      ...progress,
    };
  };

  router.post('/sessions/:id/ask', async (req, res) => {
    const p = peerOf(req, res);
    if (!p) return;
    const ref = str(req.params.id);
    if (!ID_RE.test(ref)) return fail(res, 400, 'bad-id');
    const body = AskBody.safeParse(req.body);
    if (!body.success || body.data.text.trim() === '') return fail(res, 400, 'bad-ask');
    const shared = deps.sessions().filter(sees(p));
    const found = findShared(shared, ref);
    const sessionId = found && found !== 'ambiguous' ? found.sessionId : null;
    if (!allowed(req, res, p, 'ask', sessionId)) return;
    if (found === 'ambiguous') {
      record(p, 'ask', null, 'ambiguous');
      return fail(res, 409, 'ambiguous');
    }
    if (!found) {
      record(p, 'ask', null, 'not-found');
      return fail(res, 404, 'not-found');
    }
    const text = body.data.text.trim();
    const opened = asks.book.open({ key: body.data.key, computerId: p.id, sessionId: found.sessionId, text, createdAt: Date.now() });
    if (opened.kind === 'key-reused') return fail(res, 409, 'key-reused');
    const promptKey = promptKeyOf(p.id, opened.record.key);
    // A repeat (the caller lost the first answer) types nothing: a refused ask is forgotten, so a record means the prompt
    // route took it. The prompt route's own key would replay too; this answers without asking it.
    if (opened.kind === 'repeat') {
      const prompt = await asks.promptState(found.sessionId, promptKey).catch(() => null);
      record(p, 'ask', found.sessionId, 'ok');
      return res.status(202).json({ success: true, data: askView(opened.record, found, prompt) });
    }
    const delivered = await asks.deliver(found.sessionId, text, promptKey).catch((err: unknown) => {
      log.warn('peer-control', `ask not handed over: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, code: 'error' } as PeerDeliverResult;
    });
    if (!delivered.ok) {
      asks.book.drop(p.id, opened.record.key);
      record(p, 'ask', found.sessionId, 'refused');
      const reason = Object.hasOwn(DELIVERY_REFUSALS, delivered.code) ? DELIVERY_REFUSALS[delivered.code] : 'refused';
      return fail(res, 409, reason);
    }
    record(p, 'ask', found.sessionId, 'ok');
    res.status(202).json({ success: true, data: askView(opened.record, found, 'pending') });
  });

  router.get('/asks/:key', async (req, res) => {
    const p = peerOf(req, res);
    if (!p) return;
    const key = str(req.params.key);
    if (!ASK_KEY_RE.test(key)) return fail(res, 400, 'bad-key');
    if (!allowed(req, res, p, 'ask-status', null)) return;
    const rec = asks.book.get(p.id, key);
    if (!rec) {
      record(p, 'ask-status', null, 'not-found');
      return fail(res, 404, 'not-found');
    }
    // Shared now, not when it was asked: a session taken back answers nothing more.
    const session = deps.sessions().find((s) => s.sessionId === rec.sessionId && sees(p)(s)) ?? null;
    const prompt = session ? await asks.promptState(rec.sessionId, promptKeyOf(p.id, rec.key)).catch(() => null) : null;
    record(p, 'ask-status', rec.sessionId, 'ok');
    res.json({ success: true, data: askView(rec, session, prompt) });
  });

  return router;
}
