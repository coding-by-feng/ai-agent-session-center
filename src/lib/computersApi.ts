/**
 * computersApi.ts — this window acting on another computer's shared sessions (plan Part B, Dec 19 2026), through its
 * own server's /api/computers, which forwards to that computer's Peer Control as a person. That computer decides what
 * a person here may do (`level`); this window draws only what the level allows.
 *
 * Every call carries this launch's window key (`X-AASC-Window`, from the preload): without it the server answers 404,
 * so no other process on this Mac acts through here. Desktop Full only: elsewhere `computersAvailable()` is false.
 */
import { z } from 'zod';

export const PEER_LEVELS = ['off', 'read', 'ask', 'act', 'manage', 'full'] as const;
export type ComputerLevel = (typeof PEER_LEVELS)[number];

const RequestSchema = z.object({
  id: z.string(),
  kind: z.string(),
  tool: z.string(),
  text: z.string().nullable(),
  options: z.array(z.string()),
  questions: z.array(z.object({ question: z.string(), options: z.array(z.string()), multiSelect: z.boolean() })).default([]),
  canAlwaysAllow: z.boolean().default(false),
  canType: z.boolean().default(false),
});
export type ComputerRequest = z.infer<typeof RequestSchema>;

const RowSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  cli: z.enum(['claude', 'codex']).nullable(),
  needsYou: z.boolean(),
  queueCount: z.number(),
  lastActivityAt: z.number(),
  pinned: z.boolean().default(false),
  proceed: z.boolean().default(false),
  remark: z.string().nullable().default(null),
  roomPath: z.string().nullable().default(null),
  roomId: z.string().nullable().default(null),
  /** The session's folder there. */
  project: z.string().nullable().default(null),
  // Absent from a computer on an AASC before Dec 25 2026.
  asleep: z.boolean().default(false),
  busy: z.enum(['compacting', 'background']).nullable().default(null),
  usageLimit: z.string().nullable().default(null),
  /** A team computer: what its grant allows on this one session (the list's own level is the highest of them). */
  level: z.enum(PEER_LEVELS).optional(),
  request: RequestSchema.nullable().default(null),
  /** What this window may do with the session's project files: a team's grant, or Full control there. */
  files: z.enum(['none', 'read', 'write']).optional(),
});
export type ComputerSessionRow = z.infer<typeof RowSchema>;

/** The folders sessions may be started in there: a team's grant, or 'any' (its whole computer, as with Full control). */
const StartSchema = z.object({ folders: z.union([z.array(z.string()), z.literal('any')]) });
export type ComputerStart = z.infer<typeof StartSchema>;
/** Its rooms in list order; absent from an older computer, whose rows still name theirs (`roomPath`). */
const RoomSchema = z.object({ id: z.string(), name: z.string(), parentId: z.string().nullable(), color: z.string().nullable() });
export type ComputerRoom = z.infer<typeof RoomSchema>;
const ListSchema = z.object({
  /** Full control there (Dec 31 2026): `level` says `manage`, the most an older window can read. */
  full: z.boolean().optional(),
  level: z.enum(PEER_LEVELS), sessions: z.array(RowSchema), start: StartSchema.optional(), rooms: z.array(RoomSchema).optional(),
});
export type ComputerSessions = z.infer<typeof ListSchema>;

const QueueItemSchema = z.object({ id: z.number(), text: z.string(), paused: z.boolean() });
export type ComputerQueueItem = z.infer<typeof QueueItemSchema>;
const DetailSchema = z.object({ session: RowSchema.extend({
  queue: z.array(QueueItemSchema).default([]),
  lastPrompt: z.object({ text: z.string(), at: z.number() }).nullable().default(null),
}).passthrough() });

/** What each action needs at least (that computer checks again). */
export const ACTION_LEVEL = {
  set_title: 'act', set_remark: 'act', interrupt: 'act', set_alert_level: 'act', room_move: 'act', pin: 'act', answer: 'act',
  queue_add: 'act', queue_edit: 'act', queue_move: 'act', queue_remove: 'act', queue_pause: 'act',
  proceed: 'ask', prompt: 'ask', model: 'ask', effort: 'ask',
  kill: 'manage', archive: 'manage', restart: 'manage', switch_agent: 'manage',
} as const satisfies Record<string, ComputerLevel>;
export type ComputerAction = keyof typeof ACTION_LEVEL;

