/**
 * `aasc-server allow-without-asking [on|off|status] [--json]` (Dec 28 2026): may the sessions on this box create,
 * message, rename, close and kill each other, and delete notes and history, with no Allow card (server/mcp/freehand.ts)?
 *
 * On a desktop it is a switch in Settings → CENTRAL. A headless server has no window to answer a card or to turn this
 * on in, and a paired phone may only turn it off, so this is its switch. It reads and writes the running server's
 * GET/PUT /api/every-session-setting (this machine only) and applies at the next call.
 */
import { EXIT, errorOf, type AdminClient } from './http.js';

export interface AllowWithoutAskingDeps {
  client: AdminClient;
  /** What follows `allow-without-asking`: [], ['status'], ['on'] or ['off']. */
  args: string[];
  json: boolean;
  out: (line: string) => void;
}

const USAGE = 'Usage: aasc-server allow-without-asking on|off|status [--json]';
const PATH = '/api/every-session-setting';

function report(on: boolean, deps: AllowWithoutAskingDeps): void {
  if (deps.json) {
    deps.out(JSON.stringify({ allowWithoutAsking: on }, null, 2));
    return;
  }
  deps.out(`Allow without asking: ${on ? 'on' : 'off'}`);
  deps.out(on
    ? '  Sessions can create, message, rename, close and kill any session on this server, and delete notes and history. Cloud actions still ask.'
    : '  A session asks before it types into, opens or ends another one.');
}

export async function runAllowWithoutAsking(deps: AllowWithoutAskingDeps): Promise<number> {
  const [action = 'status', ...extra] = deps.args;
  if (extra.length > 0 || !['status', 'on', 'off'].includes(action)) {
    deps.out(USAGE);
    return EXIT.USAGE;
  }
  const asked = action !== 'status';
  const res = asked
    ? await deps.client.request('PUT', PATH, { allowWithoutAsking: action === 'on' })
    : await deps.client.request('GET', PATH);
  if (res.status !== 200) {
    deps.out(errorOf(res, asked ? 'Could not save the setting' : 'Could not read the setting'));
    return EXIT.FAILED;
  }
  const on = res.body?.allowWithoutAsking === true;
  // Saved, but central sessions are off on this server, so nothing runs under it.
  if (action === 'on' && !on) {
    deps.out('Saved, but central sessions are off on this server, so it does nothing until they are on.');
    return EXIT.FAILED;
  }
  report(on, deps);
  if (action === 'on' && !deps.json) deps.out('  Restart the sessions already running to give them the new tools.');
  return EXIT.OK;
}
