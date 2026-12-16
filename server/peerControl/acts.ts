// acts.ts — Peer control R3 "act" (Dec 15 2026): what a paired computer's central may do to a session this computer
// shares, once this computer's owner ticked "…and act on their sessions" (level `act`). Each action runs through this
// computer's own route over loopback as `mcp:peer:<computer>`, the central rails included (the interrupt route's).
//
// Not here, on purpose: answering dialogs (a permission prompt is the person's), kill / end / start / resume, files,
// cloud and resources, and editing or removing queue items (no single-item route: a whole-queue write races the
// owner's own window). Pure: the router hands in the loopback call.

import { z } from 'zod';
import { ALERT_LEVELS } from '../../src/lib/attention.js';

export const PEER_ACTIONS = ['queue_add', 'interrupt', 'set_title', 'set_remark', 'set_alert_level', 'room_move'] as const;
export type PeerActionName = (typeof PEER_ACTIONS)[number];

const ArgsFor = {
  queue_add: z.object({ text: z.string().trim().min(1).max(4_000) }).strict(),
  interrupt: z.object({}).strict(),
  set_title: z.object({ title: z.string().trim().min(1).max(200) }).strict(),
  set_remark: z.object({ remark: z.string().max(200) }).strict(),
  set_alert_level: z.object({ level: z.enum(ALERT_LEVELS).nullable() }).strict(),
  room_move: z.object({ roomId: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/).nullable() }).strict(),
} as const;

export const ActBody = z.object({ action: z.enum(PEER_ACTIONS), args: z.record(z.string(), z.unknown()).default({}) }).strict();

/** One loopback call: method, path under /api, body. */
export interface PeerCall {
  method: 'POST' | 'PUT';
  path: string;
  body: unknown;
}

/** The call an action makes, or why its arguments are refused. */
export function actCall(sessionId: string, action: PeerActionName, raw: unknown): { ok: true; call: PeerCall } | { ok: false } {
  const parsed = ArgsFor[action].safeParse(raw ?? {});
  if (!parsed.success) return { ok: false };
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
};
