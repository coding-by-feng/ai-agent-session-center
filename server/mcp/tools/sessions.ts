// tools/sessions.ts — the sessions toolset, P1: list the sessions in scope, describe one, say where it runs,
// and wait for one to change (that one is in sessionWait.ts). All four only read. Later phases add the card setters
// (sessionCard.ts), relaunches (sessionLife.ts), summaries (sessionSummarize.ts) and, in P5, ending one (sessionEnd.ts).
//
// Scope: `session_list` reads `ctx.scopedSessions()`; every other tool names its session through
// `resolveTarget`.

import { startPending } from '../../heardTerminals.js';
import { z } from 'zod';
import type { Session, SessionStatus } from '../../../src/types/session.js';
import type { Room } from '../../../src/types/room.js';
import { subtreeRoomIds } from '../../../src/lib/roomTree.js';
import { SESSION_STATUS } from '../../constants.js';
import { codexReportOf } from '../codexReport.js';
import { normalizeFolder } from '../paths.js';
import { openWorkerDepsFor } from '../workerDeps.js';
import type { ToolContext, ToolDef } from '../registry.js';
import { isWithin, toSessionCard, type SessionCard } from '../scope.js';
import { describeAlertLevel, roomAlertLevelOf } from '../../../src/lib/attention.js';
import { getAlertConfig } from '../../alertConfig.js';
import {
  defineTool,
  fence,
  oneLine,
  plain,
  plural,
  refOf,
  resolveTarget,
  seg,
  SESSION_REF,
  sessionSource,
  unwrap,
  visibleRooms,
} from './define.js';
import { cardTools } from './sessionCard.js';
import { endTools } from './sessionEnd.js';
import { lifeTools } from './sessionLife.js';
import { summarizeTools } from './sessionSummarize.js';
import { waitTools } from './sessionWait.js';
import {
  ago,
  cardRow,
  cardsBlock,
  compactPath,
  dataCard,
  isGuessedWait,
  requestLine,
  requestView,
  type CardView,
} from './views.js';

/** Every status a session can have (the server's own list, so a new one cannot be missed here). */
const STATUSES = Object.values(SESSION_STATUS) as [SessionStatus, ...SessionStatus[]];

// ---------------------------------------------------------------------------
// session_list
// ---------------------------------------------------------------------------

interface ListFilter {
  status?: SessionStatus;
  agent?: 'claude' | 'codex';
  room?: string;
  project?: string;
  needsYou?: boolean;
  includeEnded: boolean;
}

/** The rooms `wanted` names by id or name, each with its sub-rooms (Dec 15 2026), as every room scope counts them. */
function roomIdsNamed(rooms: readonly Room[], wanted: string): ReadonlySet<string> {
  const id = wanted.trim();
  const name = id.toLowerCase();
  const named = rooms.filter((r) => r.id === id || r.name.toLowerCase() === name);
  return new Set(named.flatMap((r) => subtreeRoomIds(rooms, r.id)));
}

function matchesFilter(view: CardView, f: ListFilter, projectRoot: string | null, inRooms: ReadonlySet<string> | null): boolean {
  if (f.status !== undefined && view.status !== f.status) return false;
  if (f.agent !== undefined && view.cli !== f.agent) return false;
  if (inRooms !== null && (view.roomId === null || !inRooms.has(view.roomId))) return false;
  if (projectRoot !== null && (view.project === null || !isWithin(normalizeFolder(view.project), projectRoot))) return false;
  if (f.needsYou === true && !(view.needsYou || view.guessedWait)) return false;
  return true;
}

/** The sessions a list shows before the person's filters: in scope, no AI popups, no ended cards unless asked. */
function listBase(ctx: ToolContext, f: ListFilter): Session[] {
  const withEnded = f.includeEnded || f.status === 'ended';
  // A plain session's own seat (Dec 10 2026) lists every card read-only; every other tool still holds it to its own.
  const pool = ctx.central.kind === 'self' ? ctx.sessions() : ctx.scopedSessions();
  return pool.filter((s) => !s.isFloating && (withEnded || s.status !== 'ended'));
}

