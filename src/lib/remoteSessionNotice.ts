/**
 * What another computer's session panel (RemoteSessionPanel.tsx, Dec 3 2026) says instead of the terminal, or null
 * when the terminal is live.
 */
import type { RemoteRelaySession, RemoteRelayState } from '@/types/electron';

/** One line for what the panel can't show right now, or null when the terminal is live. */
export function remoteNotice(p: {
  hasRelay: boolean;
  state: RemoteRelayState;
  message: string | null;
  computerName: string;
  sessionsLoaded: boolean;
  session: RemoteRelaySession | null;
  terminalId: string | null;
  closed: boolean;
}): string | null {
  if (!p.hasRelay) return 'This edition opens other computers in their own window.';
  if (p.state === 'connecting') return `Connecting to ${p.computerName}…`;
  if (p.state !== 'open') return p.message || `Can’t reach ${p.computerName}.`;
  if (!p.sessionsLoaded) return `Connecting to ${p.computerName}…`;
  if (!p.session) return `${p.computerName} no longer shares this session.`;
  if (!p.terminalId) return `This session has no terminal on ${p.computerName}.`;
  if (p.closed) return `Its terminal closed on ${p.computerName}.`;
  return null;
}
