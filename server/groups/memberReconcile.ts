/**
 * @module memberReconcile
 * A member removed from a team, or a team this computer is no longer shared with, loses its way in here within a
 * minute (Dec 19 2026, plan Part E: "60 seconds once computers poll"). Every RECONCILE_EVERY_MS this computer reads
 * each team its member devices came through (`GET /v1/groups/:id`) and drops:
 *   - a member device whose account is no longer in the team's members;
 *   - every member device of a team that no longer lists THIS computer among its shared computers;
 *   - every member device of a team the cloud answers `group_not_found` for (deleted, or this account left it).
 * Only on such a positive answer: a failed read, a timeout, no connection, an answer of the wrong shape or an older
 * backend without teams changes nothing (a read error taken for "gone" once wiped a phone's pairings, Nov 17 2026).
 *
 * Dropping is `revoke`: the device's sign-ins and sockets end and its record goes, and `members.remove` forgets it,
 * so the member gate no longer knows it either (its token is refused before the gate is asked).
 */
import { CloudError, type CloudClient } from '../cloud/types.js';
import { getGroup, type GroupDetail } from '../cloud/groups.js';
import type { GroupMemberStore } from './groupMembers.js';

export const RECONCILE_EVERY_MS = 60_000;

export interface MemberReconcileDeps {
  members: GroupMemberStore;
  /** The cloud client and THIS computer's backend device id, or null with no usable connection. */
  cloud: () => { client: CloudClient; deviceId: string } | null;
  /** End the device's sign-ins and sockets, and drop its record. */
  revoke: (computerId: string) => void;
  read?: (client: CloudClient, groupId: string) => Promise<GroupDetail>;
  info?: (message: string) => void;
}

/** What one team's answer means for its member devices here: the ids to drop. */
export function devicesToDrop(members: GroupMemberStore, groupId: string, detail: GroupDetail | 'gone', ownDeviceId: string): string[] {
  const ofGroup = members.list().filter((m) => m.groupId === groupId);
  if (detail === 'gone' || !detail.machines.some((m) => m.deviceId === ownDeviceId)) return ofGroup.map((m) => m.computerId);
  const current = new Set(detail.members.map((m) => m.ownerId));
  return ofGroup.filter((m) => !current.has(m.memberOwnerId)).map((m) => m.computerId);
}

export function createMemberReconcile(deps: MemberReconcileDeps) {
  const read = deps.read ?? getGroup;
  let running = false;
  async function once(): Promise<string[]> {
    if (running) return [];
    const conn = deps.cloud();
    const groups = [...new Set(deps.members.list().map((m) => m.groupId))];
    if (!conn || groups.length === 0) return [];
    running = true;
    const dropped: string[] = [];
    try {
      for (const groupId of groups) {
        let detail: GroupDetail | 'gone';
        try {
          detail = await read(conn.client, groupId);
        } catch (error) {
          if (error instanceof CloudError && error.code === 'group_not_found' && error.status === 404) detail = 'gone';
          else continue;
        }
        // The connection changed while reading: this answer is about another account's view, so it says nothing.
        if (deps.cloud()?.deviceId !== conn.deviceId) return dropped;
        for (const id of devicesToDrop(deps.members, groupId, detail, conn.deviceId)) {
          deps.revoke(id);
          deps.members.remove(id);
          dropped.push(id);
        }
      }
      if (dropped.length) deps.info?.(`Team access ended for ${dropped.length} member device(s)`);
      return dropped;
    } finally {
      running = false;
    }
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    once,
    start(): void {
      if (timer) return;
      timer = setInterval(() => { void once().catch(() => undefined); }, RECONCILE_EVERY_MS);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
