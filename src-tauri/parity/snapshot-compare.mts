// Random saved snapshots: Node's loadSnapshot then saveSnapshot (server/sessionStore.ts, its private maps exposed by a
// line appended as it loads) against server/src/session_snapshot.rs (examples/snapshot_replay). Each case starts from an
// empty store, as a fresh server does. process.kill answers signal 0 from the case's living pids and refuses any other
// signal. Run through offline-compare.sh (scratch HOME and data folder).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const [bin, cases, seed, root] = process.argv.slice(2);
if (!process.env.APP_USER_DATA || existsSync(`${process.env.HOME}/.claude`)) throw new Error('needs a scratch HOME and APP_USER_DATA');
const G = globalThis as any;
let exposed = false;
registerHooks({
  load(u, ctx, next) {
    const r = next(u, ctx);
    if (!/\/server\/sessionStore\.ts/.test(u)) return r;
    exposed = true;
    return { ...r, source: `${r.source}\nglobalThis.__snap = { sessions, pidToSession, pendingResume, projectSessionCounters, reset() { eventSeq = 0; lastSnapshotMqOffset = 0; } };\n` };
  },
});
let living = new Set<unknown>();
const realKill = process.kill;
process.kill = ((pid: unknown, sig?: unknown) => {
  if (sig !== 0) throw new Error(`refused to signal ${String(pid)}`);
  if (living.has(pid)) return true;
  throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
}) as typeof realKill;
const store = await import(pathToFileURL(`${root}/server/sessionStore.ts`).href);
if (!exposed || !G.__snap) throw new Error('store not exposed');
const file = `${process.env.APP_USER_DATA}/data/sessions-snapshot.json`;
mkdirSync(`${process.env.APP_USER_DATA}/data`, { recursive: true });

