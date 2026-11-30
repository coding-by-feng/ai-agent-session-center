// The approval timer, live: hooks go to the front door ($RUST, which forwards them to Node, $NODE),
// then after each wait both servers' /api/sessions are compared. Each scenario is its own session;
// times sit well clear of the 3 s / 8 s / 15 s timeouts. Random request ids are labelled per server.
const { RUST, NODE } = process.env;
let n = 0;
const sid = (name) => `appr_${name}`;
const hook = (name, event, fields = {}, extra = {}) => ({
  session_id: sid(name), cwd: `/work/${name}`, transcript_path: `/work/${name}.jsonl`, tty_path: `/dev/ttys7${String(n % 100).padStart(2, '0')}`,
  claude_pid: null, agent_terminal_id: null, permission_mode: 'default', hook_event_name: event, hook_sent_at: 1796000000000 + n++ * 1000, ...extra, ...fields,
});
const post = (e) => fetch(`${RUST}/api/hooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) }).then((r) => r.arrayBuffer());
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const scenarios = {
  read: [['PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/work/a' } }]],
  ask: [['PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_a', tool_input: { questions: [{ question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] }] } }]],
  plan: [['PreToolUse', { tool_name: 'EnterPlanMode', tool_input: {} }]],
  fetch: [['PreToolUse', { tool_name: 'WebFetch', tool_input: { url: 'https://example.test' } }]],
  bash: [['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'make' } }]],
  bypass: [['PreToolUse', { tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command: 'ls' } }]],
  bypassAsk: [['PreToolUse', { tool_name: 'AskUserQuestion', permission_mode: 'bypassPermissions', tool_input: { questions: [] } }]],
  done: [['PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/e' } }], ['PostToolUse', { tool_name: 'Edit' }]],
  unwatched: [['PreToolUse', { tool_name: 'mcp__x__y', tool_input: { a: 1 } }]],
  codex: [['PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/work/c' } }]],
  gemini: [['PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/work/g' } }]],
  notified: [['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm x' } }], ['Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }]],
};
const cli = { codex: { cli_source: 'codex' }, gemini: { cli_source: 'gemini' } };
for (const name of Object.keys(scenarios)) {
  await post(hook(name, 'SessionStart', { source: 'startup' }, cli[name]));
  await post(hook(name, 'UserPromptSubmit', { prompt: 'go' }, cli[name]));
}
const started = Date.now();
for (const [name, steps] of Object.entries(scenarios)) for (const [event, fields] of steps) await post(hook(name, event, fields, cli[name]));
// A tool replaced before its timer fires: the second call's timer is the one that counts.
await post(hook('read', 'PreToolUse', { tool_name: 'Grep', tool_input: { pattern: 'p' } }));
const label = () => { const m = new Map(); return (k, v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(v) ? (m.has(v) || m.set(v, `<uuid${m.size + 1}>`), m.get(v)) : typeof v === 'number' && v > 1e12 ? '<t>' : v; };
const state = async (base) => JSON.stringify(await fetch(`${base}/api/sessions`).then((r) => r.json()), label());
let bad = 0;
for (const at of [1_500, 4_500, 10_000, 17_000]) {
  await sleep(at - (Date.now() - started));
  const [r, d] = [await state(RUST), await state(NODE)];
  const rs = JSON.parse(r), ds = JSON.parse(d);
  const summary = Object.keys(ds).map((k) => `${k.slice(5)}:${ds[k].status}`).join(' ');
  if (r === d) { console.log(`t=${at / 1000}s same  ${summary}`); continue; }
  bad++;
  for (const k of Object.keys(ds)) for (const f of Object.keys({ ...ds[k], ...rs[k] })) {
    if (JSON.stringify(ds[k][f]) !== JSON.stringify(rs[k]?.[f])) console.log(`t=${at / 1000}s DIFFER ${k}.${f}\n  node ${JSON.stringify(ds[k][f])?.slice(0, 200)}\n  rust ${JSON.stringify(rs[k]?.[f])?.slice(0, 200)}`);
  }
}
process.exit(bad ? 1 : 0);
