// tools/computers.ts — a global central's view of the person's OTHER computers (peer control R1, Dec 8 2026,
// docs/feature/server/peer-control.md): which paired computers there are, the sessions each one shares, and one of
// those sessions in detail. R2 (Dec 10 2026) adds an ask: send one shared session there a question or instruction
// (computer_session_ask, when that computer's owner allowed `ask`) and wait for its own answer (computer_ask_wait).
//
// The way in is the desktop app's paired-computer link (server/peers/peerAccess.ts → electron/remote/peerAccess.ts):
// each computer is read at /api/peer-control with this computer's own signed-in session, and answers only when ITS
// owner has allowed this computer's centrals there (level `read`), only about sessions shared with other devices,
// only over Tailscale or HTTPS. Every call is written to that computer's activity log under this
// central's name.
//
// Given to global centrals only (registry.ts `toolsFor`), and each tool checks again. Everything another computer
// wrote (names, titles, folders, prompts, answers) is fenced as untrusted, and a refusal is AASC's own fixed words.

import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { peerAccess, type PeerAccess, type PeerInfo } from '../../peers/peerAccess.js';
import { markAskReported, noteAsk } from '../../peers/askWatch.js';
import { findPeer, peerGet, peerPost, type PeerRefusal, type PeerResult } from '../../peers/peerClient.js';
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
        `its owner has not allowed this computer's centrals. On that computer, open Settings → Account, ` +
        `find ${JSON.stringify(oneLine(self, 60))} under Devices and set "Its centrals can" to "Watch shared sessions" ` +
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
    case 'dialog':
      return 'that session is waiting for an answer to a question or an approval, so nothing was sent; it needs the person there';
    case 'busy':
      return 'another prompt is already waiting to be typed into that session; nothing was sent, try again in a moment';
    case 'not-running':
      return 'its agent is not running or not ready, so nothing was sent';
    case 'person-driving':
      return 'someone is working in that session right now, so nothing was sent';
    case 'key-reused':
    case 'refused':
      return 'that computer would not type it, so nothing was sent';
    case 'bad-request':
      return 'that computer refused the arguments, so nothing ran';
    case 'error':
      return 'something went wrong (the details are in the AASC log)';
  }
}

/** Why an ask was refused for want of the `ask` level: the words differ from a read's. */
function askNotAllowed(self: string): string {
  return (
    `its owner has not allowed this computer's centrals to ask its sessions. On that computer, open Settings → Account, ` +
    `find ${JSON.stringify(oneLine(self, 60))} under Devices and set "Its centrals can" to "…and send prompts and commands" ` +
    `(on a headless server: aasc-server peer-control allow-ask <name>)`
  );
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
  dialog: 'BUSY',
  busy: 'BUSY',
  'not-running': 'UNAVAILABLE',
  'person-driving': 'HUMAN_ACTIVE',
  'key-reused': 'INVALID',
  refused: 'DENIED',
  'bad-request': 'INVALID',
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
  /** Its queue, with the item ids an act names. Absent from an older computer. */
  queue: z.array(z.object({ id: z.number().finite(), text: z.string().max(2_000), paused: z.boolean() })).max(50).catch([]),
  request: z
    .object({
      id: z.string().regex(PEER_ID_RE).nullable().catch(null),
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
        summary: 'This computer is paired with no other computer. The person pairs one with “+ Add a device” in the devices panel or Settings → Account.',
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
    'last prompt and last answer (each cut to 4 000 characters), its queued prompts and the request it waits on, if any, with the ids ' +
    'computer_session_act takes. Global centrals only. Read only.',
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
            id: s.request.id,
            kind: plain(s.request.kind, 20),
            tool: fence(src, 'tool', s.request.tool),
            text: s.request.text === null ? null : fence(src, 'request', s.request.text),
            options: s.request.options.map((o) => fence(src, 'option', o)),
          }
        : null,
      queue: s.queue.map((q) => ({ itemId: q.id, text: fence(src, 'queued-prompt', q.text), paused: q.paused })),
    };
    const now = ctx.now();
    const lines = [
      `${fence(src, 'session-card', sessionRow(peer, s, now))}`,
      ...(data.request ? [`Waiting on the person${data.request.id ? ` (request ${data.request.id})` : ''}: ${data.request.kind} for ${data.request.tool}${data.request.text ? `: ${data.request.text}` : ''}`] : []),
      ...(data.lastPrompt ? [`Last prompt (${ago(now - data.lastPrompt.at)}): ${data.lastPrompt.text}`] : []),
      ...(data.lastAnswer ? [`Last answer (${ago(now - data.lastAnswer.at)}): ${data.lastAnswer.text}`] : []),
      ...data.queue.map((q) => `Queued, item ${q.itemId}${q.paused ? ' (paused)' : ''}: ${q.text}`),
    ];
    return { data, summary: lines.join('\n') };
  },
});

