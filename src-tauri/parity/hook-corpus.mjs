// Hook corpus for Lite Plus parity (P0).
//   node hook-corpus.mjs scrub <queue.jsonl> > hooks.jsonl   scrubbed, re-keyed copy of real hook lines
//   node hook-corpus.mjs record|check <hooks.jsonl> <states.jsonl>  feed each line into a running
//     scratch server's queue ($QUEUE_FILE, $BASE), read /api/sessions after it; record writes the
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
  const text = (v) => (typeof v === 'string' ? `text(${v.length})` : v);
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
const stable = (v, k = '') => Array.isArray(v) ? v.map((x) => stable(x))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([kk, x]) => [kk, stable(x, kk)]))
  : typeof v === 'number' && (v > 1e12 || /(At|Time|time|Ms|duration|elapsed|Duration)$/.test(k)) ? '<t>'
  : typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? '<t>' : v;

async function run(events) {
  const BASE = process.env.BASE ?? 'http://127.0.0.1:3999', QUEUE = process.env.QUEUE_FILE;
  if (!QUEUE) throw new Error('QUEUE_FILE is required (the scratch server\'s queue.jsonl)');
  const get = (p) => fetch(BASE + p).then((r) => r.json());
  const states = [];
  for (const [i, e] of events.entries()) {
    const before = (await get('/api/mq-stats')).linesProcessed + (await get('/api/mq-stats')).linesErrored;
    appendFileSync(QUEUE, `${JSON.stringify(e)}\n`);
    for (let t = 0; t < 200; t++) {
      const s = await get('/api/mq-stats');
      if (s.linesProcessed + s.linesErrored > before) break;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    await new Promise((ok) => setTimeout(ok, 150)); // coalesced session updates settle
    states.push(JSON.stringify({ i, event: e.hook_event_name, sessions: stable(await get('/api/sessions')) }));
  }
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
    const want = read(statesFile), bad = states.filter((s, i) => s !== want[i]);
    process.stdout.write(`${states.length - bad.length}/${want.length} states match\n`);
    if (bad.length) { const i = states.indexOf(bad[0]); process.stdout.write(`first difference at ${i}\n want ${want[i]?.slice(0, 800)}\n got  ${bad[0].slice(0, 800)}\n`); }
    process.exit(bad.length || states.length !== want.length ? 1 : 0);
  }
} else { process.stderr.write('usage: hook-corpus.mjs scrub|record|check …\n'); process.exit(2); }
