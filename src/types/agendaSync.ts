/**
 * Agenda cloud sync (Dec 8 2026): the AASC Cloud contract for `/v1/agenda` and what the Mac tells its own
 * dashboard about it. The Mac's server runs the sync (server/cloud/agendaSync.ts); the browser only reads the
 * status and turns it on or off through `/api/resources/cloud/agenda`.
 *
 * The cloud keeps one versioned record per task. A write names the version it was made against (`baseVersion`);
 * a stale write is answered `version_conflict` with the record as it stands, and the Mac merges field by field.
 * Session links never leave the Mac: their ids name this Mac's sessions.
 */
import { z } from 'zod';
import type { AgendaTask } from './agenda.js';

const isoDateTime = z.iso.datetime();

const agendaTaskBodyShape = z.object({
    title: z.string().min(1).max(500),
    description: z.string().max(5000).nullable(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']),
    tags: z.array(z.string().min(1).max(100)).max(20),
    dueDate: z.string().max(40).nullable(),
    completed: z.boolean(),
    completedAt: isoDateTime.nullable(),
    focusedAt: isoDateTime.nullable(),
    startedAt: isoDateTime.nullable(),
    order: z.number().finite().nullable(),
    createdAt: isoDateTime,
    updatedAt: isoDateTime,
});
/** One task as the cloud stores it: every AgendaTask field except `id` and the ones this Mac keeps (`AgendaLocalFields`). Strict: what this Mac sends. */
export const AgendaTaskBodySchema = agendaTaskBodyShape.strict();
export type AgendaTaskBody = z.infer<typeof AgendaTaskBodySchema>;

/**
 * One record as the cloud sends it. Lenient on purpose: a field a newer AASC adds is dropped rather than failing the
 * read, so an older Mac keeps syncing the fields it knows. Records are checked one at a time (a bad one is skipped).
 */
export const AgendaRecordSchema = z
  .object({
    id: z.uuid(),
    version: z.number().int().min(1),
    deleted: z.boolean(),
    task: agendaTaskBodyShape.nullable(),
    updatedAt: isoDateTime,
  })
  .refine((r) => (r.task === null) === r.deleted, 'task is null exactly when deleted');
export type AgendaRecord = z.infer<typeof AgendaRecordSchema>;

export interface AgendaMutation {
  mutationId: string;
  id: string;
  baseVersion: number | null;
  task?: AgendaTaskBody;
  delete?: true;
}

/** `version_conflict`, `limit_reached` or `mutation_conflict` today; an unknown code is logged, never fatal. */
const AgendaResultErrorSchema = z.looseObject({ code: z.string().max(100), message: z.string() });
/** A record inside a result or page, read later by AgendaRecordSchema one at a time. */
const rawRecord = z.looseObject({});

export const AgendaResultSchema = z.union([
  z.looseObject({ mutationId: z.uuid(), record: rawRecord }),
  z.looseObject({ mutationId: z.uuid(), error: AgendaResultErrorSchema, current: rawRecord.optional() }),
]);
export type AgendaResult = z.infer<typeof AgendaResultSchema>;

export const AgendaPushResultSchema = z.looseObject({ results: z.array(AgendaResultSchema).max(100) });
export const AgendaPullResultSchema = z.looseObject({
  records: z.array(rawRecord).max(100),
  cursor: z.string().min(1).max(2048),
  hasMore: z.boolean(),
});
export type AgendaPullResult = z.infer<typeof AgendaPullResultSchema>;

/** The fields the cloud carries, in a fixed order. */
export const AGENDA_BODY_FIELDS = [
  'title', 'description', 'priority', 'tags', 'dueDate', 'completed',
  'completedAt', 'focusedAt', 'startedAt', 'order', 'createdAt', 'updatedAt',
] as const satisfies ReadonlyArray<keyof AgendaTaskBody>;
export type AgendaBodyField = (typeof AGENDA_BODY_FIELDS)[number];

/** The fields a person edits: a lost edit to one of these is offered back (Undo). */
export const AGENDA_EDITED_FIELDS = ['title', 'description', 'priority', 'tags', 'dueDate', 'completed'] as const;
export type AgendaEditedField = (typeof AGENDA_EDITED_FIELDS)[number];

export function taskToBody(task: AgendaTask): AgendaTaskBody {
  return {
    title: task.title,
    description: task.description ?? null,
    priority: task.priority,
    tags: task.tags,
    dueDate: task.dueDate ?? null,
    completed: task.completed,
    completedAt: task.completedAt ?? null,
    focusedAt: task.focusedAt ?? null,
    startedAt: task.startedAt ?? null,
    order: task.order ?? null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

/** What a task holds that the cloud does not carry: it stays as this Mac has it. */
export type AgendaLocalFields = Pick<AgendaTask, 'sessions' | 'superfocusedAt' | 'room' | 'parentId' | 'startedAt' | 'reviewAt' | 'statusNote' | 'noteBy'>;

/**
 * The cloud's body as a local task, keeping this Mac's own fields. Superfocus is kept only while the body still has the
 * task open and in Focus; Reviewing and its line only while it is open and has not been stopped
 * or started again elsewhere (the same `startedAt`).
 */
export function bodyToTask(id: string, body: AgendaTaskBody, local: AgendaLocalFields = {}): AgendaTask {
  const { sessions, superfocusedAt, room, parentId, reviewAt, statusNote, noteBy } = local;
  const sameStart = !body.completed && body.startedAt !== null && body.startedAt === local.startedAt;
  return {
    id,
    title: body.title,
    ...(body.description !== null ? { description: body.description } : {}),
    priority: body.priority,
    tags: body.tags,
    ...(body.dueDate !== null ? { dueDate: body.dueDate } : {}),
    completed: body.completed,
    ...(body.completedAt !== null ? { completedAt: body.completedAt } : {}),
    ...(body.focusedAt !== null ? { focusedAt: body.focusedAt } : {}),
    ...(superfocusedAt && !body.completed && body.focusedAt !== null ? { superfocusedAt } : {}),
    ...(body.startedAt !== null ? { startedAt: body.startedAt } : {}),
    ...(sameStart && reviewAt ? { reviewAt } : {}),
    ...(sameStart && statusNote ? { statusNote, ...(noteBy ? { noteBy } : {}) } : {}),
    ...(body.order !== null ? { order: body.order } : {}),
    ...(sessions && sessions.length > 0 ? { sessions } : {}),
    // The room (Dec 18 2026) belongs to this Mac, like the links: the cloud body never carries it.
    ...(room ? { room } : {}),
    // So is the parent task (Dec 19 2026).
    ...(parentId ? { parentId } : {}),
    createdAt: body.createdAt,
    updatedAt: body.updatedAt,
  };
}

/** How the first turn-on treats this Mac's tasks. */
export type AgendaSyncMode = 'merge' | 'account';

export type AgendaSyncState =
  /** Turned off (the default). */
  | 'off'
  /** On, and nothing is waiting. */
  | 'synced'
  /** On; local changes wait to be sent. */
  | 'pending'
  /** On; the last request failed and is retried. */
  | 'offline'
  /** On, but this Mac is signed out: nothing is sent until it signs back in to the same account. */
  | 'paused'
  /** The account refused (403): this Mac signed in before agenda sync existed. */
  | 'needs-sign-in'
  /** The backend has no agenda service (404). */
  | 'unsupported';

/** A field another computer changed while this Mac changed it too: the cloud's value was kept. */
export interface AgendaSyncConflict {
  taskId: string;
  title: string;
  /** This Mac's values that lost, for Undo (`dueDate: null` = no date). */
  lost: Partial<Pick<AgendaTask, 'title' | 'description' | 'priority' | 'tags' | 'completed'>> & { dueDate?: string | null };
}

export interface AgendaSyncStatus {
  state: AgendaSyncState;
  /** The cloud account it syncs with, while on. */
  account: { backendOrigin: string; accountId: string } | null;
  /** ms since epoch of the last finished round with the cloud. */
  lastSyncAt: number | null;
  /** Local changes not yet accepted by the cloud. */
  pending: number;
  /** Tasks the cloud can't take (an id or field from an older AASC); they stay on this Mac. */
  unsendable: number;
  /** One sentence for the dialog, or null. */
  message: string | null;
  /** Set when sync was turned off because this Mac signed in to a different account. */
  accountChanged: boolean;
  /**
   * This Mac is signed in to AASC Cloud now, sync on or off (Dec 19 2026). AGENDA uses it to offer
   * the switch on a signed-in Mac whose sync is off. Optional: an older server leaves it out.
   */
  signedIn?: boolean;
}
