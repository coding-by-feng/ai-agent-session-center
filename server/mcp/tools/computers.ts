// tools/computers.ts — a global central's view of the person's OTHER computers (peer control R1, Dec 8 2026,
// docs/feature/server/peer-control.md): which paired computers there are, the sessions each one shares, and one of
// those sessions in detail. Read only.
//
// The way in is the desktop app's paired-computer link (server/peers/peerAccess.ts → electron/remote/peerAccess.ts):
// each computer is read at /api/peer-control with this computer's own signed-in session, and answers only when ITS
// owner has allowed this computer's centrals there (level `read`), only about sessions shared with other devices,
// only over Tailscale or HTTPS. Every call is written to that computer's activity log under this
// central's name.
//
// Given to global centrals only (registry.ts `toolsFor`), and each tool checks again. Everything another computer
// wrote (names, titles, folders, prompts, answers) is fenced as untrusted, and a refusal is AASC's own fixed words.

import { z } from 'zod';
import { peerAccess, type PeerAccess, type PeerInfo } from '../../peers/peerAccess.js';
import { findPeer, peerGet, type PeerRefusal, type PeerResult } from '../../peers/peerClient.js';
import type { ToolContext, ToolDef } from '../registry.js';
import { ToolError, type ToolErrorCode } from '../types.js';
import { defineTool, fence, oneLine, plain, plural } from './define.js';
import { ago } from './views.js';

const COMPUTER_REF = z
  .string()
  .min(1)
  .max(120)
  .describe('One of your other computers: its name as computer_list shows it (any case), or the start of its id.');

/** The id shape the other computer's route accepts (router.ts ID_RE): `..` or a slash never reaches the URL. */
const PEER_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

const PEER_SESSION_REF = z
  .string()
  .regex(PEER_ID_RE, 'letters, digits and . _ : - only')
  .describe('A session on that computer: its id, or the start of its id (6 or more characters; computer_session_list shows the short id).');

const LIST_HINT = 'computer_list names your other computers and says which ones allow this.';

function requireGlobal(ctx: ToolContext): void {
  if (ctx.central.kind !== 'global') {
    throw new ToolError('NOT_IN_SCOPE', 'Only a global central can reach your other computers.', 'Ask the person to use a global central for this.');
  }
}

function requireAccess(): PeerAccess {
  const access = peerAccess();
  if (!access) {
    throw new ToolError(
      'UNAVAILABLE',
      'This AASC reaches no other computer: only the desktop app holds your paired computers.',
      'Run this from a global central in the AASC desktop app.',
    );
  }
  return access;
}

/** What this central is called on the other computer's activity log. */
function centralName(ctx: ToolContext): string {
  const name = ctx.central.name?.trim();
  return name ? `global central ${oneLine(name, 40)}` : 'global central';
}

const source = (peer: PeerInfo): string => `computer:${plain(peer.id, 12)}`;
const peerName = (peer: PeerInfo): string => fence(source(peer), 'computer-name', peer.name);

/** AASC's own words for why a computer did not answer; `self` is this computer's name there. */
export function refusalWords(reason: PeerRefusal, self: string): string {
  switch (reason) {
    case 'pending':
      return 'still waiting for Allow on that computer';
    case 'revoked':
      return 'this computer was removed there; it has to be paired again';
    case 'offline':
      return 'no answer (asleep, off the network, or AASC is not running there)';
    case 'insecure':
      return 'reachable only over plain HTTP, which peer control refuses (it reads only over Tailscale or HTTPS); turn Tailscale on on both computers';
    case 'not-allowed':
      return (
        `its owner has not allowed this computer's centrals. On that computer, open the devices panel (the header's computer chip), ` +
        `find ${JSON.stringify(oneLine(self, 60))} under paired computers and tick "Its centrals can read shared sessions" ` +
        `(on a headless server: aasc-server peer-control allow <name>)`
      );
    case 'old-version':
      return 'its AASC has no peer control yet; update AASC there';
    case 'not-found':
      return 'no shared session there has that id';
    case 'ambiguous':
      return 'that start of an id matches more than one shared session there';
    case 'unknown':
      return 'no paired computer has that name';
    case 'error':
      return 'something went wrong (the details are in the AASC log)';
  }
}

const REFUSAL_CODES: Record<PeerRefusal, ToolErrorCode> = {
  pending: 'UNAVAILABLE',
  revoked: 'UNAVAILABLE',
  offline: 'UNAVAILABLE',
  insecure: 'UNAVAILABLE',
  'not-allowed': 'DENIED',
  'old-version': 'UNAVAILABLE',
  'not-found': 'NOT_FOUND',
  ambiguous: 'INVALID',
  unknown: 'NOT_FOUND',
  error: 'UPSTREAM',
};