/** A list row: the card, and whether the caller opened it itself (its own worker, P4-3) — `cleanup` closes only these. */
type ListView = CardView & { own: boolean; restored: boolean };

function listSummary(
  views: readonly ListView[],
  total: number,
  filtered: boolean,
  now: number,
  ref: (sessionId: string) => string,
  self: boolean,
): string {
  // A plain session is shown every card (listBase) but may act only within its Reach: "in your scope" would promise more.
  const where = self ? 'in this AASC' : 'in your scope';
  if (total === 0) return `No sessions ${where}.`;
  if (views.length === 0) return `No sessions match those filters (${plural(total, 'session')} ${where}).`;
  const working = views.filter((v) => v.status === 'working' || v.status === 'prompting').length;
  const waiting = views.filter((v) => v.needsYou || v.guessedWait).length;
  const of = filtered ? ` of ${total}` : '';
  const head = `${plural(views.length, 'session')}${of} ${where}: ${working} working, ${waiting} waiting on you.${self ? ' scope_get says which of them you may use.' : ''}`;
  return `${head}\n${cardsBlock(views.map((v) => cardRow(v, now, ref(v.id), v.guessedWait) + (v.own ? ' · yours' : '')))}`;
}

const sessionList = defineTool({
  name: 'session_list',
  toolset: 'sessions',
  title: 'List sessions',
  description:
    'Lists the sessions in your scope, newest activity first: id, short id, title, status, CLI, folder, room, ' +
    'model, effort, context %, queue count, and whether it waits on you. A session with `handsOff: true` (shown ' +
    'as `hands-off` in the rows) is one the person keeps to themselves: you may read it, but every write to it is ' +
    'refused. `own: true` (`yours` in the rows) marks a session you opened yourself and nobody has typed into since: ' +
    'your own worker; with `restored: true` AASC restarted since, and closing or restarting it asks the person. ' +
    '`stableId` (W-…) names a worker in every tool and stays the same after a restart, when ids and short ids change. Ended sessions and AI popups are left out unless asked for. Start here; every other tool takes the ' +
    'id or short id this gives.',
  risk: 'read',
  phase: 1,
  input: {
    status: z.enum(STATUSES).optional().describe('Only sessions in this status.'),
    agent: z.enum(['claude', 'codex']).optional().describe('Only sessions run by this CLI.'),
    room: z.string().min(1).max(200).optional().describe('Only sessions in this room or a sub-room of it (its id or its name).'),
    project: z.string().min(1).max(1024).optional().describe('Only sessions in this folder or below it.'),
    needsYou: z.boolean().optional().describe('Only sessions waiting on a person: an open request, or status approval or input.'),
    includeEnded: z.boolean().default(false).describe('Also list sessions that have ended.'),
  },
  async run(args, ctx) {
    const filter: ListFilter = args;
    const rooms = visibleRooms(ctx);
    const names = new Map(rooms.map((r) => [r.id, r.name]));
    const base = listBase(ctx, filter);
    const inRooms = filter.room === undefined ? null : roomIdsNamed(rooms, filter.room);
    const projectRoot = filter.project === undefined ? null : normalizeFolder(filter.project);
    const ref = refOf(ctx);
    const views: ListView[] = base
      .map((s) => {
        const card = toSessionCard(s, rooms);
        return {
          ...card,
          // The reference the next call accepts: 8 characters only where they start this one session.
          shortId: ref(s.sessionId),
          roomName: card.roomId === null ? null : (names.get(card.roomId) ?? null),
          guessedWait: isGuessedWait(s),
          own: ctx.workers.isOwn(ctx.central.centralId, s),
          restored: ctx.workers.isRestored(s),
        };
      })
      .filter((view) => matchesFilter(view, filter, projectRoot, inRooms))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id));
    const filtered = views.length !== base.length;
    return {
      // The titles are fenced in the data, one by one; the rows in the text sit in one block (listSummary).
      data: { count: views.length, total: base.length, sessions: views.map(dataCard) },
      summary: listSummary(views, base.length, filtered, ctx.now(), ref, ctx.central.kind === 'self'),
    };
  },
});

