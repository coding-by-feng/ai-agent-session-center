// Stress for a queue reader: the corpus twice (past the 1 MB truncation) plus junk lines, appended
// to $QUEUE_FILE; then the reader's counters and
// /api/sessions from $BASE are compared with $NODE_BASE fed the same events over HTTP.
import { appendFileSync, readFileSync } from 'node:fs';
const { BASE, NODE_BASE, QUEUE_FILE } = process.env;
const events = readFileSync('src-tauri/parity/hooks.jsonl', 'utf8').split('\n').filter(Boolean);
const lines = [...events, '{"torn', ...events.slice(0, 3), 'not json', ...events.slice(3), '   ', '[1,'];
const text = lines.join('\n') + '\n';
let seed = 11;
const rnd = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const get = (base, p) => fetch(base + p).then((r) => r.json());
// TORN=1 cuts writes anywhere (harsher than the hook script, which appends whole lines; Node's own
// reader loses lines then too). Default: whole lines in random batches, as mq_append writes them.
if (process.env.TORN) {
  for (let at = 0; at < text.length;) {
    const n = 1 + rnd(9000);
    appendFileSync(QUEUE_FILE, text.slice(at, at + n));
    at += n;
    await new Promise((ok) => setTimeout(ok, rnd(40)));
  }
} else {
  for (let at = 0; at < lines.length;) {
    const n = 1 + rnd(12);
    for (const line of lines.slice(at, at + n)) appendFileSync(QUEUE_FILE, `${line}\n`);
    at += n;
    await new Promise((ok) => setTimeout(ok, rnd(40)));
  }
}
const want = events.length * 2 + 3; // the junk: '{"torn' joined to nothing (own line), 'not json', '[1,'
for (let t = 0; t < 1000; t++) { const m = await get(BASE, '/api/mq-stats'); if (m.linesProcessed + m.linesErrored >= want) break; await new Promise((ok) => setTimeout(ok, 20)); }
const stats = await get(BASE, '/api/mq-stats');
for (const line of lines) {
  let e; try { e = JSON.parse(line.trim()); } catch { continue; }
  await fetch(`${NODE_BASE}/api/hooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) }).then((r) => r.arrayBuffer());
}
const stable = (v, k = '') => Array.isArray(v) ? v.map((x) => stable(x))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([kk, x]) => [kk, stable(x, kk)]))
  : typeof v === 'number' && (v > 1e12 || /(At|Time|time|Ms|duration|elapsed|Duration)$/.test(k)) ? '<t>'
  : typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? '<t>' : v;
const [rust, node] = [JSON.stringify(stable(await get(BASE, '/api/sessions'))), JSON.stringify(stable(await get(NODE_BASE, '/api/sessions')))];
console.log(`bytes ${text.length}; processed ${stats.linesProcessed}, errored ${stats.linesErrored} (want ${events.length * 2} + 3 junk), truncations ${stats.truncations}, partial ${stats.hasPartialLine}`);
console.log(`sessions: ${rust === node ? 'same as Node' : 'DIFFER'} (${Object.keys(JSON.parse(rust)).length} sessions)`);
process.exit(rust === node && stats.linesProcessed === events.length * 2 && stats.linesErrored === 3 && stats.truncations > 0 ? 0 : 1);
