// Which session fields differ between two recorded state files (want, got), counted over all
// states: `node state-diff.mjs want.jsonl got.jsonl [field]` (with a field, its first difference).
import { readFileSync } from 'node:fs';
const [wantF, gotF, only] = process.argv.slice(2);
const read = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const [want, got] = [read(wantF), read(gotF)];
const counts = new Map();
let shown = false;
want.forEach((w, i) => {
  const g = got[i]?.sessions ?? {};
  for (const id of new Set([...Object.keys(w.sessions), ...Object.keys(g)])) {
    const a = w.sessions[id] ?? {}, b = g[id] ?? {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (only === k && !shown) { shown = true; console.log(`state ${i} (${w.event}) ${id}.${k}\n want ${JSON.stringify(a[k])?.slice(0, 700)}\n got  ${JSON.stringify(b[k])?.slice(0, 700)}`); }
    }
  }
});
console.log([...counts].sort((x, y) => y[1] - x[1]).map(([k, c]) => `${k} ${c}`).join('\n') || 'no differences');