// ---------------------------------------------------------------------------
// session_get
// ---------------------------------------------------------------------------

/**
 * The words about one session. AASC's own sentences carry enums, numbers and ids written as plain words
 * (`plain`: the request id and the team id are text a hook supplied); what a session wrote sits in one block.
 */
function describeSummary(s: Session, card: SessionCard, roomName: string | null, now: number, ref: string): string {
  const facts = [`Session ${ref} is ${card.status}`];
  facts.push(`run by ${card.cli ?? 'an unknown CLI'}`);
  if (card.contextPct !== null) facts.push(`context ${card.contextPct}% full`);
  if (card.queueCount > 0) facts.push(`${card.queueCount} queued`);
  const lines = [`${facts.join(', ')}.`];
  // The refusal's own words (policy.ts HANDS_OFF), told before a write is tried.
  if (card.handsOff) lines.push('It is hands-off: you may read it, never type into it or give it work. Only the person can lift that.');
  if (s.pendingRequest) {
    const open = `a ${s.pendingRequest.kind} request ${plain(s.pendingRequest.id, 80)} is open`;
    lines.push(`It waits on you: ${open} (raised ${ago(now - s.pendingRequest.raisedAt)}).`);
  } else if (isGuessedWait(s)) {
    lines.push('Its status says it waits on a person, but no request says what for.');
  }
  if (s.teamId) lines.push(`It is in team ${plain(s.teamId, 80)}${s.teamRole ? ` (${s.teamRole})` : ''}.`);
  if (s.interruption) lines.push(`Its terminal showed a ${s.interruption.kind} banner ${ago(now - s.interruption.detectedAt)}.`);
  if ((s.backgroundTaskCount ?? 0) > 0) lines.push(`${plural(s.backgroundTaskCount ?? 0, 'background shell')} still running.`);
  const written = [
    `title ${JSON.stringify(oneLine(card.title, 120))}`,
    s.remark ? `remark ${JSON.stringify(oneLine(s.remark, 200))}` : null,
    `folder ${card.project === null ? 'none' : compactPath(card.project)}`,
    roomName === null ? null : `room ${JSON.stringify(oneLine(roomName, 80))}`,
    card.model === null ? null : `model ${oneLine(card.model, 60)}`,
    card.effort === null ? null : `effort ${oneLine(card.effort, 30)}`,
    s.pendingRequest ? requestLine(s.pendingRequest) : null,
  ].filter((p): p is string => p !== null);
  lines.push(fence(sessionSource(s.sessionId), 'session', written.join(' · ')));
  return lines.join('\n');
}

/** Has the CLI reported in, does the card carry on a conversation, and what makes it report (the words are AASC's). */
function startOf(s: Session, codexCard: boolean): { state: 'started' | 'connecting' | 'not-started' | 'no-terminal'; conversationKept: boolean; startsWhen: string | null } {
  // A card still under its terminal's id has only the conversation its line resumed.
  const conversationKept = !/^(?:term|pty)-/.test(s.sessionId) || !!s.launchResumeId;
  if (!s.terminalId) return { state: 'no-terminal', conversationKept, startsWhen: 'The person or session_resume or session_reconnect opens a terminal for it.' };
  if (s.status === 'connecting') return { state: 'connecting', conversationKept, startsWhen: 'Its CLI is opening.' };
  if (!startPending(s)) return { state: 'started', conversationKept, startsWhen: null };
  const codex = codexCard;
  return {
    state: 'not-started',
    conversationKept,
    startsWhen: codex
      ? 'Codex reports in at its first prompt. AASC counts it as started once its input row shows in a folder Codex trusts; if it stays like this it may be at a question, so ask the person to look.'
      : 'Claude reports in as it opens. If it stays like this it may be at a question (trust this folder), so ask the person to look.',
  };
}