let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const maybe = (o: Record<string, unknown>, k: string, v: unknown) => { if (v !== undefined) o[k] = v; };
const PIDS = [101, 102, 103, 104, 105, 4242];
const run = (status: string) => ({ agentId: `a${rnd(9)}`, status, startedAt: 5, currentTool: 'Bash', currentTarget: 'ls' });
const card = (ids: string[], id: string): unknown => {
  if (!rnd(60)) return pick([null, 5, 'x', []]);
  const o: Record<string, unknown> = { sessionId: pick([id, id, id, pick(ids), `s${rnd(30)}`, undefined, '']) };
  maybe(o, 'source', pick(['ssh', 'ssh', 'ssh', 'hook', undefined, 'external']));
  maybe(o, 'status', pick(['idle', 'working', 'waiting', 'ended', 'approval', 'prompting', undefined]));
  maybe(o, 'animationState', pick(['Running', 'Idle', undefined]));
  maybe(o, 'cachedPid', pick([undefined, null, 0, ...PIDS, ...PIDS, '101']));
  maybe(o, 'terminalId', pick([undefined, null, '', 'term-1', `term-${rnd(5)}`]));
  maybe(o, 'lastTerminalId', pick([undefined, undefined, null, '', 'term-old']));
  maybe(o, 'events', rnd(40) ? pick([undefined, [], [{ type: 'Stop', timestamp: 3 }], null]) : pick(['bad', { a: 1 }, 0]));
  maybe(o, 'subagents', rnd(40) ? pick([undefined, [], [run('working'), run('done')], [run('ended')]]) : pick(['runs', { length: 1 }, { length: 0 }, 7, [null]]));
  maybe(o, 'isFloating', pick([undefined, undefined, undefined, true, false]));
  maybe(o, 'isFork', pick([undefined, undefined, true]));
  maybe(o, 'originSessionId', pick([undefined, undefined, 'o1', '']));
  maybe(o, 'isHistorical', pick([undefined, true, false]));
  maybe(o, 'lastActivityAt', pick([undefined, 0, 100, 200, 200, 300, null]));
  maybe(o, 'projectPath', pick([undefined, '', '/p/one', '/p/one', '/p/two']));
  maybe(o, 'pendingRequest', pick([undefined, undefined, { tool: 'Bash' }]));
  maybe(o, 'promptSuggestion', pick([undefined, undefined, 'next?']));
  maybe(o, 'title', pick([undefined, 'one', 'two']));
  return o;
};
const snapshot = (): string => {
  if (!rnd(40)) return pick(['', '{', 'null', '5', '[]', '{"version":1}']);
  const ids = Array.from({ length: rnd(7) }, () => pick([`s${rnd(30)}`, `external-${rnd(9)}`, `${rnd(9)}`]));
  const sessions: Record<string, unknown> = {};
  for (const id of ids) sessions[id] = card(ids, id);
  const ref = () => pick([...ids, 'gone', '']);
  const pidMap: Record<string, unknown> = {};
  for (let i = rnd(4); i > 0; i--) pidMap[String(pick([...PIDS, 'abc']))] = pick([ref(), ref(), 7]);
  const resume: Record<string, unknown> = {};
  for (let i = rnd(4); i > 0; i--) resume[`term-${rnd(6)}`] = rnd(30) ? pick([{ oldSessionId: ref(), timestamp: 1 }, { oldSessionId: '' }, 'x', 3]) : null;
  const counters: Record<string, unknown> = {};
  for (let i = rnd(4); i > 0; i--) counters[pick(['one', 'two', 'agent-manager', 'b'])] = rnd(9);
  const snap: Record<string, unknown> = {};
  maybe(snap, 'version', rnd(30) ? 1 : pick([2, '1', undefined]));
  maybe(snap, 'savedAt', 5);
  maybe(snap, 'eventSeq', pick([undefined, 0, 17, 900]));
  maybe(snap, 'mqOffset', pick([undefined, 0, 1234, 99]));
  maybe(snap, 'sessions', rnd(30) ? sessions : pick([{}, null, undefined, []]));
  maybe(snap, 'projectSessionCounters', pick([undefined, counters, counters]));
  maybe(snap, 'pidToSession', pick([undefined, pidMap, pidMap]));
  maybe(snap, 'pendingResume', pick([undefined, resume, resume]));
  return JSON.stringify(snap);
};
const inputs = Array.from({ length: Number(cases) }, () => ({
  text: snapshot(),
  alive: PIDS.filter(() => rnd(2) === 0),
  now: 1_796_000_000_000 + rnd(1000),
}));
const out = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (out.status !== 0) console.log(out.stderr.slice(0, 600));
const lines = out.stdout.split('\n');
// Rust writes the title counters in name order (Node: first-use order); both are compared in name order.
const canon = (text: string): string => {
  const o = JSON.parse(text);
  if (o.projectSessionCounters) o.projectSessionCounters = Object.fromEntries(Object.entries(o.projectSessionCounters).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify(o);
};
const realNow = Date.now;
let bad = 0, restored = 0, loads = 0;
inputs.forEach((c, i) => {
  const S = G.__snap;
  S.sessions.clear(); S.pidToSession.clear(); S.pendingResume.clear(); S.projectSessionCounters.clear(); S.reset();
  living = new Set(c.alive);
  Date.now = () => c.now;
  writeFileSync(file, c.text);
  const returned = store.loadSnapshot();
  if (returned) loads++;
  restored += S.sessions.size;
  store.saveSnapshot();
  Date.now = realNow;
  const want = JSON.stringify({ returned: returned ? returned.mqOffset : null, saved: canon(readFileSync(file, 'utf8')) });
  let got = lines[i] ?? '';
  try { const g = JSON.parse(got); got = JSON.stringify({ returned: g.returned, saved: canon(g.saved) }); } catch { /* shown as is */ }
  if (want !== got && bad++ < 4) console.log(`DIFFER ${c.text.slice(0, 700)}\n alive ${c.alive}\n node ${want.slice(0, 900)}\n rust ${got.slice(0, 900)}`);
});
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match (${loads} loaded, ${restored} cards restored)`);
process.exit(bad ? 1 : 0);
