/**
 * @module groupGrants
 * Team grants on this computer (Dec 19 2026, plan Part E, "group" in code, "Team" in the UI). A team is a group
 * of AASC Cloud accounts; the cloud knows who is in it, but what a member may reach on this computer is decided
 * here, by its owner, and never leaves it, so the cloud can't widen anyone's access.
 *
 *   grant = { groupId, scope, level, files, canStart }
 *   scope: the whole computer · a room · a project folder · one session
 *   level: view (read) · operate (ask + act) · manage, the same ladder as paired computers (D9)
 *
 * Highest grant wins; a session marked Private (`groupPrivate`) never shows; members see live sessions only.
 * Stored in `<data>/group-grants.json` (temp file + rename). The member's way in (a one-use ticket from the cloud)
 * waits for the cloud side; until then `memberAccess` is what every member route will ask.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join, dirname, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const GROUP_LEVELS = ['view', 'operate', 'manage'] as const;
export type GroupLevel = (typeof GROUP_LEVELS)[number];
export const GROUP_FILES = ['none', 'read', 'write'] as const;
export type GroupFiles = (typeof GROUP_FILES)[number];

/** Plan limits: a team has at most 20 computers; this computer keeps at most this many grants in all. */
export const MAX_GROUP_GRANTS = 200;

const GroupIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const GroupScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('computer') }).strict(),
  z.object({ kind: z.literal('room'), roomId: z.string().min(1).max(128) }).strict(),
  // Normalized, absolute, never the root itself (a `//` or `/.` would otherwise cover the whole computer).
  z.object({ kind: z.literal('project'), path: z.string().min(2).max(4096)
    .refine((p) => p.startsWith('/') && !p.includes('\0'))
    .transform((p) => resolve(p))
    .refine((p) => p !== '/', 'A project grant names a folder, not the whole disk') }).strict(),
  z.object({ kind: z.literal('session'), sessionId: z.string().min(1).max(256) }).strict(),
]);
export type GroupScope = z.infer<typeof GroupScopeSchema>;

export const GroupGrantSchema = z.object({
  groupId: GroupIdSchema,
  scope: GroupScopeSchema,
  level: z.enum(GROUP_LEVELS),
  files: z.enum(GROUP_FILES),
  canStart: z.boolean(),
}).strict();
export type GroupGrant = z.infer<typeof GroupGrantSchema>;

const FileSchema = z.object({ version: z.literal(1), grants: z.array(GroupGrantSchema).max(MAX_GROUP_GRANTS) });

/** What a member's request is checked against: the session as this computer knows it. */
export interface GrantSession {
  sessionId: string;
  projectPath?: string | null;
  status?: string;
  /** Marked Private by the owner: no team ever sees it. */
  groupPrivate?: boolean;
}

/** A member's access to one session: the highest level and files any grant gives, and whether they may start one. */
export interface MemberAccess {
  level: GroupLevel;
  files: GroupFiles;
}

const LEVEL_RANK: Record<GroupLevel, number> = { view: 1, operate: 2, manage: 3 };
const FILES_RANK: Record<GroupFiles, number> = { none: 0, read: 1, write: 2 };

/** Two grants are the same slot when they name the same team and scope. */
export function sameSlot(a: Pick<GroupGrant, 'groupId' | 'scope'>, b: Pick<GroupGrant, 'groupId' | 'scope'>): boolean {
  return a.groupId === b.groupId && JSON.stringify(a.scope) === JSON.stringify(b.scope);
}

function inside(path: string, folder: string): boolean {
  const p = resolve(path);
  const f = resolve(folder);
  return p === f || p.startsWith(f.endsWith(sep) ? f : f + sep);
}

/** A session's room, or its room and every room above it (a room grant covers its sub-rooms). */
export type RoomOf = (sessionId: string) => string | readonly string[] | null;

function covers(scope: GroupScope, session: GrantSession, roomOf: RoomOf): boolean {
  switch (scope.kind) {
    case 'computer': return true;
    case 'session': return scope.sessionId === session.sessionId;
    case 'room': {
      const rooms = roomOf(session.sessionId);
      return Array.isArray(rooms) ? rooms.includes(scope.roomId) : rooms === scope.roomId;
    }
    case 'project': return !!session.projectPath && inside(session.projectPath, scope.path);
  }
}

/**
 * What this team's members may do with this session, or null (they don't see it: a 404). Private beats every
 * grant; an ended session is never shown; otherwise the highest level and files of every grant that covers it.
 */
