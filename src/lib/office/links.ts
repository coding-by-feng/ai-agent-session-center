import type { Session } from '@/types';

/** The session that started this helper agent, when both are still in the office: they get a line between them. */
export function parentSessionId(session: Session, sessions: ReadonlyMap<string, Session>): string | null {
  if (!session.teamId || session.teamRole !== 'member' || session.status === 'ended') return null;
  const parentId = session.teamId.replace(/^team-/, '');
  const parent = sessions.get(parentId);
  return parent && parentId !== session.sessionId && parent.status !== 'ended' ? parentId : null;
}
