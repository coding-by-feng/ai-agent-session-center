// acts.ts — what a paired computer may do to a session this computer shares (Peer Control R3, Dec 15 2026; plan Part
// A, Dec 19 2026). Each action runs through this computer's own route over loopback, so it gets the checks this
// computer's own window gets: as `mcp:peer:<computer>` for a central (the central rails), as `peer:<computer>` for a
// person at that computer's window. Single queue items change in place (queueOps.ts), never by a whole-list write.
//
// Each action needs a level (ACTION_LEVEL): `ask` types into the session, `act` changes it, `manage` ends or restarts
// it. Pure: the router hands in the loopback call and the queue.

import { z } from 'zod';
import { ALERT_LEVELS } from '../../src/lib/attention.js';
import type { PeerLevel } from './records.js';
import type { QueueOp } from './queueOps.js';

export const PEER_ACTIONS = [
  // R3 (Dec 15 2026)
  'queue_add', 'interrupt', 'set_title', 'set_remark', 'set_alert_level', 'room_move',
  // Part A (Dec 19 2026)
  'pin', 'proceed', 'prompt', 'model', 'effort', 'answer',
  'queue_edit', 'queue_move', 'queue_remove', 'queue_pause',
  'kill', 'archive', 'restart', 'switch_agent',
] as const;
export type PeerActionName = (typeof PEER_ACTIONS)[number];

export const ACTION_LEVEL: Readonly<Record<PeerActionName, Exclude<PeerLevel, 'off' | 'read'>>> = {
  proceed: 'ask', prompt: 'ask', model: 'ask', effort: 'ask',
  queue_add: 'act', interrupt: 'act', set_title: 'act', set_remark: 'act', set_alert_level: 'act', room_move: 'act',
  pin: 'act', answer: 'act', queue_edit: 'act', queue_move: 'act', queue_remove: 'act', queue_pause: 'act',
  kill: 'manage', archive: 'manage', restart: 'manage', switch_agent: 'manage',
};

/** A model name as the CLI's /model takes it: no spaces or shell characters (it is typed into the terminal). */
const MODEL_RE = /^[A-Za-z0-9._:[\]-]{1,80}$/;
const ITEM_ID = z.number().int().nonnegative();
const AnswerArgs = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/),
  choice: z.enum(['allow_once', 'allow_always', 'deny', 'option', 'options', 'answers']),
  optionIndex: z.number().int().min(0).max(99).optional(),
  optionIndexes: z.array(z.number().int().min(0).max(99)).min(1).max(8).optional(),
  answers: z.array(z.object({ picks: z.array(z.number().int().min(0).max(99)).max(9), other: z.string().max(2000).optional() }).strict()).min(1).max(8).optional(),
}).strict();

const ArgsFor = {
  queue_add: z.object({ text: z.string().trim().min(1).max(4_000) }).strict(),
  interrupt: z.object({}).strict(),
  set_title: z.object({ title: z.string().trim().min(1).max(200) }).strict(),
  set_remark: z.object({ remark: z.string().max(200) }).strict(),
  set_alert_level: z.object({ level: z.enum(ALERT_LEVELS).nullable() }).strict(),
  room_move: z.object({ roomId: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/).nullable() }).strict(),
  pin: z.object({ pinned: z.boolean() }).strict(),
  proceed: z.object({}).strict(),
  prompt: z.object({ text: z.string().trim().min(1).max(4_000) }).strict(),
  model: z.object({ model: z.string().regex(MODEL_RE) }).strict(),
  effort: z.object({ effort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) }).strict(),
  answer: AnswerArgs,
  queue_edit: z.object({ itemId: ITEM_ID, text: z.string().trim().min(1).max(4_000) }).strict(),
  queue_move: z.object({ itemId: ITEM_ID, to: z.number().int().min(0).max(10_000) }).strict(),
  queue_remove: z.object({ itemId: ITEM_ID }).strict(),
  queue_pause: z.object({ itemId: ITEM_ID, paused: z.boolean() }).strict(),
  kill: z.object({}).strict(),
  archive: z.object({}).strict(),
  restart: z.object({}).strict(),
  switch_agent: z.object({ to: z.enum(['claude', 'codex', 'opencode', 'antigravity']) }).strict(),
} as const;

/** A write's key: a retried call never runs twice (Dec 19 2026). Optional for R3 callers, which sent none. */
export const ACT_KEY_RE = /^[A-Za-z0-9._:-]{8,40}$/;

export const ActBody = z.object({
  action: z.enum(PEER_ACTIONS),
  args: z.record(z.string(), z.unknown()).default({}),
  key: z.string().regex(ACT_KEY_RE).optional(),
}).strict();

/** One loopback call: method, path under /api, body. */
export interface PeerCall {
  method: 'POST' | 'PUT';
  path: string;
  body: unknown;
}

