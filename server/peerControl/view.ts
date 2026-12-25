/**
 * What a paired computer's central is told about a session here (peer control, Dec 8 2026). Pure.
 *
 * Built field by field from the MCP session card (`toSessionCard`, the shape this computer's own centrals read), so a
 * new Session field never leaks by default. Text is sent as the session holds it, cut to fixed lengths: the calling
 * computer marks it as untrusted before any model sees it. Only sessions shared with other devices
 * (`remoteVisible`) are ever passed in: the router filters with the visibility rule first.
 */
import type { PendingRequest, Room, Session } from '../../src/types/index.js';
import { toSessionCard } from '../mcp/scope.js';
import { ancestorsOf, roomPathOf } from '../../src/lib/roomTree.js';
import { ROOM_COLOR_PALETTE, roomColor } from '../../src/lib/roomColor.js';
import { busyMark, isUsageLimited } from '../../src/lib/sessionStatusStyle.js';

export const PEER_TITLE_MAX = 120;
export const PEER_TEXT_MAX = 4_000;
export const PEER_REQUEST_MAX = 1_000;

export interface PeerSessionRow {
  id: string;
  shortId: string;
  title: string;
  status: string;
  cli: 'claude' | 'codex' | null;
  project: string | null;
  room: string | null;
  model: string | null;
  effort: string | null;
  contextPct: number | null;
  needsYou: boolean;
  queueCount: number;
  isCentral: boolean;
  handsOff: boolean;
  lastActivityAt: number;
  // Plan Part A (Dec 19 2026): what another computer's window needs to act on the card in place.
  pinned: boolean;
  /** The last answer asked for "proceed" (the P flag). */
  proceed: boolean;
  remark: string | null;
  roomId: string | null;
  /** The room's whole path ("Lessons › IT"), for the card. */
  roomPath: string | null;
  /** The dialog it is showing, with the id an answer names. */
  request: PeerRequestView | null;
  // Dec 25 2026: what the card's status mark says beyond the status, so another computer's list draws the same card.
  asleep: boolean;
  busy: 'compacting' | 'background' | null;
  /** Stopped on the plan's usage limit: the CLI's own line ("… resets 1:30pm"), else null. */
  usageLimit: string | null;
}

/** A room another computer's list draws a frame for: its name, place and colour. Never its session ids. */
export interface PeerRoomView {
  id: string;
  name: string;
  parentId: string | null;
  /** A room palette entry; null for a sub-room without its own colour (it takes its parent's). */
  color: string | null;
}

export const PEER_LIMIT_LINE_MAX = 200;

export interface PeerRequestView {
  id: string;
  kind: PendingRequest['kind'];
  tool: string;
  /** The question, plan or command, cut to PEER_REQUEST_MAX. */
  text: string | null;
  options: string[];
  /** Questions of a multi-question dialog: their text and choices. */
  questions: Array<{ question: string; options: string[]; multiSelect: boolean }>;
  canAlwaysAllow: boolean;
  canType: boolean;
}

export interface PeerQueueItemView {
  id: number;
  text: string;
  paused: boolean;
}

export const PEER_QUEUE_MAX = 50;
export const PEER_QUEUE_TEXT_MAX = 500;

