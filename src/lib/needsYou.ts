/**
 * needsYou.ts — does this session wait for the user (AASC-39)? An approval, a question, or a turn an interruption
 * stopped (`session.interruption`, the auto-resume data). A finished turn doesn't count: it is worth a look, not a
 * wait. Its own file (Dec 24 2026) because the desktop's Active now list uses it and must not load the phone's
 * inboxModel.ts (phoneChunkBoundary.test.ts).
 */
import type { Session } from '@/types';

export function needsYou(session: Pick<Session, 'status' | 'interruption'>): boolean {
  if (session.status === 'ended') return false;
  return session.status === 'approval' || session.status === 'input' || !!session.interruption;
}