function resolvePeer(access: PeerAccess, ref: string): PeerInfo {
  const found = findPeer(access.list(), ref);
  if (found === 'ambiguous') throw new ToolError('INVALID', 'That name matches more than one of your computers.', LIST_HINT);
  if (!found) throw new ToolError('NOT_FOUND', 'No paired computer has that name.', LIST_HINT);
  return found;
}

// Another computer's answer, checked field by field (Dec 8 2026 review): what reaches the model in `data` is either
// a value of a known shape (an id of the route's shape, a finite number, a boolean, a known CLI) or text that is
// fenced or `plain`ed below. A field of the wrong type becomes null/false; a row with an unusable id is dropped, so
// one malformed row never fails the whole list.
const num = z.number().finite().nullable().catch(null);
const text = (max: number) => z.string().max(max).nullable().catch(null);
const PeerRowSchema = z.object({
  id: z.string().regex(PEER_ID_RE),
  shortId: z.string().max(40).nullable().catch(null).optional(),
  title: z.string().max(2_000).catch(''),
  status: z.string().max(40).catch('unknown'),
  cli: z.enum(['claude', 'codex']).nullable().catch(null),
  project: text(1_000),
  room: text(500),
  model: text(120),
  effort: text(40),
  contextPct: num,
  needsYou: z.boolean().catch(false),
  queueCount: num,
  isCentral: z.boolean().catch(false),
  handsOff: z.boolean().catch(false),
  lastActivityAt: num,
});
const Said = z.object({ text: z.string().max(8_000), at: z.number().finite() }).nullable().catch(null);
const PeerDetailSchema = PeerRowSchema.extend({
  lastPrompt: Said,
  lastAnswer: Said,
  request: z
    .object({
      kind: z.string().max(40),
      tool: z.string().max(200),
      text: z.string().max(2_000).nullable(),
      options: z.array(z.string().max(200)).max(20).catch([]),
    })
    .nullable()
    .catch(null),
});
type PeerRow = z.infer<typeof PeerRowSchema>;

interface SessionsAnswer {
  sessions: PeerRow[];
  hidden: number;
}

