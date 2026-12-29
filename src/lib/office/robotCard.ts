/** The two lines the 3D office's robot card adds to the session preview: what it runs on and where, and what it waits for. */
import type { Room, Session } from '@/types';
import { agentKindInfo } from '@/lib/agentKinds';
import { detectAgentKind } from '@/lib/cliDetect';
import { cardRoom, needsYou, roomBySession } from '@/lib/liveBoard';
import { resolveRuntimeDisplay } from '@/lib/sessionRuntime';
import { displayStatus } from '@/lib/sessionStatusStyle';

/** "Claude Code · Opus 5.5 high · Storefront"; a part that isn't known is left out. */
export function runsOnLine(session: Session, rooms: readonly Room[]): string {
  const agent = detectAgentKind(session);
  const runtime = resolveRuntimeDisplay(session);
  const room = cardRoom(roomBySession(rooms).get(session.sessionId), false);
  return [
    agent && agentKindInfo(agent).label,
    runtime && [runtime.model, runtime.effort].filter(Boolean).join(' '),
    room?.name,
  ].filter(Boolean).join(' · ');
}

/** What it asks you, when it does: the tool with its command, or the question. */
export function waitingForLine(session: Session): string {
  if (!needsYou(displayStatus(session))) return '';
  const { pendingTool, pendingToolDetail, waitingDetail } = session;
  return (pendingTool && pendingToolDetail ? `${pendingTool}: ${pendingToolDetail}` : waitingDetail ?? '').trim();
}