export function memberAccess(
  grants: readonly GroupGrant[],
  groupId: string,
  session: GrantSession | null | undefined,
  roomOf: RoomOf,
): MemberAccess | null {
  if (!session || session.groupPrivate === true || session.status === 'ended') return null;
  let best: MemberAccess | null = null;
  for (const g of grants) {
    if (g.groupId !== groupId || !covers(g.scope, session, roomOf)) continue;
    best = {
      level: !best || LEVEL_RANK[g.level] > LEVEL_RANK[best.level] ? g.level : best.level,
      files: !best || FILES_RANK[g.files] > FILES_RANK[best.files] ? g.files : best.files,
    };
  }
  return best;
}

/** May this team's members start a session in this folder? Only a computer grant or a project grant over it, with canStart. */
export function memberMayStart(grants: readonly GroupGrant[], groupId: string, folder: string): boolean {
  return grants.some((g) => g.groupId === groupId && g.canStart
    && (g.scope.kind === 'computer' || (g.scope.kind === 'project' && inside(folder, g.scope.path))));
}

/** Where a member of `groupId` may start sessions: 'any' with a whole-computer grant, else its project folders. */
export function memberStartFolders(grants: readonly GroupGrant[], groupId: string): string[] | 'any' {
  const mine = grants.filter((g) => g.groupId === groupId && g.canStart);
  if (mine.some((g) => g.scope.kind === 'computer')) return 'any';
  return [...new Set(mine.flatMap((g) => (g.scope.kind === 'project' ? [g.scope.path] : [])))].sort();
}

/**
 * The grants with each project folder resolved to its real (symlink-free) path, for comparing with a real folder
 * (a member's start: memberFiles.ts `memberStartFolder`). A folder that can't be resolved stays as written.
 */
export function withRealProjectPaths(grants: readonly GroupGrant[], real: (path: string) => string): GroupGrant[] {
  return grants.map((g) => {
    if (g.scope.kind !== 'project') return g;
    try {
      return { ...g, scope: { ...g.scope, path: real(g.scope.path) } };
    } catch {
      return g;
    }
  });
}

/** The paired-computer ladder (Peer Control) a team level stands for (D9). */
export function peerLevelOf(level: GroupLevel): 'read' | 'act' | 'manage' {
  return level === 'view' ? 'read' : level === 'operate' ? 'act' : 'manage';
}

export interface GroupGrantStore {
  list(): GroupGrant[];
  /** Add or replace the grant in this team-and-scope slot; throws on the limit. */
  put(grant: GroupGrant): GroupGrant[];
  /** Remove one slot; false when there was none. */
  remove(groupId: string, scope: GroupScope): boolean;
  /** Drop every grant of a team (it was left or deleted). */
  forgetGroup(groupId: string): number;
}

export function defaultGrantsPath(): string {
  return process.env.APP_USER_DATA ? join(process.env.APP_USER_DATA, 'group-grants.json') : join(__dirname, '..', '..', 'data', 'group-grants.json');
}

export function createGroupGrantStore(path = defaultGrantsPath()): GroupGrantStore {
  let cache: GroupGrant[] | null = null;
  const read = (): GroupGrant[] => {
    if (cache) return cache;
    try {
      const parsed = FileSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      // A file that doesn't parse grants nothing: deny by default, never a guess.
      cache = parsed.success ? parsed.data.grants : [];
    } catch {
      cache = [];
    }
    return cache;
  };
  const write = (grants: GroupGrant[]): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, grants }, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
    cache = grants;
  };
  return {
    list: () => [...read()],
    put(grant) {
      const valid = GroupGrantSchema.parse(grant);
      const others = read().filter((g) => !sameSlot(g, valid));
      if (others.length >= MAX_GROUP_GRANTS) throw new Error(`At most ${MAX_GROUP_GRANTS} team grants on one computer`);
      const next = [...others, valid];
      write(next);
      return [...next];
    },
    remove(groupId, scope) {
      const before = read();
      const next = before.filter((g) => !sameSlot(g, { groupId, scope }));
      if (next.length === before.length) return false;
      write(next);
      return true;
    },
    forgetGroup(groupId) {
      const before = read();
      const next = before.filter((g) => g.groupId !== groupId);
      if (next.length !== before.length) write(next);
      return before.length - next.length;
    },
  };
}
