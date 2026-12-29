/**
 * restartGuard.ts — may a card with no conversation id be restarted? (restart-terminal, Dec 29 2026)
 *
 * A restart promises the same session. Without the CLI's own id the relaunch is a blank one, which is only the
 * same thing while the card has no conversation yet:
 *  - Codex: no prompts. Its first prompt sends a hook, so AASC would have heard.
 *  - OpenCode, Antigravity: the same, once it is certain their hooks reach this card: the agent runs on this
 *    computer, its hooks are installed, OpenCode runs in its own server (`--standalone`), and the launch line
 *    opened no conversation or prompt of its own.
 *  - Claude: never. A Claude card without hooks may hold a conversation AASC never heard about.
 */
import type { Session } from '../src/types/session.js';
import {
  agentKindOfCommand, agentLabel, extraAgentFreshLine, OPENCODE_STANDALONE_FLAG, withOpencodeStandalone, type AgentKind,
} from '../src/lib/agentKinds.js';

type GuardedSession = Pick<Session, 'promptHistory' | 'sshConfig'>;

export interface RestartGuardContext {
  /** The agents whose hooks AASC installs (server-config `enabledClis`). */
  enabledClis: readonly string[];
  isLocalHost: (host: string) => boolean;
}

function hooksReportCard(kind: 'opencode' | 'antigravity', session: GuardedSession, line: string, ctx: RestartGuardContext): boolean {
  if (!ctx.enabledClis.includes(kind) || !ctx.isLocalHost(session.sshConfig?.host ?? '')) return false;
  return kind === 'antigravity' || withOpencodeStandalone(line).split(/\s+/).includes(OPENCODE_STANDALONE_FLAG);
}

/** True when relaunching `line` afresh loses nothing: the card has no conversation yet. */
export function relaunchLosesNothing(session: GuardedSession, line: string, ctx: RestartGuardContext): boolean {
  if ((session.promptHistory?.length ?? 0) > 0) return false;
  const kind = agentKindOfCommand(line);
  if (kind === 'codex') return true;
  if (kind !== 'opencode' && kind !== 'antigravity') return false;
  const opensNothing = extraAgentFreshLine(kind, line) === line.trim().split(/\s+/).join(' ');
  return opensNothing && hooksReportCard(kind, session, line, ctx);
}

/** Why the restart is refused, naming the card's own agent. */
export function noSessionIdError(kind: AgentKind | null | undefined): string {
  return `This session has not reported its ${agentLabel(kind ?? 'claude')} session id yet (no hook has arrived), so a restart could not bring its conversation back`;
}
