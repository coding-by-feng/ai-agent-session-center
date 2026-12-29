// respawnLine.ts — the Claude command the headless respawn (server/index.ts `respawnSshTerminals`,
// AASC_SERVER_AUTORESPAWN=1) resumes a card with after an AASC restart. The stored command is the live CLI's `ps`
// args, where a title launched as `-n "x mcp add e npx p"` came back as loose words; typed as they are, `-n` takes
// `x` and claude runs `mcp add …`. So, like every other relaunch (mcp/relaunchRule.ts `relaunchLineOf`), the name is
// rebuilt, quoted, from the card's title (Ruling P3-39), after the session flags are taken off and the permission
// flags put back.

import { reconstructPermissionFlags } from './config.js';
import { bareCliCommand } from './mcp/centralLaunch.js';
import { relaunchLineOf } from './mcp/relaunchRule.js';
import { agentKindOfCommand } from '../src/lib/agentKinds.js';
import type { Session } from '../src/types/session.js';

type RespawnedSession = Pick<Session, 'sessionId'> & Partial<Pick<Session, 'startupCommand' | 'sshCommand' | 'sshConfig' | 'central'>>;

/**
 * A respawned Codex, OpenCode or Antigravity card's line: the Resume route's own (`buildResume`, apiRouter's
 * `buildResumeCommand`), so it reopens the card's conversation. Typed as stored, as until Dec 29 2026, it opened a
 * blank one. A central's starts with the bare CLI word, so its MCP flags can be put on it (server/mcp). Null for a
 * Claude line (`respawnClaudeBase`) and anything that is no agent.
 */
export function respawnAgentLine<S extends RespawnedSession>(
  session: S, resumeId: string, buildResume: (session: S, id: string) => string,
): string | null {
  const stored = session.startupCommand || session.sshCommand || session.sshConfig?.command || '';
  const kind = agentKindOfCommand(stored);
  if (!kind || kind === 'claude') return null;
  return buildResume(session.central ? { ...session, startupCommand: bareCliCommand(stored) } : session, resumeId);
}

/**
 * `originalCmd` (a Claude command, or empty) as the respawn's base: a bare `claude` with no `--resume` / `--continue`,
 * the permission flags of `permissionMode`, and its name rebuilt from `title`.
 */
export function respawnClaudeBase(originalCmd: string, session: { title?: string | null; permissionMode?: string | null }): string {
  const bare = (originalCmd || 'claude')
    .replace(/^(\S*\/)claude/, 'claude')
    .replace(/\s+--(?:resume\s+'[^']*'|resume\s+\S+|continue)\b/g, '')
    .trim();
  return relaunchLineOf(reconstructPermissionFlags(bare, session.permissionMode), session.title);
}
