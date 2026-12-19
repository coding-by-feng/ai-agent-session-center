/**
 * @module groupMembers
 * Which connected computers are team members (Dec 19 2026, plan Part E). A member's app connects with a one-use
 * team ticket from AASC Cloud (`POST /v1/groups/tickets/redeem`); this computer records the device it enrolled for
 * that member here, keyed by its device id (the `computerId` of its sign-in token). A device listed here is never
 * a paired computer: it reaches only what its team's grants allow (memberGate.ts, Peer Control), never a password
 * sign-in's shared sessions.
 *
 * Stored in `<data>/group-members.json` (mode 0600, temp file + rename). A missing file lists nobody. A file that
 * exists but can't be read is `healthy() === false`: the server then holds EVERY paired computer to the member gate
 * (index.ts), since it can no longer tell a member from a paired computer, and a member must never pass as one.
 */
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { z } from 'zod';
import { defaultGrantsPath } from './groupGrants.js';

/** One member device per team per account is enough; this computer keeps at most this many. */
export const MAX_GROUP_MEMBER_DEVICES = 500;

const Id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const GroupMemberSchema = z.object({
  computerId: Id,
  groupId: Id,
  groupName: z.string().max(80),
  memberOwnerId: Id,
  email: z.string().max(320).nullable(),
  joinedAt: z.number().int().nonnegative(),
}).strict();
export type GroupMember = z.infer<typeof GroupMemberSchema>;

const FileSchema = z.object({ version: z.literal(1), members: z.array(GroupMemberSchema).max(MAX_GROUP_MEMBER_DEVICES) });

export interface GroupMemberStore {
  /** False when the file exists but can't be read: fail closed (see above). */
  healthy(): boolean;
  get(computerId: string): GroupMember | null;
  list(): GroupMember[];
  put(member: GroupMember): void;
  remove(computerId: string): boolean;
  /** A team removed this member (or the owner left the team): every device of that member in that team. */
  removeMember(groupId: string, memberOwnerId: string): string[];
  /** The team is gone, or this computer left it: every member device of that team. */
  removeGroup(groupId: string): string[];
}

export function defaultMembersPath(): string {
  return join(dirname(defaultGrantsPath()), 'group-members.json');
}

export function createGroupMemberStore(path = defaultMembersPath()): GroupMemberStore {
  const load = (): { ok: boolean; members: GroupMember[] } => {
    if (!existsSync(path)) return { ok: true, members: [] };
    try {
      const parsed = FileSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      return parsed.success ? { ok: true, members: parsed.data.members } : { ok: false, members: [] };
    } catch {
      return { ok: false, members: [] };
    }
  };
  const read = (): GroupMember[] => load().members;
  const write = (members: readonly GroupMember[]): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, members }, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  };
  const drop = (keep: (m: GroupMember) => boolean): string[] => {
    const all = read();
    const gone = all.filter((m) => !keep(m)).map((m) => m.computerId);
    if (gone.length) write(all.filter(keep));
    return gone;
  };
  return {
    healthy: () => load().ok,
    get: (computerId) => read().find((m) => m.computerId === computerId) ?? null,
    list: read,
    put(member) {
      const valid = GroupMemberSchema.parse(member);
      // Never write over a file that can't be read: that would forget every member it holds.
      if (!load().ok) throw new Error('The team member list can’t be read');
      const rest = read().filter((m) => m.computerId !== valid.computerId);
      if (rest.length >= MAX_GROUP_MEMBER_DEVICES) throw new Error('Too many team member devices');
      write([...rest, valid]);
    },
    remove: (computerId) => drop((m) => m.computerId !== computerId).length > 0,
    removeMember: (groupId, memberOwnerId) => drop((m) => !(m.groupId === groupId && m.memberOwnerId === memberOwnerId)),
    removeGroup: (groupId) => drop((m) => m.groupId !== groupId),
  };
}