export function levelAllows(level: ComputerLevel, needed: ComputerLevel): boolean {
  return PEER_LEVELS.indexOf(level) >= PEER_LEVELS.indexOf(needed);
}

/** Why a call didn't happen, in words this window shows. */
export class ComputerActError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const WORDS: Record<string, string> = {
  'not-allowed': 'That computer doesn’t allow this from here.',
  insecure: 'Watch only: that computer needs Tailscale or HTTPS for this.',
  offline: 'That computer didn’t answer.',
  'not-found': 'That session is no longer shared.',
  refused: 'That computer refused it.',
  'old-version': 'That computer’s AASC is too old for this.',
  'bad-request': 'That computer refused the request.',
  busy: 'Too many new sessions there for now. Try again later.',
};

let keyPromise: Promise<string | null> | null = null;

/** This launch's window key (server/computersRouter.ts); null outside the desktop app's own window. */
export function windowKey(): Promise<string | null> {
  const ask = window.electronAPI?.remotes?.windowKey;
  if (!ask) return Promise.resolve(null);
  keyPromise ??= ask().catch(() => null);
  return keyPromise;
}

/** Can this window act on other computers at all (desktop Full, a preload with the key)? */
export function computersAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.electronAPI?.remotes?.windowKey === 'function';
}

async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<unknown> {
  const key = await windowKey();
  if (!key) throw new ComputerActError('unavailable', 'Only the desktop app can act on other computers.');
  const res = await fetch(`/api/computers${path}`, {
    method,
    headers: { 'X-AASC-Window': key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown; error?: string } | null;
  if (!res.ok || !json?.success) {
    const code = json?.error ?? `http-${res.status}`;
    throw new ComputerActError(code, WORDS[code] ?? 'That didn’t work. Try again.');
  }
  return json.data;
}

const seg = encodeURIComponent;

export async function loadComputerSessions(computerId: string): Promise<ComputerSessions> {
  return ListSchema.parse(await call('GET', `/${seg(computerId)}/sessions`));
}

export type ComputerSessionDetail = z.infer<typeof DetailSchema>['session'];

export async function loadComputerSession(computerId: string, sessionId: string): Promise<ComputerSessionDetail> {
  return DetailSchema.parse(await call('GET', `/${seg(computerId)}/sessions/${seg(sessionId)}`)).session;
}

const FileViewSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('folder'), path: z.string(), truncated: z.boolean(), canWrite: z.boolean().default(false),
    entries: z.array(z.object({ name: z.string(), kind: z.enum(['file', 'folder']), size: z.number().nullable() })),
  }),
  z.object({ kind: z.literal('file'), path: z.string(), text: z.string(), size: z.number(), canWrite: z.boolean().default(false) }),
]);
export type ComputerFileView = z.infer<typeof FileViewSchema>;

/** A folder's entries or a text file under a team session's project folder (that computer checks the grant). */
export async function loadComputerFiles(computerId: string, sessionId: string, path: string): Promise<ComputerFileView> {
  const query = path ? `?path=${seg(path)}` : '';
  return FileViewSchema.parse(await call('GET', `/${seg(computerId)}/sessions/${seg(sessionId)}/files${query}`));
}

export async function saveComputerFile(computerId: string, sessionId: string, path: string, text: string): Promise<void> {
  await call('PUT', `/${seg(computerId)}/sessions/${seg(sessionId)}/files`, { path, text });
}

/** Start a Claude or Codex session in a folder a team computer's grant allows; its new session id. */
export async function startComputerSession(computerId: string, folder: string, agent: 'claude' | 'codex'): Promise<string> {
  const data = z.object({ sessionId: z.string() }).parse(await call('POST', `/${seg(computerId)}/start`, { folder, agent }));
  return data.sessionId;
}

/** A fresh write key: a retry of this one call (a lost answer) runs it once over there. */
export function newActKey(): string {
  return `w-${crypto.randomUUID()}`;
}

export async function actOnComputer(
  computerId: string,
  sessionId: string,
  action: ComputerAction,
  args: Record<string, unknown> = {},
  key: string = newActKey(),
): Promise<void> {
  await call('POST', `/${seg(computerId)}/sessions/${seg(sessionId)}/${action}`, { args, key });
}
