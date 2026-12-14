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
}

export interface PeerRequestView {
  kind: PendingRequest['kind'];
  tool: string;
  /** The question, plan or command, cut to PEER_REQUEST_MAX. */
  text: string | null;
  options: string[];
}

export interface PeerSessionDetail extends PeerSessionRow {
  lastPrompt: { text: string; at: number } | null;
  lastAnswer: { text: string; at: number } | null;
  request: PeerRequestView | null;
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
  };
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
    kind: req.kind,
    tool: cut(req.tool, 80),
    text: text === null ? null : cut(text, PEER_REQUEST_MAX),
    options: (req.options ?? []).slice(0, 8).map((o) => cut(o.label, 80)),
  };
}

const newest = <T extends { timestamp: number }>(list: readonly T[] | undefined): T | null =>
  list && list.length > 0 ? list[list.length - 1] : null;

export function peerSessionDetail(s: Session, rooms: readonly Room[]): PeerSessionDetail {
  const prompt = newest(s.promptHistory);
  const answer = newest(s.responseLog);
  return {
    ...peerSessionRow(s, rooms),
    lastPrompt: prompt ? { text: cut(prompt.text, PEER_TEXT_MAX), at: prompt.timestamp } : null,
    lastAnswer: answer ? { text: cut(answer.text, PEER_TEXT_MAX), at: answer.timestamp } : null,
    request: s.pendingRequest ? requestView(s.pendingRequest) : null,
  };
}
