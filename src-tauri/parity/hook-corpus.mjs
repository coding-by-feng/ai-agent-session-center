// Hook corpus for Lite Plus parity (P0).
//   node hook-corpus.mjs scrub <queue.jsonl> > hooks.jsonl   scrubbed, re-keyed copy of real hook lines
//   node hook-corpus.mjs record|check <hooks.jsonl> <states.jsonl>  POST each line to a running
//     scratch server's /api/hooks ($BASE), read /api/sessions after it; record writes the
//     states, check compares with them and exits 1 on any difference.
// scrub keeps event names, fields, enums, tool names and models; ids, paths and text become stand-ins,
// and no event claims a pid or terminal; each real tty becomes a fake /dev/ttys9NN (Priority 5 needs one).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const [mode, input, statesFile] = process.argv.slice(2);
const KEEP = new Set(['hook_event_name', 'trigger', 'term_program', 'term', 'agent_type', 'claude_agent_type', 'agent_color',
  'permission_mode', 'effort', 'stop_hook_active', 'source', 'notification_type', 'tool_name', 'reason', 'is_interrupt', 'model',
  'prompt_cache_likely_expired', 'tmux', 'is_ghostty', 'team_name']);
const NULLED = new Set(['claude_pid', 'agent_terminal_id', 'vscode_pid', 'kitty_pid', 'tab_id', 'window_id', 'startup_command', 'term_program_version']);
const IDS = new Set(['session_id', 'parent_session_id', 'prompt_id', 'tool_use_id', 'agent_id', 'claude_agent_id']);
const PATHS = new Set(['cwd', 'transcript_path', 'claude_project_dir', 'scratchpad_dir', 'agent_transcript_path']);

function scrub(lines) {
  const maps = {}, map = (kind, v) => { const m = (maps[kind] ??= new Map()); if (!m.has(v)) m.set(v, `${kind}${m.size + 1}`); return m.get(v); };
  const text = (v) => (typeof v === 'string' ? `text(${v.length})`.padEnd(v.length, 'x').slice(0, v.length) : v); // same length, so length caps still bite
  const deep = (v) => (Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : text(v));
  return lines.map((e, i) => Object.fromEntries(Object.entries(e).map(([k, v]) => {
    if (v === null || typeof v === 'boolean' || typeof v === 'number' && k !== 'hook_sent_at') return [k, NULLED.has(k) ? null : v];
    if (k === 'hook_sent_at') return [k, 1796000000000 + i * 1000];
    if (NULLED.has(k)) return [k, null];
    if (k === 'tty_path') return [k, `/dev/ttys${900 + Number(map('tty', String(v)).slice(3))}`];
    if (KEEP.has(k)) return [k, v];
    if (IDS.has(k)) return [k, map(k === 'parent_session_id' ? 'session_id' : k, String(v))];
    if (PATHS.has(k)) return [k, k === 'cwd' || k === 'claude_project_dir' ? `/work/${map('dir', String(v))}` : `/work/${map(k, String(v))}.jsonl`];
    if (k === 'agent_name' || k === 'session_title') return [k, map(k, String(v))];
    return [k, deep(v)];
  })));
}

// The state a client sees, without clock values: epoch-ms numbers and *At/time fields become "<t>".
// Random ids (a request with no call id) are labelled by first appearance, so a kept id and a
// replaced one still read differently.
const uuids = new Map();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const stable = (v, k = '') => typeof v === 'string' && UUID.test(v) ? (uuids.has(v) || uuids.set(v, `<uuid${uuids.size + 1}>`), uuids.get(v)) : Array.isArray(v) ? v.map((x) => stable(x))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([kk, x]) => [kk, stable(x, kk)]))
  : typeof v === 'number' && (v > 1e12 || /(At|Time|time|Ms|duration|elapsed|Duration)$/.test(k)) ? '<t>'
  : typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? '<t>' : v;

async function run(events) {
  // POST /api/hooks runs the same processHookEvent as the queue reader, without its file-watch
  // debounce (~190 ms an event), so the feed stays well inside the 30 s auto-idle timer.
  const BASE = process.env.BASE ?? 'http://127.0.0.1:3999', QUEUE = process.env.QUEUE_FILE;
  // QUEUE_FILE: append to the hook queue instead and wait until BASE's /api/mq-stats counts the line.
  // Only for a reader without the 30 s timer in its state (the Rust store); Node is too slow here.
  const counted = async () => { const m = await fetch(`${BASE}/api/mq-stats`).then((r) => r.json()); return m.linesProcessed + m.linesErrored; };
  const viaQueue = async (e) => {
    const before = await counted();
    appendFileSync(QUEUE, `${JSON.stringify(e)}\n`);
    for (let t = 0; t < 400 && (await counted()) <= before; t++) await new Promise((ok) => setTimeout(ok, 10));
  };
  const states = [], started = Date.now();
  for (const [i, e] of events.entries()) {
    if (QUEUE) await viaQueue(e); else {
      // At most 80 hooks a second: Node refuses past 100/s per address (hookRateLimitMiddleware),
      // which an unloaded machine reaches (284 events still take under 4 s).
      const wait = 12.5 - (Date.now() - (run.last ?? 0));
      if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
      run.last = Date.now();
      const res = await fetch(`${BASE}/api/hooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) });
      if (res.status === 429) throw new Error('hook rate limit hit: slow the feed');
      await res.arrayBuffer();
    }
    states.push(JSON.stringify({ i, event: e.hook_event_name, sessions: stable(await fetch(`${BASE}/api/sessions`).then((r) => r.json())) }));
  }
  // Auto-idle turns a quiet `prompting` card into `waiting` after 30 s of wall time: a slower feed
  // records timing, not hook logic.
  if (!QUEUE && Date.now() - started > 25_000) throw new Error(`feed took ${Date.now() - started} ms; over 25 s the 30 s auto-idle timer can fire`);
  return states;
}

const read = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean);
if (mode === 'scrub') {
  const lines = read(input).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  process.stdout.write(scrub(lines).map((e) => JSON.stringify(e)).join('\n') + '\n');
} else if (mode === 'record' || mode === 'check') {
  const states = await run(read(input).map((l) => JSON.parse(l)));
  if (mode === 'record') { writeFileSync(statesFile, states.join('\n') + '\n'); process.stdout.write(`recorded ${states.length} states\n`); }
  else {
    if (process.env.GOT_FILE) writeFileSync(process.env.GOT_FILE, states.join('\n') + '\n');
    const want = read(statesFile), bad = states.filter((s, i) => s !== want[i]);
    process.stdout.write(`${states.length - bad.length}/${want.length} states match\n`);
    if (bad.length) { const i = states.indexOf(bad[0]); process.stdout.write(`first difference at ${i}\n want ${want[i]?.slice(0, 800)}\n got  ${bad[0].slice(0, 800)}\n`); }
    process.exit(bad.length || states.length !== want.length ? 1 : 0);
  }
} else { process.stderr.write('usage: hook-corpus.mjs scrub|record|check …\n'); process.exit(2); }
