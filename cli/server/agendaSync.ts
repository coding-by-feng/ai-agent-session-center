/**
 * `aasc-server agenda-sync [status] [--json]` and `agenda-sync now` (Dec 8 2026, docs/feature/server/cloud-agenda-sync.md):
 * agenda cloud sync on a server with no screen, over the owner token to /api/resources/cloud/agenda (this machine only).
 *
 * Dec 19 2026: no `on` / `off`. The agenda syncs on its own whenever this server is signed in to AASC Cloud.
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
  /** What follows `agenda-sync`: [], ['status'] or ['now']. */
  args: string[];
  json: boolean;
  out: (line: string) => void;
  now: () => number;
}

const USAGE = 'Usage: aasc-server agenda-sync [status | now] [--json]';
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
    deps.out('Agenda sync is off: this server runs a version from before Dec 19 2026.');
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
  if (action === 'now' && rest.length === 0) return call(deps, 'POST', '/sync', {});
  deps.out(USAGE);
  return EXIT.USAGE;
}
