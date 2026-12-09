// useAgendaLinkTargets — the sessions an agenda task can still be linked to (Dec 2 2026), by name: the board's
// sessions (queueMoveTargets) less the ones it is linked to already. Since Dec 8 2026 also each paired computer's
// shared sessions (desktop Full only), from the checks the session strip already keeps: opening the picker never
// checks a computer.
import { useMemo } from 'react';
import { useClock } from '@/lib/chat/clock';
import { IS_LITE } from '@/lib/edition';
import { queueMoveTargets, type QueueMoveTarget } from '@/lib/queueMoveTargets';
import { remoteSwitchItems } from '@/lib/sessionSwitchItems';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { AgendaTask } from '@/types';

/**
 * How old a computer's last check may be for its sessions to be offered. Longer than ⌘E's 2 min: linking only
 * records a name (nothing is typed there), and the AGENDA page shows no strip to keep the checks fresh.
 */
export const AGENDA_LINK_REMOTE_MAX_AGE_MS = 30 * 60_000;

export interface AgendaRemoteLinkGroup {
  computerId: string;
  computerName: string;
  sessions: Array<{ id: string; name: string }>;
}

export interface AgendaLinkTargets {
  /** This computer's sessions. */
  local: QueueMoveTarget[];
  /** Other paired computers' shared sessions, one group per computer, in the strip's order. */
  remote: AgendaRemoteLinkGroup[];
}

/** The picker's option value for a target, and back: `local:<id>` or `remote:<computerId>:<id>`. */
export function linkOptionValue(sessionId: string, computerId?: string): string {
  return computerId ? `remote:${computerId}:${sessionId}` : `local:${sessionId}`;
}

const remotesAvailable = (): boolean => !IS_LITE && typeof window !== 'undefined' && !!window.electronAPI?.remotes;

export function remoteLinkGroups(
  computers: Parameters<typeof remoteSwitchItems>[0],
  checks: Parameters<typeof remoteSwitchItems>[1],
  now: number,
  linked: ReadonlySet<string>,
): AgendaRemoteLinkGroup[] {
  const groups = new Map<string, AgendaRemoteLinkGroup>();
  for (const item of remoteSwitchItems(computers, checks, now, AGENDA_LINK_REMOTE_MAX_AGE_MS)) {
    if (linked.has(linkOptionValue(item.session.id, item.computerId))) continue;
    const group = groups.get(item.computerId) ?? { computerId: item.computerId, computerName: item.computerName, sessions: [] };
    groups.set(item.computerId, { ...group, sessions: [...group.sessions, { id: item.session.id, name: item.session.title || 'Untitled session' }] });
  }
  return [...groups.values()];
}

export function useAgendaLinkTargets(task: AgendaTask): AgendaLinkTargets {
  const sessions = useSessionStore((s) => s.sessions);
  const computers = useRemoteChecksStore((s) => s.computers);
  const checks = useRemoteChecksStore((s) => s.checks);
  const now = useClock();
  return useMemo(() => {
    const linked = new Set((task.sessions ?? []).map((l) => linkOptionValue(l.sessionId, l.computerId)));
    const local = queueMoveTargets(sessions.values(), '').filter((t) => !linked.has(linkOptionValue(t.id)));
    const remote = remotesAvailable() ? remoteLinkGroups(computers, checks, now, linked) : [];
    return { local, remote };
  }, [sessions, computers, checks, now, task.sessions]);
}

/** A picked option as the link it makes, or null for none (the placeholder, or a target that has gone). */
export function linkTargetFor(
  targets: AgendaLinkTargets,
  value: string,
): { sessionId: string; title: string; computerId?: string; computer?: string } | null {
  const local = targets.local.find((t) => linkOptionValue(t.id) === value);
  if (local) return { sessionId: local.id, title: local.name };
  for (const group of targets.remote) {
    const s = group.sessions.find((x) => linkOptionValue(x.id, group.computerId) === value);
    if (s) return { sessionId: s.id, title: s.name.slice(0, 120), computerId: group.computerId, computer: group.computerName.slice(0, 120) };
  }
  return null;
}

/**
 * The picker's options: this computer's sessions, then one group per other computer. With no other computer to
 * offer, the list is exactly as before (no groups).
 */
export function linkOptions(targets: AgendaLinkTargets): Array<{ value: string; label: string; group?: string }> {
  const grouped = targets.remote.length > 0;
  return [
    ...targets.local.map((t) => ({
      value: linkOptionValue(t.id),
      label: t.project ? `${t.name} · ${t.project}` : t.name,
      ...(grouped ? { group: 'This computer' } : {}),
    })),
    ...targets.remote.flatMap((g) => g.sessions.map((s) => ({ value: linkOptionValue(s.id, g.computerId), label: s.name, group: g.computerName }))),
  ];
}

export const hasLinkTargets = (targets: AgendaLinkTargets): boolean => targets.local.length > 0 || targets.remote.length > 0;

/**
 * A linked session on another computer as the last checks see it: its name there now, or null when that computer
 * is offline, not checked lately, no longer shares it, or this window can't reach other computers at all.
 */
export function remoteLinkedSession(
  computers: Parameters<typeof remoteSwitchItems>[0],
  checks: Parameters<typeof remoteSwitchItems>[1],
  now: number,
  computerId: string,
  sessionId: string,
): { title: string; computerName: string } | null {
  if (!remotesAvailable()) return null;
  const item = remoteSwitchItems(computers, checks, now, AGENDA_LINK_REMOTE_MAX_AGE_MS)
    .find((i) => i.computerId === computerId && i.session.id === sessionId);
  return item ? { title: item.session.title, computerName: item.computerName } : null;
}