export interface PeerSessionDetail extends PeerSessionRow {
  lastPrompt: { text: string; at: number } | null;
  lastAnswer: { text: string; at: number } | null;
  /** Its queue in order (Dec 19 2026), first PEER_QUEUE_MAX items. */
  queue: PeerQueueItemView[];
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function peerSessionRow(s: Session, rooms: readonly Room[]): PeerSessionRow {
  const card = toSessionCard(s, rooms);
  return {
    id: card.id,
    shortId: card.shortId,
    title: cut(card.title, PEER_TITLE_MAX),
    status: card.status,
    cli: card.cli,
    project: card.project,
    room: card.roomId === null ? null : (rooms.find((r) => r.id === card.roomId)?.name ?? null),
    model: card.model,
    effort: card.effort,
    contextPct: card.contextPct,
    needsYou: card.needsYou,
    queueCount: card.queueCount,
    isCentral: card.isCentral,
    handsOff: card.handsOff === true,
    lastActivityAt: card.lastActivityAt,
    pinned: s.pinned === true,
    proceed: typeof s.pendingProceedAt === 'number',
    remark: typeof s.remark === 'string' && s.remark !== '' ? cut(s.remark, PEER_TITLE_MAX) : null,
    roomId: card.roomId,
    roomPath: roomPathOf(rooms, s.sessionId)?.full ?? null,
    request: s.pendingRequest ? requestView(s.pendingRequest) : null,
    asleep: !!s.asleepAt,
    busy: busyMark(s) as PeerSessionRow['busy'],
    usageLimit: isUsageLimited(s) ? cut(s.interruption?.line ?? '', PEER_LIMIT_LINE_MAX) : null,
  };
}

const listRank = (r: Room): number => r.listOrder ?? r.roomIndex ?? Number.MAX_SAFE_INTEGER;

/**
 * The rooms holding any of `shared`, and the rooms above those, in this computer's list order. A room with no shared
 * session below it is never named, so the caller learns nothing its rows' `roomPath` doesn't already say.
 */
export function peerRooms(shared: readonly Session[], rooms: readonly Room[]): PeerRoomView[] {
  const wanted = new Set<string>();
  for (const s of shared) {
    // The one room its row names, even if an old save lists it in two.
    const room = roomPathOf(rooms, s.sessionId)?.room;
    if (room) for (const r of [room, ...ancestorsOf(rooms, room)]) wanted.add(r.id);
  }
  return [...rooms]
    .filter((r) => wanted.has(r.id))
    .sort((a, b) => listRank(a) - listRank(b))
    .map((r) => {
      const parentId = r.parentId !== undefined && wanted.has(r.parentId) ? r.parentId : null;
      const own = r.color && ROOM_COLOR_PALETTE.includes(r.color) ? r.color : null;
      return { id: r.id, name: cut(r.name, PEER_TITLE_MAX), parentId, color: parentId === null ? roomColor(r) : own };
    });
}

/** The request's input as text: a question's first question, a plan, a command, else the input as JSON. */
function requestText(req: PendingRequest): string | null {
  const input = req.input;
  if (input === undefined || input === null) return null;
  if (typeof input === 'string') return input;
  if (typeof input === 'object') {
    const o = input as Record<string, unknown>;
    for (const key of ['command', 'plan', 'question', 'file_path', 'url']) {
      if (typeof o[key] === 'string') return o[key] as string;
    }
    const questions = o.questions;
    if (Array.isArray(questions) && questions[0] && typeof (questions[0] as { question?: unknown }).question === 'string') {
      return (questions[0] as { question: string }).question;
    }
  }
  try {
    return JSON.stringify(input);
  } catch {
    return null;
  }
}

function requestView(req: PendingRequest): PeerRequestView {
  const text = requestText(req);
  return {
    id: cut(req.id, 200),
    kind: req.kind,
    tool: cut(req.tool, 80),
    text: text === null ? null : cut(text, PEER_REQUEST_MAX),
    options: (req.options ?? []).slice(0, 9).map((o) => cut(o.label, 80)),
    questions: (req.questions ?? []).slice(0, 8).map((q) => ({
      question: cut(q.question, PEER_REQUEST_MAX),
      options: q.options.slice(0, 9).map((o) => cut(o.label, 80)),
      multiSelect: q.multiSelect === true,
    })),
    canAlwaysAllow: req.canAlwaysAllow === true,
    canType: req.canType === true,
  };
}

/** A stored queue's items in order, as another computer is shown them. */
export function peerQueueView(items: readonly unknown[]): PeerQueueItemView[] {
  return items
    .flatMap((item, i) => {
      if (!item || typeof item !== 'object') return [];
      const o = item as { id?: unknown; text?: unknown; position?: unknown; disabled?: unknown };
      if (typeof o.id !== 'number') return [];
      return [{ id: o.id, text: typeof o.text === 'string' ? o.text : '', paused: o.disabled === true, p: typeof o.position === 'number' ? o.position : i, i }];
    })
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .slice(0, PEER_QUEUE_MAX)
    .map(({ id, text, paused }) => ({ id, text: cut(text, PEER_QUEUE_TEXT_MAX), paused }));
}

const newest = <T extends { timestamp: number }>(list: readonly T[] | undefined): T | null =>
  list && list.length > 0 ? list[list.length - 1] : null;

export function peerSessionDetail(s: Session, rooms: readonly Room[], queue: readonly unknown[] = []): PeerSessionDetail {
  const prompt = newest(s.promptHistory);
  const answer = newest(s.responseLog);
  return {
    ...peerSessionRow(s, rooms),
    lastPrompt: prompt ? { text: cut(prompt.text, PEER_TEXT_MAX), at: prompt.timestamp } : null,
    lastAnswer: answer ? { text: cut(answer.text, PEER_TEXT_MAX), at: answer.timestamp } : null,
    queue: peerQueueView(queue),
  };
}
