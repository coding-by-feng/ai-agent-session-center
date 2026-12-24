// Random hook sequences: Node's hookStats.ts (as processHookEvent feeds it) against server/src/hook_stats.rs.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
const H = await import(`${root}/server/hookStats.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const events = ['Stop', 'PreToolUse', 'PostToolUse', 'SessionStart', 'UserPromptSubmit', 'Notification', '', 0, null, undefined];
const sent = (): unknown => pick([undefined, 0, '', 1000, 999_000, 1_000_000, 1_000_400, 2_000_000, '999000', ' 999500 ', '0x10', 'abc', true, false, null, [999_900], [], ['5'], [true], {}, -1e308, 1.5, '-Infinity', 'Infinity', [[999_000]], [null]]);
type Op = [string, ...unknown[]];
const inputs: Op[][] = Array.from({ length: Number(cases) }, () => {
  let now = 1_000_000 + rnd(1000);
  const ops: Op[] = [];
  for (let i = rnd(rnd(4) ? 40 : 400); i > 0; i--) {
    now += pick([0, 0, 1, 7, 100, 1000, 30_000, 59_999, 60_000, 60_001, 120_000]);
    const r = rnd(20);
    if (r === 0) ops.push(['reset']);
    else if (r < 4) ops.push(['snap', now + pick([0, 0, 1, 59_999, 60_000, 60_001])]);
    else {
      const hook: Record<string, unknown> = {};
      const e = pick(events); if (e !== undefined) hook.hook_event_name = e;
      const s = sent(); if (s !== undefined) hook.hook_sent_at = s;
      ops.push(['rec', hook, now - pick([0, 1, 5]), pick([0, 0, 1, 2, 17, 0.5]), now]);
    }
  }
  ops.push(['snap', now]);
  return ops;
});
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const lines = run.stdout.split('\n');
const realNow = Date.now;
let bad = 0, snaps = 0, withLatency = 0;
inputs.forEach((ops, i) => {
  H.resetStats();
  const out: unknown[] = [];
  for (const [k, ...a] of ops) {
    if (k === 'reset') H.resetStats();
    else if (k === 'snap') { Date.now = () => a[0] as number; out.push(H.getStats()); snaps++; }
    else {
      const [hook, receivedAt, processing, now] = a as [any, number, number, number];
      // processHookEvent's two steps.
      let latency: number | null = null;
      if (hook.hook_sent_at) { latency = receivedAt - hook.hook_sent_at; if (latency < 0) latency = 0; }
      if (latency !== null && latency >= 0) withLatency++;
      Date.now = () => now;
      H.recordHook(hook.hook_event_name || 'unknown', latency, processing);
    }
  }
  Date.now = realNow;
  const want = JSON.stringify(out);
  if (want !== lines[i] && bad++ < 4) console.log(`DIFFER ${JSON.stringify(ops).slice(0, 300)}\n node ${want.slice(0, 600)}\n rust ${lines[i]?.slice(0, 600)}`);
});
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match (${snaps} snapshots, ${withLatency} latencies)`);
process.exit(bad ? 1 : 0);
