// Random phone requests and sessions: Node's phoneRuleFor / opensTerminal / PHONE_ROOM_OPS (server/mobile/phoneProfile.ts)
// and canSeeSession / filterVisibleSessions / countHiddenSessions (server/sessionVisibility.ts) against
// server/src/access.rs.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
const P = await import(`${root}/server/mobile/phoneProfile.ts`);
const V = await import(`${root}/server/sessionVisibility.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];

// The table's paths, written out here only to aim the cases at it: Node's own table judges every one.
const TEMPLATES = [
  '/config', '/health-check', '/sessions', '/queues', '/terminals', '/known-projects', '/commands', '/codex/models',
  '/claude/models', '/presence', '/presence/control/(claim|release|release-all|request|grant)', '/agenda', '/agenda/:id',
  '/agenda/:id/toggle', '/tts/(synthesize|status)', '/sessions/:id/(source|transcript|queue)',
  '/sessions/:id/subagents/[^/]+/transcript', '/sessions/:id/(chat|changes|context-breakdown)', '/sessions/:id/changes/\\d+',
  '/sessions/:id/(queue|title|remark|muted|alerted|pinned|accent-color|character-model|ai-popup)', '/pinned-order',
  '/sessions/:id/(queue/resume|kill|resume|restart-terminal|reconnect-terminal|fork|clone)', '/sessions/:id/recap',
  '/sessions/:id', '/sessions/spawn-floating', '/queue-images', '/queue-media', '/terminal-files', '/sessions/:id/queue/items',
  '/sessions/:id/queue/sent', '/snippets', '/snippets/:id', '/snippets/:id/use', '/rooms', '/rooms/ops', '/alerts',
  '/alerts/:id/dismiss', '/db/sessions/:id', '/db/sessions/:id/notes', '/db/sessions/:id/note-media', '/db/notes/:id',
  '/note-media/:id', '/db/prompts', '/terminals/:id/output', '/terminals/:id/write', '/sessions/:id/prompt',
  '/sessions/:id/prompt/[A-Za-z0-9._:-]+', '/sessions/:id/requests/[^/]+/answer', '/voice/status', '/voice/call',
  '/voice/call/:id/end', '/voice/call/:id/progress', '/voice/call/:id/attach', '/voice/call/:id/skill',
  '/voice/call/:id/attach/[^/]+', '/voice/memory', '/voice/memory/:id', '/voice/dictate', '/terminals/:id', '/folders',
  '/files/(list|read|stream|search|grep|resolve)', '/skill-notes/favorites', '/phone-cloud/(status|browse)',
  '/phone-cloud/resources/:id/versions', '/phone-resources/(library|sync|projects)', '/phone-resources/item/[a-f0-9]{16}(/file)?',
  '/cli-versions', '/cli-versions/(claude|codex)/update', '/cli-auth', '/cli-auth/(claude|codex)/login', '/phone-confirms',
  '/phone-confirms/[^/]+',
  // Not in the table: Mac-only routes a phone must not reach.
  '/resources', '/mcp/tools', '/hooks', '/workspace', '/config/(x|hooks)', '/auth/password', '/terminals/:id/resize',
  '/sessions/:id/(source2|kill2)', '/db/search', '/settings',
];
const IDS = ['a', 'abc-123', '12', '0', '١٢', 'x.y', 'a:b', '%2F', '%2f', '..', '.', 'A', 'é', '0123456789abcdef', '0123456789ABCDEF',
  '0123456789abcde', '0123456789abcdef0', '', ' ', 'a b', 'SESSIONS', 'abc_def', '~', 'a%20b', '\u{1F600}', 'x\ty', 'a?b', 'a#b'];
const WORDS = [...new Set(TEMPLATES.join('/').split(/[/()|]+/).filter((w) => /^[a-z-]+$/.test(w)))];
const id = (): string => pick(IDS);
const fill = (t: string): string => t
  .replace(/\[a-f0-9\]\{16\}\(\/file\)\?/g, () => pick(['0123456789abcdef', 'deadbeefdeadbeef/file', '0123456789ABCDEF', 'abc', 'deadbeefdeadbeef/x']))
  .replace(/\\d\+/g, () => pick(['12', '0', '١٢', 'a', '1a', '']))
  .replace(/\[A-Za-z0-9\._:-\]\+/g, id)
  .replace(/\[\^\/\]\+/g, id)
  .replace(/:id\b/g, id)
  .replace(/\(([^()]+)\)/g, (_m, alts: string) => pick(alts.split('|')));
const mutate = (p: string): string => {
  switch (rnd(14)) {
    case 0: return p + '/';
    case 1: return p + '//';
    case 2: return p.toUpperCase();
    case 3: return p.replace(/^\/(\w)/, (_m, c: string) => `/${c.toUpperCase()}`);
    case 4: return p + '/' + pick([...WORDS, ...IDS]);
    case 5: return '/api' + p;
    case 6: return p.slice(1);
    case 7: return p.replace(/\/[^/]*$/, '');
    case 8: return p.replace(/\//g, '%2F');
    case 9: return p + '/..';
    case 10: return p.replace(/-/g, '_');
    default: return p;
  }
};
const randomPath = (): string => '/' + Array.from({ length: 1 + rnd(5) }, () => rnd(3) ? pick(WORDS) : id()).join('/');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'get', 'post', 'Post', 'GET|POST', '', 'ß', 'POST ', ' GET'];
const flag = (): unknown => pick([true, true, false, 1, 'true', null, undefined, 0, {}]);
const session = (): unknown => {
  if (!rnd(8)) return pick([null, 5, 'x', true, [], [true]]);
  const o: Record<string, unknown> = {};
  const v = flag();
  if (v !== undefined) o.remoteVisible = v;
  if (rnd(2)) o.name = pick(['a', 'b']);
  return o;
};
const inputs: unknown[][] = Array.from({ length: Number(cases) }, () => {
  const k = rnd(10);
  if (k < 7) {
    const method = rnd(4) ? pick(['GET', 'GET', 'POST', 'POST', 'PUT', 'PATCH', 'DELETE']) : pick(METHODS);
    const path = rnd(5) ? fill(pick(TEMPLATES)) : randomPath();
    return ['route', method, rnd(2) ? path : mutate(path)];
  }
  if (k === 7) return ['see', pick([true, false, false]), session()];
  if (k === 8) {
    const all: Record<string, unknown> = {};
    for (let i = rnd(6); i > 0; i--) all[pick(['s1', 's2', '7', '3', 'b', 'a', '10', '-1', '01'])] = session();
    return ['filter', pick([true, false, false]), all];
  }
  return ['roomop', pick(['create', 'rename', 'color', 'delete', 'move', 'reorder', 'alert-level', 'Create', '', 'set'])];
});
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const got = run.stdout.split('\n');
let bad = 0;
const seen: Record<string, number> = {};
for (const [i, c] of inputs.entries()) {
  let want: unknown;
  if (c[0] === 'route') {
    const rule = P.phoneRuleFor(c[1], c[2]);
    want = [rule, P.opensTerminal(c[1], c[2])];
    const key = rule ?? 'denied';
    seen[key] = (seen[key] ?? 0) + 1;
  } else if (c[0] === 'see') want = V.canSeeSession(c[1], c[2]);
  else if (c[0] === 'filter') want = [Object.keys(V.filterVisibleSessions(c[1], c[2])), V.countHiddenSessions(c[1], c[2])];
  else want = P.PHONE_ROOM_OPS.has(c[1]);
  if (c[0] !== 'route') seen[c[0] as string] = (seen[c[0] as string] ?? 0) + 1;
  const w = JSON.stringify(want);
  if (w !== got[i] && bad++ < 6) console.log(`DIFFER ${JSON.stringify(c).slice(0, 300)}\n node ${w}\n rust ${got[i]}`);
}
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
