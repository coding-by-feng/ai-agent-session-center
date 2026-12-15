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
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import log from '../logger.js';
import type { Room, Session } from '../../src/types/index.js';
import type { NewPeerActivity, PeerActivityLog, PeerLevelStore, PeerOutcome } from './records.js';
import { PEER_LEVELS, levelAllows } from './records.js';
import { ASK_KEY_RE, ASK_TEXT_MAX, askProgress, promptKeyOf, type AskBook, type AskRecord, type PromptState } from './asks.js';
import { peerSessionDetail, peerSessionRow } from './view.js';
import { ACT_DONE, ActBody, actCall, type PeerCall } from './acts.js';

/** How the request reached this computer. Only `tailnet` and `https` are accepted on the peer routes. */
export type PeerChannel = 'local' | 'lan' | 'tailnet' | 'https' | 'public';

export interface PairedComputer {
  id: string;
  label: string;
  lastSeenAt: number | null;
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
  activity: PeerActivityLog;
  /** R2: asks. Absent (tests of R1, a build without them): the ask routes answer 404 as an older computer would. */
  asks?: PeerAskDeps;
  /** R3: acts (acts.ts). Absent: POST /sessions/:id/act answers 404 as an older computer would. */
  acts?: PeerActDeps;
}

export interface PeerActDeps {
  /** One loopback call to this server's own route as `mcp:peer:<computerId>`; its status and body. */
  call(computerId: string, call: PeerCall): Promise<{ status: number; data: unknown }>;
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

const LevelBody = z.object({ level: z.enum(PEER_LEVELS) }).strict();
const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const MIN_PREFIX = 6;
export const CENTRAL_NAME_MAX = 60;
/** Calls one paired computer may make here per minute; a central polling every few seconds stays well under it. */
export const PEER_REQUESTS_PER_MINUTE = 120;
const ACCEPTED_CHANNELS: ReadonlySet<PeerChannel> = new Set(['tailnet', 'https']);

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
    const computers = deps.pairedComputers().map((c) => ({
      computerId: c.id,
      label: c.label,
      level: deps.levels.levelOf(c.id),
      lastSeenAt: c.lastSeenAt,
      lastUsedAt: used.get(c.id) ?? null,
    }));
    res.json({ success: true, data: { computers } });
  });

  router.put('/computers/:computerId', ownerOnly, (req, res) => {
    const id = str(req.params.computerId);
    const parsed = LevelBody.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'level must be off, read or ask');
    const computer = deps.pairedComputers().find((c) => c.id === id);
    if (!computer) return fail(res, 404, 'No paired computer has that id.');
    try {
      deps.levels.set(computer.id, computer.label, parsed.data.level);
    } catch (err) {
      log.error('peer-control', `could not save the level: ${err instanceof Error ? err.message : String(err)}`);
      return fail(res, 500, 'Could not save the setting.');
    }
    res.json({ success: true, data: { computerId: computer.id, level: parsed.data.level } });
  });

  router.get('/activity', ownerOnly, (_req, res) => {
    res.json({ success: true, data: { activity: deps.activity.list() } });
  });

  // ---- a paired computer's central ----
  type Peer = { id: string; label: string; central: string };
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
    return { ...computer, central: centralNameOf(req) };
  };
  const record = (p: Peer, action: NewPeerActivity['action'], sessionId: string | null, outcome: PeerOutcome): void => {
    try {
      deps.activity.add({ computerId: p.id, label: p.label, central: p.central, action, sessionId, outcome });
    } catch (err) {
      log.warn('peer-control', `activity not recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  /** The level and channel rules; false when refused (and answered). */
  const allowed = (req: Request, res: Response, p: Peer, action: NewPeerActivity['action'], sessionId: string | null): boolean => {
    const needed = action === 'act' ? 'act' : action === 'ask' || action === 'ask-status' ? 'ask' : 'read';
    if (!levelAllows(deps.levels.levelOf(p.id), needed)) {
      record(p, action, sessionId, 'not-allowed');
      fail(res, 403, 'not-allowed');
      return false;
    }
    if (!ACCEPTED_CHANNELS.has(deps.channelOf(req))) {
      record(p, action, sessionId, 'insecure-channel');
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
    const shared = live.filter((s) => deps.canSee(s));
    const rooms = deps.rooms();
    record(p, 'list', null, 'ok');
    res.json({
      success: true,
      data: {
        level: deps.levels.levelOf(p.id),
        sessions: shared.map((s) => peerSessionRow(s, rooms)),
        hidden: live.length - shared.length,
      },
    });
  });

  router.get('/sessions/:id', (req, res) => {
    const p = peerOf(req, res);
    if (!p) return;
    const ref = str(req.params.id);
    if (!ID_RE.test(ref)) return fail(res, 400, 'bad-id');
    const shared = deps.sessions().filter((s) => deps.canSee(s));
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
    res.json({ success: true, data: { session: peerSessionDetail(found, deps.rooms()) } });
  });

  // ---- R3: acts (Dec 15 2026) ----
  const acts = deps.acts;
  if (acts) {
    router.post('/sessions/:id/act', async (req, res) => {
      const p = peerOf(req, res);
      if (!p) return;
      const ref = str(req.params.id);
      if (!ID_RE.test(ref)) return fail(res, 400, 'bad-id');
      const body = ActBody.safeParse(req.body);
      if (!body.success) return fail(res, 400, 'bad-act');
      const shared = deps.sessions().filter((s) => deps.canSee(s));
      const found = findShared(shared, ref);
      const sessionId = found && found !== 'ambiguous' ? found.sessionId : null;
      if (!allowed(req, res, p, 'act', sessionId)) return;
      if (found === 'ambiguous') {
        record(p, 'act', null, 'ambiguous');
        return fail(res, 409, 'ambiguous');
      }
      if (!found) {
        record(p, 'act', null, 'not-found');
        return fail(res, 404, 'not-found');
      }
      const planned = actCall(found.sessionId, body.data.action, body.data.args);
      if (!planned.ok) return fail(res, 400, 'bad-act');
      // A room move: only into a room whose every session this computer shares (or out of any room), so a move never
      // reveals or changes a room the caller can't see whole.
      if (body.data.action === 'room_move') {
        const roomId = (body.data.args as { roomId?: unknown }).roomId;
        if (typeof roomId === 'string') {
          const room = deps.rooms().find((r) => r.id === roomId);
          const all = deps.sessions();
          const hidden = room?.sessionIds.some((id) => {
            const s = all.find((x) => x.sessionId === id);
            return !s || !deps.canSee(s);
          });
          if (!room || hidden) {
            // A room it can't see whole answers like a missing one.
            record(p, 'act', found.sessionId, 'not-found');
            return fail(res, 404, 'not-found');
          }
        }
      }
      const answer = await acts.call(p.id, planned.call).catch(() => ({ status: 0, data: null }));
      if (answer.status < 200 || answer.status >= 300) {
        // Its own route declined (not started, a central's rails, a bad room): the caller hears only that it was refused.
        record(p, 'act', found.sessionId, 'refused');
        return fail(res, 409, 'refused');
      }
      record(p, 'act', found.sessionId, 'ok');
      res.json({ success: true, data: { sessionId: found.sessionId, action: body.data.action, done: ACT_DONE[body.data.action] } });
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
    const shared = deps.sessions().filter((s) => deps.canSee(s));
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
    const session = deps.sessions().find((s) => s.sessionId === rec.sessionId && deps.canSee(s)) ?? null;
    const prompt = session ? await asks.promptState(rec.sessionId, promptKeyOf(p.id, rec.key)).catch(() => null) : null;
    record(p, 'ask-status', rec.sessionId, 'ok');
    res.json({ success: true, data: askView(rec, session, prompt) });
  });

  return router;
}
