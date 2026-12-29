/**
 * Which environment variable a session's own API key (New Session > API Key) goes in, and whether a relaunch keeps it.
 */
import { agentKindOfCommand, isAgentKind } from '../src/lib/agentKinds.js';
import type { ApiKeyEnv } from '../src/types/terminal.js';
import type { Session } from '../src/types/session.js';

/** Codex reads OPENAI_API_KEY; every other launch gets ANTHROPIC_API_KEY, as the New Session window says. */
export function apiKeyEnvForCommand(command: string): ApiKeyEnv {
  return /^(?:\S*\/)?codex\b/i.test(command.trim()) ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
}

/**
 * The key for a card's next PTY, whose agent `line` starts. A restart opens the shell with no command, so the
 * variable has to come from the line typed into it. Switched to another agent, the card leaves the key behind: it
 * was given for the first one, and may be another company's. `givenAs` is the variable the old terminal held it in: the
 * card's agent can have changed since (Claude quit, `codex` typed in the same terminal), but not whose key it is.
 */
export function relaunchApiKey(
  session: Pick<Session, 'cliSource' | 'startupCommand' | 'sshCommand'>,
  line: string,
  apiKey: string | undefined,
  givenAs?: ApiKeyEnv,
): { apiKey?: string; apiKeyEnv?: ApiKeyEnv } {
  if (!apiKey) return {};
  const from = isAgentKind(session.cliSource) ? session.cliSource : agentKindOfCommand(session.startupCommand || session.sshCommand);
  const to = agentKindOfCommand(line);
  if (from && to && from !== to) return {};
  const apiKeyEnv = apiKeyEnvForCommand(line);
  if (givenAs && givenAs !== apiKeyEnv) return {};
  return { apiKey, apiKeyEnv };
}
