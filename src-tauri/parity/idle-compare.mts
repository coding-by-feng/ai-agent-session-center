// Auto-idle: Node's own startAutoIdle (server/autoIdleManager.ts) with a controlled clock and
// interval, against liteplus-server's Store::tick (examples/tick_replay), on every recorded
// session state at clock offsets either side of each timeout, plus copies switched to approval /
// input (with and without an open dialog) and two-tick sequences. Run with tsx from the repo.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const [bin] = process.argv.slice(2);
let tickFn: (() => void) | null = null;
let clock = 0;
globalThis.setInterval = ((fn: () => void) => { tickFn = fn; return 0; }) as unknown as typeof setInterval;
Date.now = () => clock;
const { startAutoIdle } = await import('../../server/autoIdleManager.ts');
const states = readFileSync('src-tauri/parity/hook-states.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).sessions);
const OFFSETS = [0, 10_000, 30_000, 30_001, 299_999, 300_001, 600_000, 600_001, 900_000, 900_001];
const variants = (sessions: Record<string, any>) => {
  const out = [sessions];
  for (const status of ['approval', 'input', 'connecting', 'ended']) {
    out.push(Object.fromEntries(Object.entries(sessions).map(([k, v]) => [k, { ...v, status }])));
  }
  out.push(Object.fromEntries(Object.entries(sessions).map(([k, v]) => [k, { ...v, status: 'approval', pendingRequest: { source: 'permission_request' } }])));
  out.push(Object.fromEntries(Object.entries(sessions).map(([k, v]) => [k, { ...v, status: 'approval', pendingRequest: { source: 'other' } }])));
  out.push(Object.fromEntries(Object.entries(sessions).map(([k, v]) => [k, { ...v, lastActivityAt: null }])));
  return out;
};
let total = 0, bad = 0, changed = 0, shown = false;
for (const state of states) {
  const inputs: string[] = [], expected: string[] = [];
  if (!Object.keys(state).length) continue;
  // Recorded times are masked ("<t>"): give each session a real one, 7 s apart, so they cross each
  // threshold at different ticks. The masked string stays in one variant (NaN elapsed).
  const last = 1_796_000_000_000;
  const timed = Object.fromEntries(Object.entries(state).map(([k, v]: [string, any], i) => [k, { ...v, lastActivityAt: last - i * 7_000 }]));
  for (const v of [...variants(timed), state]) {
    for (const ticks of [...OFFSETS.map((o) => [last + o]), [last + 30_001, last + 300_002], [last + 31_000, last + 331_000, last + 1_300_000]]) {
      const sessions = new Map(Object.entries(structuredClone(v)));
      const announced: string[][] = [];
      tickFn = null;
      startAutoIdle(sessions as any, (changed) => announced.push(changed.map((s: any) => s.sessionId)));
      for (const t of ticks) {
        const before = announced.length;
        clock = t; tickFn!();
        if (announced.length === before) announced.push([]);
      }
      const { stopAutoIdle } = await import('../../server/autoIdleManager.ts');
      stopAutoIdle();
      inputs.push(JSON.stringify({ ticks, sessions: v }));
      expected.push(JSON.stringify({ sessions: Object.fromEntries(sessions), announced }));
      if (announced.some((a) => a.length) || JSON.stringify(Object.fromEntries(sessions)) !== JSON.stringify(v)) changed++;
    }
  }
  // One binary run per recorded state: all states at once exhaust Node's heap.
  const got = execFileSync(bin, { input: inputs.join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().trim().split('\n');
  expected.forEach((e, i) => {
    total++;
    if (e === got[i]) return;
    bad++;
    if (!shown) { shown = true; console.log(`first difference: ${inputs[i].slice(0, 120)}\n  node ${e.slice(0, 300)}\n  rust ${got[i]?.slice(0, 300)}`); }
  });
}
console.log(`${total - bad}/${total} cases match (${changed} where a tick changed a session)`);
process.exit(bad || !changed ? 1 : 0);
