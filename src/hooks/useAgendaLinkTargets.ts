// useAgendaLinkTargets — the sessions an agenda task can still be linked to (Dec 2 2026), by name: the board's
// sessions (queueMoveTargets) less the ones it is linked to already.
import { useMemo } from 'react';
import { queueMoveTargets } from '@/lib/queueMoveTargets';
import { useSessionStore } from '@/stores/sessionStore';
import type { AgendaTask } from '@/types';

export function useAgendaLinkTargets(task: AgendaTask) {
  const sessions = useSessionStore((s) => s.sessions);
  return useMemo(() => {
    const linked = new Set((task.sessions ?? []).map((l) => l.sessionId));
    return queueMoveTargets(sessions.values(), '').filter((t) => !linked.has(t.id));
  }, [sessions, task.sessions]);
}