// ---------------------------------------------------------------------------
// R2: computer_session_ask, computer_ask_wait
// ---------------------------------------------------------------------------

/** The longest one computer_ask_wait call waits; a call again keeps waiting. */
export const ASK_WAIT_MAX_SEC = 50;
/** How often a wait asks that computer (3 keys at this pace stay far under its 120 calls a minute). */
export const ASK_POLL_MS = 4_000;
/** The same ask from the same central within this window is the same ask: a retried call never types twice. */
export const ASK_SAME_WINDOW_MS = 10 * 60_000;
const ASK_KEY_RE = /^[A-Za-z0-9._:-]{8,40}$/;
const ASK_END_STATES: ReadonlySet<string> = new Set(['answered', 'superseded', 'stopped', 'failed']);

/** One ask's key: the central, the computer, the session, the text and a 10-minute window, hashed. */
export function askKeyOf(centralId: string, peerId: string, sessionId: string, text: string, now: number): string {
  const bucket = Math.floor(now / ASK_SAME_WINDOW_MS);
  return `ask-${createHash('sha256').update(`${centralId}\u0000${peerId}\u0000${sessionId}\u0000${text.trim()}\u0000${bucket}`).digest('hex').slice(0, 24)}`;
}

const AskViewSchema = z.object({
  key: z.string().regex(ASK_KEY_RE),
  session: z.object({ id: z.string().regex(PEER_ID_RE), title: z.string().max(2_000).nullable().catch(null) }),
  state: z.enum(['queued', 'delivered', 'answered', 'superseded', 'stopped', 'failed']),
  deliveredAt: num,
  answer: z.object({ text: z.string().max(8_000), at: z.number().finite() }).nullable().catch(null),
  why: z.string().max(40).nullable().catch(null),
});
type AskView = z.infer<typeof AskViewSchema>;

/** What the person hears for an ask's state (a voice central reads it out). */
export function askStateWords(state: AskView['state'], why: string | null): string {
  switch (state) {
    case 'queued':
      return 'sent to that computer; it is typing it in';
    case 'delivered':
      return 'delivered: the session took it and is still working on it';
    case 'answered':
      return 'answered';
    case 'superseded':
      return 'someone sent that session another prompt before it answered, so its answer is not to this question';
    case 'stopped':
      return why === 'not-shared' ? 'that session is no longer shared, so its answer cannot be read' : 'stopped there before it was sent (someone took the session, or it went hands-off)';
    case 'failed':
      return why === 'lost' ? 'that computer no longer knows this ask (AASC restarted there)' : 'it could not be typed into that session';
  }
}

function askData(peer: PeerInfo, v: AskView) {
  const src = `${source(peer)}:session:${plain(v.session.id.slice(0, 8), 12)}`;
  return {
    computer: peerName(peer),
    computerId: peer.id,
    key: v.key,
    sessionId: v.session.id,
    title: v.session.title === null ? null : fence(src, 'title', v.session.title),
    state: v.state,
    meaning: askStateWords(v.state, v.why),
    deliveredAt: v.deliveredAt,
    answer: v.answer ? { text: fence(src, 'answer', v.answer.text), at: v.answer.at } : null,
  };
}

