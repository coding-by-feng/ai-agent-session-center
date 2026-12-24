/**
 * The host's agent-CLI sign-in, for the "Log in" strip (desktop LIVE, remote windows) and banner
 * (phone Sessions). Server: GET /api/cli-auth, POST /api/cli-auth/:cli/login (server/cliAuthRouter.ts).
 */
import { authFetch } from '@/hooks/useAuth';
import { CLI_AUTH_LABELS, type CliAccountsReport, type CliAuthInfo, type CliAuthReport, type CliLoginProgress } from '@/types/cliAuth';
import type { AgentCli } from '@/types/cliVersions';

/** How often a dashboard asks (the server answers from a 5-minute cache). */
export const CLI_AUTH_POLL_MS = 5 * 60_000;
/** After "Log in": how often to look again, and for how long. */
export const CLI_AUTH_FAST_POLL_MS = 15_000;
export const CLI_AUTH_FAST_WINDOW_MS = 10 * 60_000;

/** null when the server can't say (an older server without the route, a network error). */
async function read<T>(url: string, fetcher: typeof fetch): Promise<T | null> {
  try {
    const res = await fetcher(url);
    if (!res.ok) return null;
    return ((await res.json()) as { data?: T }).data ?? null;
  } catch {
    return null;
  }
}

export const fetchCliAuth = (refresh = false, fetcher: typeof fetch = authFetch): Promise<CliAuthReport | null> =>
  read(`/api/cli-auth${refresh ? '?refresh=1' : ''}`, fetcher);

export async function fetchCliAccounts(refresh = false): Promise<CliAccountsReport | null> {
  const report = await read<CliAccountsReport>(`/api/cli-auth/accounts${refresh ? '?refresh=1' : ''}`, authFetch);
  return report && Array.isArray(report.clis) && Array.isArray(report.otherAccountSessions) ? report : null;
}

const loginUrl = (terminalId: string): string => `/api/cli-auth/logins/${encodeURIComponent(terminalId)}`;

export const fetchCliLogin = (terminalId: string): Promise<CliLoginProgress | null> => read(loginUrl(terminalId), authFetch);

async function send(url: string, body: unknown): Promise<string | null> {
  try {
    const res = await authFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const reply = (await res.json().catch(() => null)) as { error?: string } | null;
    return reply?.error ?? 'That didn’t work. Try again.';
  } catch {
    return 'Could not reach the server';
  }
}

/** The code the sign-in page gave. Why it was refused, or null. */
export const sendCliLoginCode = (terminalId: string, code: string): Promise<string | null> => send(`${loginUrl(terminalId)}/code`, { code: code.trim() });
export const cancelCliLogin = (terminalId: string): Promise<string | null> => send(`${loginUrl(terminalId)}/cancel`, {});

export type StartLoginResult = { ok: true; terminalId: string } | { ok: false; error: string };

export async function startCliLogin(cli: AgentCli, fetcher: typeof fetch = authFetch): Promise<StartLoginResult> {
  try {
    const res = await fetcher(`/api/cli-auth/${cli}/login`, { method: 'POST' });
    const body = (await res.json().catch(() => ({}))) as { data?: { terminalId?: string }; error?: string };
    if (res.ok && body.data?.terminalId) return { ok: true, terminalId: body.data.terminalId };
    return { ok: false, error: body.error || `Could not open the login terminal (${res.status})` };
  } catch {
    return { ok: false, error: 'Could not reach the server' };
  }
}

/** "Claude Code isn't logged in on mbp" / "Claude Code and Codex aren't logged in on mbp". */
export function loginNeededTitle(needed: readonly CliAuthInfo[], host: string): string {
  const names = needed.map((c) => CLI_AUTH_LABELS[c.cli]);
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} aren't` : `${names[0]} isn't`;
  return `${who} logged in on ${host}`;
}