/** A computer's shared sessions, checked for shape: another computer's answer is never trusted as typed. */
function sessionsOf(data: unknown): SessionsAnswer | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.sessions)) return null;
  const rows = d.sessions.slice(0, 500).flatMap((row) => {
    const parsed = PeerRowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
  const hidden = typeof d.hidden === 'number' && Number.isFinite(d.hidden) && d.hidden >= 0 ? Math.floor(d.hidden) : 0;
  return { sessions: rows, hidden };
}

const shortOf = (s: PeerRow): string => plain(s.shortId ?? s.id.slice(0, 8), 12);
const plainOrNull = (v: string | null, max: number): string | null => (v === null ? null : plain(v, max));

async function readSessions(access: PeerAccess, peer: PeerInfo, ctx: ToolContext, withEnded: boolean): Promise<PeerResult<SessionsAnswer>> {
  const r = await peerGet<unknown>({ access }, peer, withEnded ? '/sessions?ended=1' : '/sessions', centralName(ctx));
  if (!r.ok) return r;
  const answer = sessionsOf(r.data);
  return answer ? { ok: true, data: answer } : { ok: false, reason: 'error', message: 'unreadable answer' };
}

const isWaiting = (s: PeerRow): boolean => s.needsYou || s.status === 'approval' || s.status === 'input';

function sessionRow(peer: PeerInfo, s: PeerRow, now: number): string {
  const parts = [
    shortOf(s),
    JSON.stringify(oneLine(s.title, 80)),
    plain(s.status, 20),
    ...(s.model ? [plain(s.model, 40)] : []),
    ...(isWaiting(s) ? ['needs you'] : []),
    ...(s.room ? [`room ${JSON.stringify(oneLine(s.room, 40))}`] : []),
    ...(typeof s.lastActivityAt === 'number' ? [`active ${ago(now - s.lastActivityAt)}`] : []),
  ];
  return `${peer.name} · ${parts.join(' · ')}`;
}

// ---------------------------------------------------------------------------
// computer_list
// ---------------------------------------------------------------------------

const computerList = defineTool({
  name: 'computer_list',
  toolset: 'sessions',
  title: 'List my other computers',
  description:
    'Lists the person’s other computers that this AASC is paired with (by link or through the AASC Cloud account) and asks each one, at ' +
    'once, whether it lets this computer’s centrals read it: allowed (with how many sessions it shares and how many need the person), ' +
    'not allowed yet (its owner must turn it on there), offline, or waiting for Allow. Global centrals only. Read it before ' +
    'computer_session_list when you do not know the computer names.',
  risk: 'read',
  phase: 1,
  input: {},
  async run(_args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peers = access.list();
    const self = access.selfName();
    if (peers.length === 0) {
      return {
        data: { count: 0, computers: [] },
        summary: 'This computer is paired with no other computer. The person pairs one from the devices panel (Remote computers).',
      };
    }
    const results = await Promise.all(peers.map((p) => readSessions(access, p, ctx, false)));
    const computers = peers.map((peer, i) => {
      const r = results[i];
      const base = { id: peer.id, name: fence(source(peer), 'computer-name', peer.name), pairedBy: peer.origin };
      if (!r.ok) return { ...base, allowed: false, state: r.reason, reason: refusalWords(r.reason, self) };
      const sessions = r.data.sessions;
      return {
        ...base,
        allowed: true,
        state: 'online' as const,
        sharedSessions: sessions.length,
        needsYou: sessions.filter(isWaiting).length,
        notShared: r.data.hidden,
      };
    });
    const rows = computers.map((c, i) => {
      const peer = peers[i];
      if (!c.allowed) return `${peer.name} · ${'reason' in c ? c.reason : ''}`;
      const shared = 'sharedSessions' in c ? c.sharedSessions : 0;
      const waiting = 'needsYou' in c ? c.needsYou : 0;
      const hidden = 'notShared' in c ? c.notShared : 0;
      return `${peer.name} · allowed · ${plural(shared, 'shared session')}${waiting ? ` (${waiting} need${waiting === 1 ? 's' : ''} you)` : ''}${hidden ? ` · ${hidden} not shared` : ''}`;
    });
    const allowed = computers.filter((c) => c.allowed).length;
    const lead = `${plural(peers.length, 'other computer')}, ${allowed} letting this computer's centrals read it.`;
    return { data: { count: computers.length, computers }, summary: `${lead}\n${fence('aasc', 'computers', rows.join('\n'))}` };
  },
});

// ---------------------------------------------------------------------------
// computer_session_list
// ---------------------------------------------------------------------------

const computerSessionList = defineTool({
  name: 'computer_session_list',
  toolset: 'sessions',
  title: 'List sessions on my other computers',
  description:
    'Lists the sessions the person’s other computers share with other devices, newest activity first: computer, short id, title, ' +
    'status, model, whether it needs the person, room. `computer` limits it to one; otherwise every computer that allows this is ' +
    'asked at once, and one that does not answer is listed with the reason. Sessions a computer does not share are only counted. ' +
    'Global centrals only. Read only: nothing here changes a session.',
  risk: 'read',
  phase: 1,
  input: {
    computer: COMPUTER_REF.optional(),
    needsYou: z.boolean().optional().describe('Only sessions waiting on the person.'),
    includeEnded: z.boolean().optional().describe('Include ended sessions (left out by default).'),
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const self = access.selfName();
    const peers = args.computer === undefined ? access.list() : [resolvePeer(access, args.computer)];
    const results = await Promise.all(peers.map((p) => readSessions(access, p, ctx, args.includeEnded === true)));
    const now = ctx.now();
    const listed: { peer: PeerInfo; session: PeerRow }[] = [];
    const unanswered: { computer: string; state: PeerRefusal; reason: string }[] = [];
    let hidden = 0;
    peers.forEach((peer, i) => {
      const r = results[i];
      if (!r.ok) {
        unanswered.push({ computer: peerName(peer), state: r.reason, reason: refusalWords(r.reason, self) });
        return;
      }
      hidden += r.data.hidden;
      for (const session of r.data.sessions) if (args.needsYou !== true || isWaiting(session)) listed.push({ peer, session });
    });
    listed.sort((a, b) => (b.session.lastActivityAt ?? 0) - (a.session.lastActivityAt ?? 0));
    const sessions = listed.map(({ peer, session }) => ({
      computer: peerName(peer),
      computerId: peer.id,
      id: session.id,
      shortId: shortOf(session),
      title: fence(source(peer), 'title', session.title),
      status: plain(session.status, 20),
      cli: session.cli,
      model: plainOrNull(session.model, 40),
      effort: plainOrNull(session.effort, 20),
      room: session.room === null ? null : fence(source(peer), 'room-name', session.room),
      project: session.project === null ? null : fence(source(peer), 'folder', session.project),
      needsYou: isWaiting(session),
      queueCount: session.queueCount,
      isCentral: session.isCentral,
      handsOff: session.handsOff,
      lastActivityAt: session.lastActivityAt,
    }));
    const data = { count: sessions.length, sessions, notShared: hidden, unanswered };
    const lines: string[] = [];
    if (sessions.length > 0) {
      lines.push(fence('computers', 'session-cards', listed.map(({ peer, session }) => sessionRow(peer, session, now)).join('\n')));
    }
    for (const u of unanswered) lines.push(`${u.computer}: ${u.reason}`);
    const lead =
      sessions.length === 0 && unanswered.length === peers.length && peers.length > 0
        ? 'No computer answered.'
        : `${plural(sessions.length, 'shared session')} on ${plural(peers.length - unanswered.length, 'computer')}${hidden ? ` (${hidden} not shared, not listed)` : ''}.`;
    return { data, summary: [lead, ...lines].join('\n') };
  },
});

// ---------------------------------------------------------------------------
// computer_session_get
// ---------------------------------------------------------------------------

const computerSessionGet = defineTool({
  name: 'computer_session_get',
  toolset: 'sessions',
  title: 'A session on another computer',
  description:
    'One session that another of the person’s computers shares: its card (status, model, effort, context, room, folder, queue), its ' +
    'last prompt and last answer (each cut to 4 000 characters) and the request it waits on, if any. Global centrals only. Read only: ' +
    'to act on it, tell the person.',
  risk: 'read',
  phase: 1,
  input: { computer: COMPUTER_REF, id: PEER_SESSION_REF },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    const r = await peerGet<{ session?: unknown }>({ access }, peer, `/sessions/${encodeURIComponent(args.id)}`, centralName(ctx));
    if (!r.ok) {
      throw new ToolError(REFUSAL_CODES[r.reason], `That computer: ${refusalWords(r.reason, access.selfName())}.`, LIST_HINT);
    }
    const parsed = PeerDetailSchema.safeParse(r.data && typeof r.data === 'object' ? r.data.session : null);
    if (!parsed.success) throw new ToolError('UPSTREAM', 'That computer answered with nothing readable.', 'Try it once more.');
    const s = parsed.data;
    const src = `${source(peer)}:session:${shortOf(s)}`;
    const data = {
      computer: peerName(peer),
      computerId: peer.id,
      id: s.id,
      shortId: shortOf(s),
      title: fence(src, 'title', s.title),
      status: plain(s.status, 20),
      cli: s.cli,
      model: plainOrNull(s.model, 40),
      effort: plainOrNull(s.effort, 20),
      contextPct: s.contextPct,
      room: s.room === null ? null : fence(src, 'room-name', s.room),
      project: s.project === null ? null : fence(src, 'folder', s.project),
      queueCount: s.queueCount,
      isCentral: s.isCentral,
      handsOff: s.handsOff,
      lastActivityAt: s.lastActivityAt,
      lastPrompt: s.lastPrompt ? { text: fence(src, 'prompt', s.lastPrompt.text), at: s.lastPrompt.at } : null,
      lastAnswer: s.lastAnswer ? { text: fence(src, 'answer', s.lastAnswer.text), at: s.lastAnswer.at } : null,
      request: s.request
        ? {
            kind: plain(s.request.kind, 20),
            tool: fence(src, 'tool', s.request.tool),
            text: s.request.text === null ? null : fence(src, 'request', s.request.text),
            options: s.request.options.map((o) => fence(src, 'option', o)),
          }
        : null,
    };
    const now = ctx.now();
    const lines = [
      `${fence(src, 'session-card', sessionRow(peer, s, now))}`,
      ...(data.request ? [`Waiting on the person: ${data.request.kind} for ${data.request.tool}${data.request.text ? `: ${data.request.text}` : ''}`] : []),
      ...(data.lastPrompt ? [`Last prompt (${ago(now - data.lastPrompt.at)}): ${data.lastPrompt.text}`] : []),
      ...(data.lastAnswer ? [`Last answer (${ago(now - data.lastAnswer.at)}): ${data.lastAnswer.text}`] : []),
    ];
    return { data, summary: lines.join('\n') };
  },
});

export const computerTools: readonly ToolDef[] = [computerList, computerSessionList, computerSessionGet];

/** The tools only a global central is given (registry.ts `toolsFor`). */
export const GLOBAL_ONLY_TOOLS: ReadonlySet<string> = new Set(computerTools.map((t) => t.name));