const computerSessionAsk = defineTool({
  name: 'computer_session_ask',
  toolset: 'sessions',
  title: 'Ask a session on another computer',
  description:
    'Sends one question or instruction to a session another of the person’s computers shares, typed there as a prompt by that ' +
    'computer’s own AASC (its rules hold: never into an open dialog, never while a person drives it, never into a hands-off ' +
    'session). Needs that computer’s owner to have allowed asks. Returns a key at once: the ask is delivered when the session ' +
    'takes it and answered when the session answers; computer_ask_wait waits for that. The same text to the same session ' +
    'within 10 minutes is the same ask and is never typed twice. Find the session with computer_session_list first; if more than ' +
    'one fits the person’s words, ask them which (name up to 3), never guess. An instruction (anything that changes work, as ' +
    'opposed to a question) goes only after the person has heard it read back and said yes. Global centrals only.',
  risk: 'steers',
  phase: 2,
  input: {
    computer: COMPUTER_REF,
    id: PEER_SESSION_REF,
    text: z.string().min(1).max(4_000).describe('The question or instruction, in the person’s words; up to 4 000 characters.'),
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    const text = args.text.trim();
    if (text === '') throw new ToolError('INVALID', 'There is nothing to ask.', 'Say what to ask the session.');
    const key = askKeyOf(ctx.central.centralId, peer.id, args.id, text, ctx.now());
    const r = await peerPost<unknown>({ access }, peer, `/sessions/${encodeURIComponent(args.id)}/ask`, { text, key }, centralName(ctx));
    if (!r.ok) {
      const self = access.selfName();
      const words = r.reason === 'not-allowed' ? askNotAllowed(self) : r.reason === 'old-version' ? 'its AASC cannot take asks yet; update AASC there' : refusalWords(r.reason, self);
      throw new ToolError(REFUSAL_CODES[r.reason], `Not sent. That computer: ${words}.`, LIST_HINT);
    }
    const parsed = AskViewSchema.safeParse(r.data);
    if (!parsed.success) throw new ToolError('UPSTREAM', 'That computer took the ask but answered with nothing readable.', `computer_ask_wait with key ${key} may still read it.`);
    const data = askData(peer, parsed.data);
    noteAsk({
      centralId: ctx.central.centralId,
      peerId: peer.id,
      computer: oneLine(peer.name, 60),
      key: data.key,
      sessionTitle: oneLine(parsed.data.session.title ?? 'a session', 80),
      at: ctx.now(),
    });
    return {
      data,
      summary: `Sent to ${peer.name}: ${data.meaning}. Key ${data.key}; call computer_ask_wait with it for the session's answer.`,
    };
  },
});

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(() => {
      signal.removeEventListener('abort', done);
      resolve();
    }, ms);
    const done = (): void => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
  });

