/**
 * sessionSwitchItems.ts — what the ⌘E / Ctrl+E switcher lists (Nov 30 2026).
 *
 * Local and remote work share one order. Other computers' shared sessions come from the
 * checks the session strip already keeps (`remoteChecksStore`): the switcher never checks a computer itself, since
 * a check can sign in and push out that computer's open window.
 */
import { lastWorkAt, activityRank } from '@/lib/recentSessions';
import { buildRemoteFrames, type RemoteFrame } from '@/lib/remoteStrip';
import type { StoredCheck } from '@/stores/remoteChecksStore';
import type { Session } from '@/types';
import type { RemoteComputer, RemoteSessionSummary } from '@/types/electron';

/** A check older than this is not listed: the strip re-checks every 30 s while it is on screen. */
export const REMOTE_SWITCH_MAX_AGE_MS = 120_000;

export type SwitchItem =
  | { kind: 'local'; session: Session }
  | { kind: 'remote'; computerId: string; computerName: string; session: RemoteSessionSummary };

export type RemoteSwitchItem = Extract<SwitchItem, { kind: 'remote' }>;

export function switchItemKey(item: SwitchItem): string {
  return item.kind === 'local' ? `local:${item.session.sessionId}` : `remote:${item.computerId}:${item.session.id}`;
}

/** Each allowed, online computer with a fresh check, in list order; its sessions as the check gave them. */
export function remoteSwitchItems(
  computers: readonly RemoteComputer[],
  checks: Readonly<Record<string, StoredCheck | undefined>>,
  now: number,
  maxAgeMs: number = REMOTE_SWITCH_MAX_AGE_MS,
): RemoteSwitchItem[] {
  const fresh = Object.fromEntries(
    Object.entries(checks).flatMap(([id, stored]) => (stored && now - stored.at <= maxAgeMs ? [[id, stored.check]] : [])),
  );
  return frameSwitchItems(buildRemoteFrames(computers, fresh, 'all', ''));
}

export function frameSwitchItems(frames: readonly RemoteFrame[]): RemoteSwitchItem[] {
  return frames
    .filter((frame) => frame.online)
    .flatMap((frame) => frame.sessions.map((session) => ({
      kind: 'remote' as const, computerId: frame.id, computerName: frame.name, session,
    })));
}

/** Rank the snapshot once per hold. A running turn counts as current on every machine.
 * The remote summary has only lastActivityAt. Never substitute the time we checked or opened it. */
export function orderSwitchItems(items: readonly SwitchItem[], now: number): SwitchItem[] {
  return items.map((item) => {
    const { session } = item;
    const work = item.kind === 'local' ? lastWorkAt(item.session) : item.session.lastActivityAt ?? 0;
    const at = activityRank(session.status, work, now);
    return { item, at, work, title: session.title || (item.kind === 'local' ? item.session.projectName : '') || '' };
  }).sort((a, b) => b.at - a.at || b.work - a.work || a.title.localeCompare(b.title)
    || switchItemKey(a.item).localeCompare(switchItemKey(b.item))).map(({ item }) => item);
}
