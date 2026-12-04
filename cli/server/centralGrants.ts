/**
 * `aasc-server central-grants [list|remove <centralId> <tool>] [--json]` (Dec 4 2026): the "Always allow" grants a
 * person gave centrals on their confirmation cards (server/mcp/grants.ts). On a desktop, Settings → Advanced →
 * Central sessions lists and removes them; a headless server has no screen, and a paired phone can grant one, so
 * this is where it is taken back. It reads and writes the running server's GET/DELETE /api/mcp/grants (this machine
 * only, central sessions on); removing one makes that central ask again next time.
 */
import { EXIT, errorOf, type AdminClient } from './http.js';

export interface CentralGrantsDeps {
  client: AdminClient;
  args: string[];
  json: boolean;
  out: (line: string) => void;
}

const USAGE = 'Usage: aasc-server central-grants list | remove <centralId> <tool> [--json]';

interface GrantRow {
  centralId: string;
  tool: string;
  centralName: string | null;
  grantedAt: number;
}

const rowsOf = (body: unknown): GrantRow[] => {
  const grants = (body as { grants?: unknown })?.grants;
  return Array.isArray(grants)
    ? grants.filter((g): g is GrantRow => !!g && typeof g.centralId === 'string' && typeof g.tool === 'string')
    : [];
};

export async function runCentralGrants(deps: CentralGrantsDeps): Promise<number> {
  const [action = 'list', ...rest] = deps.args;
  if (action === 'list' && rest.length === 0) {
    const res = await deps.client.request('GET', '/api/mcp/grants');
    if (res.status === 404) {
      deps.out('Central sessions are off on this server, so there are no grants to list.');
      return EXIT.FAILED;
    }
    if (res.status !== 200) {
      deps.out(errorOf(res, 'Could not read the grants'));
      return EXIT.FAILED;
    }
    const rows = rowsOf(res.body);
    if (deps.json) {
      deps.out(JSON.stringify({ grants: rows }, null, 2));
      return EXIT.OK;
    }
    if (rows.length === 0) {
      deps.out('No central is always allowed anything: every confirmation asks.');
      return EXIT.OK;
    }
    deps.out('Always allowed (no confirmation card):');
    for (const g of rows) deps.out(`  ${g.centralName ?? 'Central'}  ${g.centralId}  ${g.tool}`);
    deps.out('Remove one with: aasc-server central-grants remove <centralId> <tool>');
    return EXIT.OK;
  }
  if (action === 'remove' && rest.length === 2) {
    const [centralId, tool] = rest;
    const res = await deps.client.request('DELETE', '/api/mcp/grants', { centralId, tool });
    if (res.status !== 200) {
      deps.out(errorOf(res, 'Could not remove the grant'));
      return EXIT.FAILED;
    }
    const removed = (res.body as { removed?: unknown })?.removed === true;
    if (deps.json) deps.out(JSON.stringify({ removed }, null, 2));
    else deps.out(removed ? `Removed: that central asks again before ${tool}.` : 'There was no such grant.');
    return removed ? EXIT.OK : EXIT.FAILED;
  }
  deps.out(USAGE);
  return EXIT.USAGE;
}