const computerAskWait = defineTool({
  name: 'computer_ask_wait',
  toolset: 'sessions',
  title: 'Wait for an answer from another computer',
  description:
    'Waits for asks sent with computer_session_ask to be answered, up to `timeoutSec` (at most 50; call again to keep waiting), ' +
    'and returns each one’s state: queued, delivered (still working), answered (with the session’s own answer, cut to 4 000 ' +
    'characters), superseded (someone else prompted it first), stopped or failed. Delivered is not answered: say which. ' +
    'Global centrals only. Read only.',
  risk: 'read',
  phase: 2,
  input: {
    computer: COMPUTER_REF,
    keys: z.array(z.string().regex(ASK_KEY_RE)).min(1).max(3).describe('The keys computer_session_ask returned, 1 to 3, all to that computer.'),
    timeoutSec: z.number().int().min(0).max(ASK_WAIT_MAX_SEC).default(30).describe(`How long to wait, 0 to ${ASK_WAIT_MAX_SEC} seconds.`),
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    const deadline = ctx.now() + args.timeoutSec * 1_000;
    const latest = new Map<string, ReturnType<typeof askData> | { key: string; state: 'unknown'; meaning: string }>();
    for (;;) {
      const open = args.keys.filter((k) => {
        const v = latest.get(k);
        return !v || !ASK_END_STATES.has(v.state) && v.state !== 'unknown';
      });
      for (const key of open) {
        const r = await peerGet<unknown>({ access }, peer, `/asks/${encodeURIComponent(key)}`, centralName(ctx));
        if (!r.ok) {
          if (r.reason === 'not-found') latest.set(key, { key, state: 'unknown', meaning: 'that computer does not know this ask (AASC restarted there, or it was never sent)' });
          else throw new ToolError(REFUSAL_CODES[r.reason], `That computer: ${refusalWords(r.reason, access.selfName())}.`, 'Call computer_ask_wait again later.');
          continue;
        }
        const parsed = AskViewSchema.safeParse(r.data);
        if (parsed.success) {
          latest.set(key, askData(peer, parsed.data));
          if (ASK_END_STATES.has(parsed.data.state)) markAskReported(peer.id, key);
        }
      }
      const pending = args.keys.filter((k) => {
        const v = latest.get(k);
        return !v || (v.state !== 'unknown' && !ASK_END_STATES.has(v.state));
      });
      if (pending.length === 0 || ctx.now() >= deadline || ctx.signal.aborted) break;
      await sleep(Math.min(ASK_POLL_MS, Math.max(0, deadline - ctx.now())), ctx.signal);
    }
    const asks = args.keys.map((k) => latest.get(k) ?? { key: k, state: 'unknown' as const, meaning: 'no readable answer from that computer yet' });
    const still = asks.filter((a) => !ASK_END_STATES.has(a.state) && a.state !== 'unknown').length;
    const lines = asks.map((a) => {
      const answer = 'answer' in a && a.answer ? `\n${a.answer.text}` : '';
      return `${a.key}: ${a.meaning}${answer}`;
    });
    const lead = still > 0 ? `${plural(still, 'ask')} still going after ${args.timeoutSec} s; call computer_ask_wait again to keep waiting.` : 'Done.';
    return { data: { computer: peerName(peer), asks }, summary: [lead, ...lines].join('\n') };
  },
});

// ---------------------------------------------------------------------------
// R3: computer_session_act (Dec 15 2026)
// ---------------------------------------------------------------------------

function actNotAllowed(self: string): string {
  return (
    `its owner has not allowed this computer's centrals to act on its sessions. On that computer, open Settings → Account, ` +
    `find ${JSON.stringify(oneLine(self, 60))} under Devices and set "Its centrals can" to "…and pin, rename, queue, answer" ` +
    `(or run aasc-server peer-control allow-act there)`
  );
}

const ACT_ACTIONS = [
  'queue_add', 'queue_edit', 'queue_move', 'queue_remove', 'queue_pause', 'interrupt', 'set_title', 'set_remark', 'set_alert_level',
  'room_move', 'pin', 'proceed', 'model', 'effort', 'answer',
] as const;
const END_ACTIONS = ['kill', 'archive', 'restart', 'switch_agent'] as const;

const ActDoneSchema = z.object({
  sessionId: z.string().regex(PEER_ID_RE),
  action: z.enum([...ACT_ACTIONS, ...END_ACTIONS]),
  done: z.string().max(80),
});

