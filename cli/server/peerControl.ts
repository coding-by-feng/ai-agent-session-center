/**
 * `aasc-server peer-control [--json]`, `peer-control allow <computer>`, `peer-control allow-ask <computer>`, `peer-control allow-act <computer>` (R3, Dec 15 2026),
 * `peer-control off <computer>`, `peer-control activity` (Dec 8 2026; `allow-ask` R2, Dec 10 2026,
 * docs/feature/server/peer-control.md): peer control on a server with no screen.
 * Dec 19 2026 (plan Part A): `peer-control allow-manage <computer>` (its centrals may also end, archive, restart or
 * switch a shared session's agent) and `peer-control people <computer> <off|read|ask|act|manage|full>` (a person at that
 * computer's window).
 * Dec 31 2026: `peer-control allow-full <computer>`: Full control, on every session here, shared or not, with new sessions
 * and project files.
 *
 * A paired computer's centrals may read the sessions this server shares only after its owner allows that computer.
 * On a desktop that's a box on the computer's row in the devices panel; a headless server's owner answers here, over
 * the owner token (GET/PUT /api/peer-control/computers, GET /api/peer-control/activity, this machine only).
 * <computer> is its name (any case) or a unique start of its ID.
 */
import { ago } from './devices.js';
import { EXIT, errorOf, safeText, type AdminClient } from './http.js';

type Level = 'off' | 'read' | 'ask' | 'act' | 'manage' | 'full';
const LEVELS: readonly Level[] = ['off', 'read', 'ask', 'act', 'manage', 'full'];

/** What a level lets that computer do here, in a few words. */
function mayWords(level: Level): string {
  switch (level) {
    case 'full': return 'have full control';
    case 'manage': return 'may read, ask, act and end or restart';
    case 'act': return 'may read, ask and act';
    case 'ask': return 'may read and ask';
    case 'read': return 'may read';
    case 'off': return 'off';
  }
}

interface ComputerRow {
  computerId: string;
  label: string;
  level: Level;
  /** Dec 19 2026; absent from an older server. */
  people?: Level;
  lastSeenAt: number | null;
  lastUsedAt: number | null;
}

interface ActivityRow {
  at: number;
  count: number;
  label: string;
  central: string;
  action: 'list' | 'get' | 'ask' | 'ask-status' | 'act';
  sessionId: string | null;
  outcome: string;
}

export interface PeerControlDeps {
  client: AdminClient;
  /** What follows `peer-control`: [] to list, ['allow', computer], ['allow-ask', computer], ['off', computer] or ['activity']. */
  args: string[];
  json: boolean;
  out: (line: string) => void;
  now: () => number;
}

const USAGE = 'Usage: aasc-server peer-control [allow <computer> | allow-ask <computer> | allow-act <computer> | allow-manage <computer> | allow-full <computer> | off <computer> | people <computer> <off|read|ask|act|manage|full> | activity] [--json]';
const BASE = '/api/peer-control';
const OLDER = 'This server has no peer control (it is older than Dec 8 2026).';

async function read<T>(client: AdminClient, path: string, key: string, what: string): Promise<T[] | string> {
  const res = await client.request('GET', `${BASE}${path}`);
  if (res.status === 404) return OLDER;
  if (res.status !== 200) return errorOf(res, `Could not read ${what}`);
  const rows = ((res.body as { data?: Record<string, unknown> } | null)?.data ?? {})[key];
  return Array.isArray(rows) ? (rows as T[]) : `Could not read ${what}`;
}

/** A computer by its name (any case), else by a unique start of its ID. */
export function pickComputer(rows: ComputerRow[], ref: string): ComputerRow | string {
  if (!ref) return 'Name a computer (see `aasc-server peer-control`).';
  const wanted = ref.trim().toLowerCase();
  const byName = rows.filter((r) => r.label.trim().toLowerCase() === wanted);
  if (byName.length === 1) return byName[0];
  const byId = rows.filter((r) => r.computerId.toLowerCase().startsWith(wanted));
  if (byName.length > 1 || byId.length > 1) return `More than one computer matches ${safeText(ref)}: use more of its ID.`;
  return byId[0] ?? `No paired computer is called or has an ID starting ${safeText(ref)}.`;
}

function fail(deps: PeerControlDeps, message: string): number {
  deps.out(message);
  return EXIT.FAILED;
}

async function list(deps: PeerControlDeps): Promise<number> {
  const rows = await read<ComputerRow>(deps.client, '/computers', 'computers', 'the paired computers');
  if (typeof rows === 'string') return fail(deps, rows);
  if (deps.json) {
    deps.out(JSON.stringify({ computers: rows }, null, 2));
    return EXIT.OK;
  }
  if (rows.length === 0) {
    deps.out('No computer is paired with this server.');
    return EXIT.OK;
  }
  deps.out('Paired computers, and whether their centrals may read the sessions this server shares:');
  for (const r of rows) {
    const used = r.level !== 'off' && r.lastUsedAt !== null ? ` · last used ${ago(r.lastUsedAt, deps.now())}` : '';
    const people = r.people !== undefined ? ` · people there ${mayWords(r.people)}` : '';
    deps.out(`  ${r.computerId.slice(0, 8)}  ${safeText(r.label)}  centrals ${mayWords(r.level)}${people}${used}`);
  }
  deps.out('  Change with `aasc-server peer-control allow <computer>`, `allow-ask`, `allow-act`, `allow-manage`, `allow-full`, `off <computer>`, or `people <computer> <level>`.');
  return EXIT.OK;
}