const sessionGet = defineTool({
  name: 'session_get',
  toolset: 'sessions',
  title: 'Describe a session',
  description:
    'Describes one session: status, CLI, model, effort, context %, the open request it waits on (its input ' +
    'fenced as untrusted), any API-fault banner, background shells, subagents, queue count, room and flags ' +
    '(pinned, muted, shared with the phone, external, has a terminal) and its alert level. Its card says ' +
    '`handsOff: true` when the ' +
    'person keeps the session to themselves: you may read it, but every write to it is refused. `started: false` ' +
    'means it has not reported in yet: prompts to it are refused and tasks wait; `start` says whether its ' +
    'conversation is kept and what starts it. For Codex, `codex` gives its real ' +
    'sandbox, approval and network, their rank among the permission modes, and how many allow rules run outside them.',
  risk: 'read',
  phase: 1,
  input: { id: SESSION_REF },
  async run(args, ctx) {
    const s = resolveTarget(ctx, args.id);
    const rooms = visibleRooms(ctx);
    const ref = refOf(ctx)(s.sessionId);
    const card = { ...toSessionCard(s, rooms), shortId: ref };
    const roomName = rooms.find((r) => r.id === card.roomId)?.name ?? null;
    const subagents = s.subagents ?? [];
    const guessed = isGuessedWait(s);
    const waiting = guessed ? (s.waitingDetail ?? s.pendingToolDetail ?? null) : null;
    const data = {
      card: dataCard(card),
      roomName,
      remark: s.remark ? fence(sessionSource(s.sessionId), 'remark', s.remark) : null,
      pendingRequest: s.pendingRequest ? requestView(s.sessionId, s.pendingRequest) : null,
      guessedWait: guessed,
      waitingDetail: waiting === null ? null : fence(sessionSource(s.sessionId), 'waiting', waiting),
      interruption: s.interruption ? { kind: s.interruption.kind, detectedAt: s.interruption.detectedAt } : null,
      compacting: s.compacting ? { since: s.compacting.since, trigger: s.compacting.trigger } : null,
      userCancelledAt: s.userCancelledAt ?? null,
      backgroundShells: s.backgroundTaskCount ?? 0,
      subagents: { running: subagents.filter((r) => r.status === 'working').length, total: subagents.length },
      permissionMode: s.permissionMode ?? null,
      start: startOf(s, card.cli === 'codex'),
      codex: card.cli === 'codex' ? await codexReportOf(s, openWorkerDepsFor(ctx)) : null,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      flags: {
        pinned: s.pinned === true,
        muted: s.muted === true,
        alerted: s.alerted === true,
        shared: s.remoteVisible === true,
        external: s.isExternal === true,
        fork: s.isFork === true,
        floating: s.isFloating === true,
        hasTerminal: !!s.terminalId,
      },
      team: s.teamId ? { teamId: s.teamId, role: s.teamRole ?? null } : null,
      central: s.central ? { centralId: s.central.centralId, kind: s.central.kind } : null,
      // Its level and where it comes from: its own, its room's, or the default (src/lib/attention.ts).
      alertLevel: describeAlertLevel(s, roomAlertLevelOf(s.sessionId, rooms), getAlertConfig().defaultLevel),
    };
    return { data, summary: describeSummary(s, card, roomName, ctx.now(), ref) };
  },
});

// ---------------------------------------------------------------------------
// session_source
// ---------------------------------------------------------------------------

const sessionWhere = defineTool({
  name: 'session_source',
  toolset: 'sessions',
  title: 'Where a session runs',
  description: 'Says where a session was started from: a terminal, VS Code, JetBrains, tmux or another app.',
  risk: 'read',
  phase: 1,
  input: { id: SESSION_REF },
  async run(args, ctx) {
    const s = resolveTarget(ctx, args.id);
    const body = unwrap<{ source?: unknown }>(await ctx.client.get(`/sessions/${seg(s.sessionId)}/source`));
    const source = typeof body.source === 'string' && body.source !== '' ? plain(body.source, 30) : 'unknown';
    return {
      data: { id: s.sessionId, shortId: refOf(ctx)(s.sessionId), source },
      summary: `Session ${refOf(ctx)(s.sessionId)} runs in: ${source}.`,
    };
  },
});

export const sessionTools: readonly ToolDef[] = [sessionList, sessionGet, sessionWhere, ...waitTools, ...cardTools, ...lifeTools, ...summarizeTools, ...endTools];