const computerSessionAct = defineTool({
  name: 'computer_session_act',
  toolset: 'sessions',
  title: 'Act on a session on another computer',
  description:
    'Does one thing to a session another of the person’s computers shares, through that computer’s own AASC and its rules: ' +
    'queue_add {text} (a paused queue item), interrupt {} (Esc: stops its turn), set_title {title}, set_remark {remark}, ' +
    'set_alert_level {level: silent…urgent or null}, room_move {roomId or null}, pin {pinned}, proceed {} (types “proceed”), ' +
    'model {model}, effort {effort}, queue_edit {itemId, text}, queue_move {itemId, to}, queue_remove {itemId}, queue_pause ' +
    '{itemId, paused}, answer {requestId, choice: allow_once, deny or option, optionIndex}. computer_session_get shows the item ' +
    'and request ids. Needs that computer’s owner to have allowed acting. It never answers “always allow”; ' +
    'computer_session_end ends or restarts one, computer_session_start starts one. Find the session with computer_session_list ' +
    'first; anything that changes work goes only after the person said yes. Global centrals only.',
  risk: 'steers',
  phase: 2,
  input: {
    computer: COMPUTER_REF,
    id: PEER_SESSION_REF,
    action: z.enum(ACT_ACTIONS).describe('What to do.'),
    args: z.record(z.string(), z.unknown()).optional().describe('The action’s arguments, as listed above ({} for interrupt).'),
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    // As request_answer here: a central never widens what a session may do for good.
    if (args.action === 'answer' && !['allow_once', 'deny', 'option'].includes(String(args.args?.choice))) {
      throw new ToolError('INVALID', 'A central answers a request allow_once, deny or option.', 'There is no always-allow: ask the person for that.');
    }
    return act(ctx, access, peer, args.id, args.action, args.args ?? {}, actNotAllowed(access.selfName()));
  },
});

/**
 * Acts that would happen twice if sent twice. One that got no answer keeps its key, so the same act again is a retry and
 * that computer replays what it did; an answered one is over, and the next is a new act. The others name a state (a
 * title, a pin), so repeating one is harmless.
 */
const ONCE_ACTS: ReadonlySet<string> = new Set(['queue_add', 'proceed', 'answer', 'restart', 'switch_agent']);
/** Shorter than that computer keeps a key's answer (ACT_KEY_TTL_MS, 10 minutes). */
const UNANSWERED_FOR_MS = 5 * 60_000;
const unanswered = new Map<string, { key: string; at: number }>();
function actKeyOf(ctx: ToolContext, peerId: string, id: string, action: string, args: Record<string, unknown>): { key: string; answered: () => void } | null {
  if (!ONCE_ACTS.has(action)) return null;
  const now = ctx.now();
  for (const [old, sent] of unanswered) if (now - sent.at > UNANSWERED_FOR_MS) unanswered.delete(old);
  const same = createHash('sha256').update(JSON.stringify([ctx.central.centralId, peerId, id, action, args])).digest('hex');
  const sent = unanswered.get(same) ?? { key: `act-${randomUUID()}`.slice(0, 40), at: now };
  unanswered.set(same, sent);
  return { key: sent.key, answered: () => unanswered.delete(same) };
}

/** One act on that computer, and what it said it did. */
async function act(ctx: ToolContext, access: PeerAccess, peer: PeerInfo, id: string, action: string, args: Record<string, unknown>, notAllowed: string) {
  const once = actKeyOf(ctx, peer.id, id, action, args);
  const r = await peerPost<unknown>({ access }, peer, `/sessions/${encodeURIComponent(id)}/act`, { action, args, ...(once ? { key: once.key } : {}) }, centralName(ctx));
  if (r.ok || (r.reason !== 'offline' && r.reason !== 'error')) once?.answered();
  if (!r.ok) {
    // The connection ended before an answer: it may have been done all the same.
    if (r.reason === 'offline') {
      throw new ToolError('UNAVAILABLE', `No answer from that computer, so it may or may not have been done: ${refusalWords(r.reason, access.selfName())}.`, 'Look with computer_session_get before trying again.');
    }
    const words = r.reason === 'not-allowed' ? notAllowed : r.reason === 'old-version' ? 'its AASC cannot be acted on yet; update AASC there' : refusalWords(r.reason, access.selfName());
    throw new ToolError(REFUSAL_CODES[r.reason], `Not done. That computer: ${words}.`, LIST_HINT);
  }
  const parsed = ActDoneSchema.safeParse(r.data);
  if (!parsed.success) throw new ToolError('UPSTREAM', 'That computer answered with nothing readable.', 'computer_session_get shows the session as it is now.');
  return {
    data: { computer: peerName(peer), computerId: peer.id, sessionId: parsed.data.sessionId, action: parsed.data.action, done: parsed.data.done },
    summary: `${peer.name}: ${parsed.data.done}.`,
  };
}