async function activity(deps: PeerControlDeps): Promise<number> {
  const rows = await read<ActivityRow>(deps.client, '/activity', 'activity', 'the activity');
  if (typeof rows === 'string') return fail(deps, rows);
  if (deps.json) {
    deps.out(JSON.stringify({ activity: rows }, null, 2));
    return EXIT.OK;
  }
  if (rows.length === 0) {
    deps.out("No paired computer's central has read anything here.");
    return EXIT.OK;
  }
  for (const r of rows.slice(0, 50)) {
    const id = safeText((r.sessionId ?? '').slice(0, 8));
    const what =
      r.action === 'list' ? 'listed the shared sessions'
        : r.action === 'ask' ? `asked session ${id}`
          : r.action === 'act' ? `acted on session ${id}`
          : r.action === 'ask-status' ? `read an ask's answer${id ? ` from session ${id}` : ''}`
            : `read session ${id}`;
    const times = r.count > 1 ? ` (${r.count} times)` : '';
    const outcome = r.outcome === 'ok' ? '' : ` · refused: ${safeText(r.outcome)}`;
    deps.out(`  ${ago(r.at, deps.now())}  ${safeText(r.label)} · ${safeText(r.central)} ${what}${times}${outcome}`);
  }
  return EXIT.OK;
}

export async function runPeerControl(deps: PeerControlDeps): Promise<number> {
  const [action, target = '', ...extra] = deps.args;
  if (action === undefined || action === 'list') return extra.length > 0 || target ? usage(deps) : list(deps);
  if (action === 'activity') return extra.length > 0 || target ? usage(deps) : activity(deps);
  if (action === 'people') return setPeople(deps, target, extra);
  if (extra.length > 0 || (action !== 'allow' && action !== 'allow-ask' && action !== 'allow-act' && action !== 'allow-manage' && action !== 'allow-full' && action !== 'off')) return usage(deps);

  const rows = await read<ComputerRow>(deps.client, '/computers', 'computers', 'the paired computers');
  if (typeof rows === 'string') return fail(deps, rows);
  const one = pickComputer(rows, target);
  if (typeof one === 'string') return fail(deps, one);
  const level: Level = action === 'allow-full' ? 'full' : action === 'allow-manage' ? 'manage' : action === 'allow-act' ? 'act' : action === 'allow-ask' ? 'ask' : action === 'allow' ? 'read' : 'off';
  const res = await deps.client.request('PUT', `${BASE}/computers/${encodeURIComponent(one.computerId)}`, { level });
  if (res.status !== 200) return fail(deps, errorOf(res, 'Could not change that computer'));
  deps.out(level === 'full'
    ? `${safeText(one.label)}'s centrals now have full control: every session on this server, shared or not, and they may start sessions and change project files.`
    : level === 'manage'
    ? `${safeText(one.label)}'s centrals may now read, ask, act on, and end, archive, restart or switch the agent of the sessions this server shares (never the others).`
    : level === 'act'
    ? `${safeText(one.label)}'s centrals may now read, ask and act on the sessions this server shares (queue, Esc, title, remark, alert level, room; never their dialogs or the others).`
    : level === 'ask'
    ? `${safeText(one.label)}'s centrals may now read the sessions this server shares and send them questions (never the others).`
    : level === 'read'
      ? `${safeText(one.label)}'s centrals may now read the sessions this server shares (never the others), and not ask them.`
      : `${safeText(one.label)}'s centrals can no longer read or ask anything here.`);
  return EXIT.OK;
}

/** `people <computer> <level>`: what a person at that computer's window may do here (Dec 19 2026). */
async function setPeople(deps: PeerControlDeps, target: string, extra: string[]): Promise<number> {
  const [raw, ...more] = extra;
  const level = LEVELS.find((l) => l === raw);
  if (!level || more.length > 0) return usage(deps);
  const rows = await read<ComputerRow>(deps.client, '/computers', 'computers', 'the paired computers');
  if (typeof rows === 'string') return fail(deps, rows);
  const one = pickComputer(rows, target);
  if (typeof one === 'string') return fail(deps, one);
  if (one.people === undefined) return fail(deps, 'This server is older than Dec 19 2026: it has no level for people.');
  const res = await deps.client.request('PUT', `${BASE}/computers/${encodeURIComponent(one.computerId)}`, { people: level });
  if (res.status !== 200) return fail(deps, errorOf(res, 'Could not change that computer'));
  deps.out(level === 'full'
    ? `People at ${safeText(one.label)} now have full control: every session on this server, shared or not, and they may start sessions and change project files.`
    : `People at ${safeText(one.label)} now ${mayWords(level)} on the sessions this server shares (never the others).`);
  return EXIT.OK;
}

function usage(deps: PeerControlDeps): number {
  deps.out(USAGE);
  return EXIT.USAGE;
}
