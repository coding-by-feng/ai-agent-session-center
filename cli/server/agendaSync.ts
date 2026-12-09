/**
 * `aasc-server agenda-sync [status] [--json]`, `agenda-sync on merge|account`, `agenda-sync off`,
 * `agenda-sync now` (Dec 8 2026, docs/feature/server/cloud-agenda-sync.md): agenda cloud sync on a server with no screen.
 *
 * On a desktop the switch is in the Cloud account dialog. Here it goes over the owner token to
 * /api/resources/cloud/agenda (this machine only). `on` needs to be told how to start:
 * merge uploads this server's tasks and adds the account's; account keeps this server's tasks here, unsent.
 */
import { ago } from './devices.js';
import { EXIT, safeText, type AdminClient, type AdminResponse } from './http.js';

interface SyncStatus {
  state: string;
  account: { backendOrigin: string; accountId: string } | null;
  lastSyncAt: number | null;
  pending: number;
  unsendable: number;
  message: string | null;
}

export interface AgendaSyncDeps {
  client: AdminClient;
  /** What follows `agenda-sync`: [], ['status'], ['on', 'merge' | 'account'], ['off'] or ['now']. */
  args: string[];
  json: boolean;
  out: (line: string) => void;
  now: () => number;
}

const USAGE = 'Usage: aasc-server agenda-sync [status | on merge | on account | off | now] [--json]';
const BASE = '/api/resources/cloud/agenda';
const MISSING = 'This server has no agenda sync: it is older than Dec 8 2026, or its cloud storage did not open.';

function messageOf(res: AdminResponse, fallback: string): string {
  const error = res.body && typeof res.body === 'object' ? (res.body as { error?: unknown }).error : undefined;
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message;
  return typeof message === 'string' && message ? safeText(message) : `${fallback} (HTTP ${res.status})`;
}

function report(deps: AgendaSyncDeps, s: SyncStatus): number {
  if (deps.json) {
    deps.out(JSON.stringify(s, null, 2));
    return EXIT.OK;
  }
  if (s.state === 'off') {
    deps.out('Agenda sync is off: the agenda stays on this server.');
  } else {
    const where = s.account ? ` with ${safeText(s.account.backendOrigin)} (account ${safeText(s.account.accountId.slice(0, 8))})` : '';
    deps.out(`Agenda sync is on${where}: ${safeText(s.state)}.`);
    deps.out(`  Last synced: ${ago(s.lastSyncAt, deps.now())} · ${s.pending} waiting${s.unsendable ? ` · ${s.unsendable} can't sync` : ''}`);
  }
  if (s.message) deps.out(`  ${safeText(s.message)}`);
  return EXIT.OK;
}

async function call(deps: AgendaSyncDeps, method: 'GET' | 'POST', path: string, body?: unknown): Promise<number> {
  const res = await deps.client.request(method, `${BASE}${path}`, body);
  if (res.status === 404) {
    deps.out(MISSING);
    return EXIT.FAILED;
  }
  const data = res.body && typeof res.body === 'object' ? (res.body as { data?: unknown }).data : undefined;
  if (res.status !== 200 || !data || typeof data !== 'object') {
    deps.out(messageOf(res, 'Agenda sync did not answer'));
    return EXIT.FAILED;
  }
  return report(deps, data as SyncStatus);
}

export async function runAgendaSync(deps: AgendaSyncDeps): Promise<number> {
  const [action = 'status', ...rest] = deps.args;
  if (action === 'status' && rest.length === 0) return call(deps, 'GET', '');
  if (action === 'off' && rest.length === 0) return call(deps, 'POST', '/disable', {});
  if (action === 'now' && rest.length === 0) return call(deps, 'POST', '/sync', {});
  if (action === 'on' && rest.length === 1 && (rest[0] === 'merge' || rest[0] === 'account')) {
    return call(deps, 'POST', '/enable', { mode: rest[0] });
  }
  if (action === 'on' && rest.length === 0) {
    deps.out('Say how this server starts:');
    deps.out('  aasc-server agenda-sync on merge     upload this server\'s tasks and add the account\'s');
    deps.out('  aasc-server agenda-sync on account   use the account\'s tasks; keep this server\'s here, unsent');
    return EXIT.USAGE;
  }
  deps.out(USAGE);
  return EXIT.USAGE;
}