// ---------------------------------------------------------------------------
// Full control (Dec 31 2026): computer_session_end, computer_session_start. Both ask the person here first.
// ---------------------------------------------------------------------------

const levelWords = (self: string, level: string, command: string): string =>
  `its owner has not allowed this computer's centrals to do that. On that computer, open Settings → Account, find ` +
  `${JSON.stringify(oneLine(self, 60))} under Devices and set "Its centrals can" to ${JSON.stringify(level)} (or run aasc-server peer-control ${command} there)`;

const END_WORDS: Readonly<Record<(typeof END_ACTIONS)[number], string>> = {
  kill: 'end', archive: 'end and archive', restart: 'restart', switch_agent: 'switch the agent of',
};

function requireAgent(args: { action: string; agent?: string }): void {
  if (args.action === 'switch_agent' && args.agent === undefined) throw new ToolError('INVALID', 'switch_agent needs the agent to switch to.', 'Pass agent.');
}

const computerSessionEnd = defineTool({
  name: 'computer_session_end',
  toolset: 'sessions',
  title: 'End or restart a session on another computer',
  description:
    'Ends (kill), archives, restarts or switches the agent of a session on another of the person’s computers, through that ' +
    'computer’s own AASC. It always asks the person first. switch_agent needs `agent`. Give the whole session id that ' +
    'computer_session_list returns, not the short one. Needs that computer’s owner to have allowed ending and restarting. ' +
    'Global centrals only.',
  risk: 'destructive',
  phase: 5,
  askEveryTime: true,
  input: {
    computer: COMPUTER_REF,
    id: PEER_SESSION_REF,
    action: z.enum(END_ACTIONS).describe('What to do.'),
    agent: z.enum(['claude', 'codex', 'opencode', 'antigravity']).optional().describe('For switch_agent: the agent it goes on with.'),
  },
  async confirm(args, ctx) {
    requireGlobal(ctx);
    requireAgent(args);
    // Read there, so the person is asked about the session as it is, under its own name.
    const target = await sharedSessionForLink(ctx, args.computer, args.id);
    const to = args.action === 'switch_agent' ? ` to ${args.agent}` : '';
    return {
      summary: `${END_WORDS[args.action]} the session ${JSON.stringify(oneLine(target.title, 80))} (${plain(target.sessionId, 12)}) on ${JSON.stringify(oneLine(target.computer, 40))}${to}`,
      fingerprint: `${target.computerId}:${target.sessionId}:${args.action}${to}`,
    };
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    requireAgent(args);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    const target = await sharedSessionForLink(ctx, args.computer, args.id);
    const refused = levelWords(access.selfName(), '…and end or restart them', 'allow-manage <name>');
    return act(ctx, access, peer, target.sessionId, args.action, args.action === 'switch_agent' ? { to: args.agent } : {}, refused);
  },
});