/** What the router knows of the session, for the actions that need it. */
export interface ActContext {
  /** A central's kill names the terminal it was allowed to end (the kill route's own rule for centrals). */
  terminalId: string | null;
  actor: 'people' | 'central';
  /** The room the session is in, kept by Archive (its history row resumes it there). */
  room: { id: string; name: string; path: string } | null;
  /** The prompt route's key for a typed action, so a repeat never types twice. */
  promptKey: string | null;
}

export type PlannedAct = { ok: true; call: PeerCall } | { ok: true; queue: QueueOp } | { ok: false };

const typed = (id: string, text: string, ctx: ActContext): PlannedAct => ({
  ok: true,
  call: { method: 'POST', path: `/sessions/${id}/prompt`, body: { text, mode: 'now', ...(ctx.promptKey ? { key: ctx.promptKey } : {}) } },
});

/** The call (or queue change) an action makes, or why its arguments are refused. */
export function actCall(sessionId: string, action: PeerActionName, raw: unknown, ctx?: ActContext): PlannedAct {
  const parsed = ArgsFor[action].safeParse(raw ?? {});
  if (!parsed.success) return { ok: false };
  const c: ActContext = ctx ?? { terminalId: null, actor: 'central', room: null, promptKey: null };
  const id = encodeURIComponent(sessionId);
  const a = parsed.data as Record<string, unknown>;
  switch (action) {
    case 'queue_add':
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/queue/items`, body: { text: a.text } } };
    case 'interrupt':
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/interrupt`, body: { confirm: true } } };
    case 'set_title':
      return { ok: true, call: { method: 'PUT', path: `/sessions/${id}/title`, body: { title: a.title } } };
    case 'set_remark':
      return { ok: true, call: { method: 'PUT', path: `/sessions/${id}/remark`, body: { remark: a.remark } } };
    case 'set_alert_level':
      return { ok: true, call: { method: 'PUT', path: `/sessions/${id}/alert-level`, body: { level: a.level } } };
    case 'room_move':
      return { ok: true, call: { method: 'POST', path: '/rooms/ops', body: { type: 'move', sessionId, roomId: a.roomId } } };
    case 'pin':
      return { ok: true, call: { method: 'PUT', path: `/sessions/${id}/pinned`, body: { pinned: a.pinned } } };
    case 'proceed':
      return typed(id, 'proceed', c);
    case 'prompt':
      return typed(id, a.text as string, c);
    case 'model':
      return typed(id, `/model ${a.model as string}`, c);
    case 'effort':
      return typed(id, `/effort ${a.effort as string}`, c);
    case 'answer': {
      const { requestId, ...answer } = a;
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/requests/${encodeURIComponent(requestId as string)}/answer`, body: answer } };
    }
    case 'queue_edit':
      return { ok: true, queue: { op: 'edit', itemId: a.itemId as number, text: a.text as string } };
    case 'queue_move':
      return { ok: true, queue: { op: 'move', itemId: a.itemId as number, to: a.to as number } };
    case 'queue_remove':
      return { ok: true, queue: { op: 'remove', itemId: a.itemId as number } };
    case 'queue_pause':
      return { ok: true, queue: { op: 'pause', itemId: a.itemId as number, paused: a.paused as boolean } };
    case 'kill':
    case 'archive': {
      // Central or person, the kill names the card's terminal and ends only that (the kill route treats `peer:` as it
      // treats a central): no terminal here, nothing to end safely.
      if (!c.terminalId) return { ok: false };
      const body: Record<string, unknown> = { confirm: true, expectTerminalId: c.terminalId };
      if (action === 'archive') body.archive = { room: c.room };
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/kill`, body } };
    }
    case 'restart':
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/restart-terminal`, body: { confirm: true } } };
    case 'switch_agent':
      return { ok: true, call: { method: 'POST', path: `/sessions/${id}/switch-agent`, body: { to: a.to } } };
  }
}

/** What the caller is told an action did. */
export const ACT_DONE: Readonly<Record<PeerActionName, string>> = {
  queue_add: 'added to its queue, paused',
  interrupt: 'pressed Esc: its turn stopped',
  set_title: 'renamed',
  set_remark: 'remark set',
  set_alert_level: 'alert level set',
  room_move: 'moved',
  pin: 'pin set',
  proceed: 'sent "proceed"',
  prompt: 'prompt sent',
  model: 'model change sent',
  effort: 'effort change sent',
  answer: 'answered',
  queue_edit: 'queue item changed',
  queue_move: 'queue item moved',
  queue_remove: 'queue item removed',
  queue_pause: 'queue item paused or resumed',
  kill: 'ended',
  archive: 'archived',
  restart: 'restarted',
  switch_agent: 'switched agent',
};
