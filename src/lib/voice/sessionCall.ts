// sessionCall.ts — may this session be called (Dec 2 2026)? The phone menus and the desktop toolbar share it. The Mac decides for real
// (server/voice/wiring.ts checkSessionTarget); this only keeps the menu from offering a call it would refuse.
import type { Session } from '@/types';
import { detectCli } from '@/lib/cliDetect';
import { nativeShellCallUrl } from '@/lib/platform';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';

/** Why this session can't be called now, or null when it can. */
export function sessionCallBlocker(s: Session): string | null {
  if (s.status === 'ended') return 'It has ended.';
  if (!s.terminalId) return 'It has no terminal right now.';
  if (!detectCli(s)) return 'Only Claude Code and Codex sessions can be called.';
  return null;
}

/** The app's call page for this session, back to `back` afterwards; null outside the app. */
export function sessionCallUrl(s: Session, back: string, userAgent?: string): string | null {
  return nativeShellCallUrl(back, userAgent, { id: s.sessionId, title: sessionDisplayTitle(s) });
}