const computerSessionStart = defineTool({
  name: 'computer_session_start',
  toolset: 'sessions',
  title: 'Start a session on another computer',
  description:
    'Starts a Claude Code or Codex session in a folder on another of the person’s computers. It always asks the person first. ' +
    'Needs that computer’s owner to have given this computer’s centrals Full control. The folder is a whole path there: ' +
    'computer_session_list shows the ones its sessions use. Then give it work with computer_session_ask. Global centrals only.',
  risk: 'destructive',
  phase: 5,
  askEveryTime: true,
  input: {
    computer: COMPUTER_REF,
    folder: z.string().min(1).max(4_096).describe('The folder there, as a whole path.'),
    agent: z.enum(['claude', 'codex']).default('claude').describe('Which agent.'),
  },
  confirm(args, ctx) {
    requireGlobal(ctx);
    const peer = resolvePeer(requireAccess(), args.computer);
    const folder = args.folder.length > 160 ? `…${args.folder.slice(-159)}` : args.folder;
    return {
      summary: `start a ${args.agent} session on ${JSON.stringify(oneLine(peer.name, 40))} in ${JSON.stringify(oneLine(folder, 160))}`,
      fingerprint: `${peer.id}:${args.agent}:${args.folder}`,
    };
  },
  async run(args, ctx) {
    requireGlobal(ctx);
    const access = requireAccess();
    const peer = resolvePeer(access, args.computer);
    const r = await peerPost<unknown>({ access }, peer, '/start', { folder: args.folder, agent: args.agent }, centralName(ctx));
    if (!r.ok) {
      // A computer that gave no Full control, and one too old to know it, both answer that there is no such route.
      const words = r.reason === 'not-allowed' || r.reason === 'not-found'
        ? `${levelWords(access.selfName(), 'Full control', 'allow-full <name>')}, or the folder is not there or may not hold a session`
        : r.reason === 'busy' ? 'this computer has started as many sessions there as one hour allows'
        : r.reason === 'old-version' ? 'its AASC cannot start sessions for another computer yet; update AASC there' : refusalWords(r.reason, access.selfName());
      throw new ToolError(REFUSAL_CODES[r.reason], `Not started. That computer: ${words}.`, LIST_HINT);
    }
    const parsed = z.object({ sessionId: z.string().regex(PEER_ID_RE) }).safeParse(r.data);
    if (!parsed.success) throw new ToolError('UPSTREAM', 'That computer answered with nothing readable.', 'computer_session_list shows whether it started.');
    return {
      data: { computer: peerName(peer), computerId: peer.id, sessionId: parsed.data.sessionId, agent: args.agent },
      summary: `Started a ${args.agent} session on ${peer.name}: ${parsed.data.sessionId}. It takes a moment to be ready; its id changes once its agent reports in, so find it again with computer_session_list.`,
    };
  },
});

// ---------------------------------------------------------------------------
// For agenda links (Dec 20 2026, agendaLinks.ts): a session another computer shares, and a paired computer by name.
// ---------------------------------------------------------------------------

/** One of the person's other computers, by name or the start of its id: global centrals only. */
export function pairedComputerFor(ctx: ToolContext, ref: string): { id: string; name: string } {
  requireGlobal(ctx);
  const peer = resolvePeer(requireAccess(), ref);
  return { id: peer.id, name: peer.name };
}

/**
 * A session that computer shares, read there (its full id and title), to link to an agenda task. The title is that
 * computer's text: agenda_list fences it on the way back out. Global centrals only.
 */
export async function sharedSessionForLink(
  ctx: ToolContext,
  computerRef: string,
  sessionRef: string,
): Promise<{ computerId: string; computer: string; sessionId: string; title: string }> {
  requireGlobal(ctx);
  if (!PEER_ID_RE.test(sessionRef)) throw new ToolError('INVALID', 'A session id has letters, digits and . _ : - only.', 'computer_session_list shows the ids.');
  const access = requireAccess();
  const peer = resolvePeer(access, computerRef);
  const r = await peerGet<{ session?: unknown }>({ access }, peer, `/sessions/${encodeURIComponent(sessionRef)}`, centralName(ctx));
  if (!r.ok) {
    throw new ToolError(REFUSAL_CODES[r.reason], `That computer: ${refusalWords(r.reason, access.selfName())}.`, LIST_HINT);
  }
  const parsed = PeerDetailSchema.safeParse(r.data && typeof r.data === 'object' ? r.data.session : null);
  if (!parsed.success) throw new ToolError('UPSTREAM', 'That computer answered with nothing readable.', 'Try it once more.');
  return { computerId: peer.id, computer: peer.name, sessionId: parsed.data.id, title: parsed.data.title };
}

export const computerTools: readonly ToolDef[] = [computerList, computerSessionList, computerSessionGet, computerSessionAsk, computerAskWait, computerSessionAct, computerSessionEnd, computerSessionStart];

/** The tools only a global central is given (registry.ts `toolsFor`). */
export const GLOBAL_ONLY_TOOLS: ReadonlySet<string> = new Set(computerTools.map((t) => t.name));
