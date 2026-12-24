/**
 * @module waitKind
 * Which moment a session stands on, shared by the header bell (attentionInbox.ts), the server's notification record
 * (server/notifications/) and a paired computer's session rows. Import-free, so the server can load it.
 */

export type SessionWaitKind = 'question' | 'approval' | 'proceed';

export interface WaitKindSession {
  status: string;
  pendingProceedAt?: number | null;
  pendingTool?: string | null;
  pendingRequest?: { kind: 'permission' | 'question' | 'plan'; tool: string } | null;
}

export function waitKindOf(s: WaitKindSession): SessionWaitKind | null {
  if (s.status === 'input' || (s.status === 'approval' && s.pendingRequest?.kind === 'question')) return 'question';
  if (s.status === 'approval') return 'approval';
  if (s.pendingProceedAt && (s.status === 'waiting' || s.status === 'idle')) return 'proceed';
  return null;
}

/** What it asks, in a few words. */
export function waitDetailOf(kind: SessionWaitKind, s: WaitKindSession): string {
  if (kind === 'question') return 'needs your answer';
  if (kind === 'proceed') return 'asks to proceed';
  if (s.pendingRequest?.kind === 'plan') return 'approve plan';
  const tool = (s.pendingRequest?.tool ?? s.pendingTool ?? '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40);
  return tool ? `approve ${tool}` : 'approval';
}

/** A paired computer's session row (server/peerControl/view.ts PeerSessionRow) as the same rule reads it. */
export interface RemoteWaitRow {
  status: string;
  proceed: boolean;
  request: { kind: 'permission' | 'question' | 'plan'; tool: string } | null;
}

export function remoteWaitSession(row: RemoteWaitRow): WaitKindSession {
  return { status: row.status, pendingProceedAt: row.proceed ? 1 : null, pendingRequest: row.request };
}

/** A turn just finished: it was busy and now waits for the person. */
export function isTurnFinish(prevStatus: string | undefined, status: string): boolean {
  return (prevStatus === 'working' || prevStatus === 'prompting') && status === 'waiting';
}
