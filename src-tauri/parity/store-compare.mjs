// Compares liteplus-server's session_store with the Node server's recorded states.
// Run from the repo root: node src-tauri/parity/store-compare.mjs <store_replay binary>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean);
const hooks = read('src-tauri/parity/hooks.jsonl'), want = read('src-tauri/parity/hook-states.jsonl');
// The same normalization as hook-corpus.mjs.
const stable = (v, k = '') => Array.isArray(v) ? v.map((x) => stable(x))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([kk, x]) => [kk, stable(x, kk)]))
  : typeof v === 'number' && (v > 1e12 || /(At|Time|time|Ms|duration|elapsed|Duration)$/.test(k)) ? '<t>'
  : typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? '<t>' : v;
const got = execFileSync(process.argv[2], { input: hooks.join('\n') + '\n', maxBuffer: 2 ** 30 }).toString().split('\n').filter(Boolean);
let bad = 0;
got.forEach((line, i) => {
  const mine = JSON.stringify({ i, event: hooks[i] && JSON.parse(hooks[i]).hook_event_name, sessions: stable(JSON.parse(line)) });
  if (mine === want[i]) return;
  if (bad++ === 0) {
    const w = JSON.parse(want[i]).sessions, g = JSON.parse(mine).sessions;
    for (const id of new Set([...Object.keys(w), ...Object.keys(g)])) {
      for (const key of new Set([...Object.keys(w[id] ?? {}), ...Object.keys(g[id] ?? {})])) {
        const a = JSON.stringify(w[id]?.[key]), b = JSON.stringify(g[id]?.[key]);
        if (a !== b) process.stdout.write(`state ${i} ${id}.${key}\n node ${a?.slice(0, 300)}\n rust ${b?.slice(0, 300)}\n`);
      }
    }
  }
});
process.stdout.write(`${got.length - bad}/${want.length} states match\n`);
process.exit(bad || got.length !== want.length ? 1 : 0);
