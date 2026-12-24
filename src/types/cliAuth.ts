/**
 * Are the agent CLIs signed in on the host? (Oct 29 2026.) The server reads `claude auth status`
 * and `codex login status` (`server/cliAuth.ts`); every dashboard shows a "Log in" strip for an
 * enabled CLI that is logged out, and setup offers the login right after install. Shared by the
 * server and the client.
 */
import type { AgentCli } from './cliVersions.js';

/**
 * - logged-in   the CLI says so
 * - logged-out  the CLI says it is not (the only state that asks for a login)
 * - unknown     no clear answer: a timeout, an old CLI, a config error (never treated as logged out)
 * - missing     the CLI is not installed on the host
 */
export type CliAuthState = 'logged-in' | 'logged-out' | 'unknown' | 'missing';

export interface CliAuthInfo {
  cli: AgentCli;
  state: CliAuthState;
  /** How it is signed in (`claude.ai`, `ChatGPT`, `API key`), when the CLI says. */
  method: string | null;
  /** Why the state is `unknown`: the CLI's last output line, or a timeout. */
  detail: string | null;
  checkedAt: number;
}

export interface CliAuthReport {
  /** The host's name, for "Claude Code isn't logged in on <host>". */
  host: string;
  /** Only the CLIs enabled in the server's settings (`enabledClis`). */
  clis: CliAuthInfo[];
}

/** Settings ▸ Accounts (Dec 24 2026, server/cliAccounts.ts): who each CLI is signed in as. */
export interface CliAccount extends CliAuthInfo {
  /** The account's address. Null when signed out, with an API key, or when the CLI's files don't say. */
  email: string | null;
}

export interface CliAccountsReport {
  host: string;
  clis: CliAccount[];
  /** The open Claude sessions this device sees that belong to another account: each asks before it sends anything. */
  otherAccountSessions: string[];
}

/** A login under way in a terminal (server/cliLogins.ts). */
export interface CliLoginProgress {
  cli: AgentCli;
  /** open: starting, or waiting for the person. finished: its terminal closed. stopped: the CLI ended without a login. */
  state: 'open' | 'finished' | 'stopped';
  /** The page to sign in on. Null until the CLI has printed it. */
  url: string | null;
  /** The code to enter on that page (Codex). */
  code: string | null;
  /** The CLI waits for the code that page gives (Claude). */
  takesCode: boolean;
  /** What the CLI said went wrong last. */
  problem: string | null;
}

export const CLI_AUTH_LABELS: Record<AgentCli, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

/** The enabled CLIs that need a login: only a definite "logged out" counts. */
export function cliLoginsNeeded(report: CliAuthReport | null): CliAuthInfo[] {
  return report ? report.clis.filter((c) => c.state === 'logged-out') : [];
}
