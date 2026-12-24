// Hook statistics live on plain Node ($NODE) and on the front door ($RUST, switched): the same hooks to both, then the
// counts, rates and the hook_stats message compared. Times (delivery latency, processing) differ by nature: only their
// shape and a coarse latency are compared. Run through hookstats-live.sh.
import { spawn } from 'node:child_process';
import { request } from 'node:http';
const { NODE, RUST, WS } = process.env;
const { default: WebSocket } = await import(WS);
const sides = [{ name: 'node', base: NODE }, { name: 'rust', base: RUST }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = (s, path, method = 'GET', body) => new Promise((done, fail) => {
  const headers = body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) };
  const req = request(`${s.base}${path}`, { method, headers }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, body: Buffer.concat(parts).toString() })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
let bad = 0, checks = 0;
const same = (what, [a, b]) => { checks++; const [x, y] = [a, b].map((v) => JSON.stringify(v)); if (process.env.SHOW) console.log(`${what}: ${x.slice(0, 400)}`); if (x !== y) { bad++; console.log(`DIFFER ${what}\n node ${x.slice(0, 900)}\n rust ${y.slice(0, 900)}`); } };
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
const both = async (what, f) => { const v = await Promise.all(sides.map(f)); same(what, v); return v; };
// A timing is a number that is ≥ 0; latency is compared to the second (each hook says it was sent ~N s ago).
const timing = (t, coarse) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v !== 'number' || v < 0 ? `bad ${v}` : coarse ? Math.round(v / 1000) : 'ms']));
const shape = (st) => ({ ...st, sampledAt: typeof st.sampledAt === 'number', events: Object.fromEntries(Object.entries(st.events).map(([e, v]) => [e, { ...v, latency: timing(v.latency, true), processing: timing(v.processing, false) }])) });
const stats = async (what) => both(what, async (s) => { const r = await ask(s, '/api/hook-stats'); return r.status === 200 ? shape(JSON.parse(r.body)) : r; });
const agent = spawn('sleep', ['300'], { stdio: 'ignore' }); // a living pid, so no card is ended by the process monitor
const sid = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const hook = (o) => both(`hook ${o.hook_event_name ?? o.event} ${JSON.stringify(o.hook_sent_at)}`, async (s) => {
  const r = await ask(s, '/api/hooks', 'POST', JSON.stringify({ session_id: sid(1), claude_pid: agent.pid, cwd: '/p/one', tty_path: '/dev/ttys91', cli_source: 'claude', transcript_path: '', ...o }));
  return [r.status, r.status === 200 ? 'ok' : r.body];
});
try {
  await both('reset', (s) => ask(s, '/api/hook-stats/reset', 'POST'));
  await stats('empty');
  // Sockets, to see the hook_stats message.
  const socks = await Promise.all(sides.map((s) => new Promise((done, fail) => {
    const ws = new WebSocket(`${s.base.replace('http', 'ws')}/`); const c = { ws, told: [] };
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)); (c.types ??= new Set()).add(m.type); if (m.type === 'hook_stats') c.told.push(m.stats); });
    ws.on('open', () => done(c)); ws.on('error', fail);
  })));
  await tick(300);
  const ago = (s) => Date.now() - s * 1000 - 300;
  await hook({ hook_event_name: 'SessionStart', source: 'startup', hook_sent_at: ago(3) });
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'hi', hook_sent_at: ago(5) });
  for (let i = 0; i < 4; i++) await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, hook_sent_at: ago(i) });
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', hook_sent_at: 'later' });
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', hook_sent_at: String(ago(2)) });
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', hook_sent_at: Date.now() + 60_000 });
  await hook({ hook_event_name: 'Nope' });
  await hook({ event: 'Stop', hook_sent_at: ago(1) });
  await hook({ hook_event_name: 'Stop', hook_sent_at: ago(1) });
  await stats('after hooks');
  await both('the card', (s) => ask(s, '/api/sessions').then((r) => Object.values(JSON.parse(r.body)).map((x) => [x.sessionId, x.status])));
  // The message: at most one a second, the last one with every hook in it.
  await tick(1500);
  if (process.env.SHOW) console.log('told', socks.map((c) => c.told.length), socks.map((c) => c.types));
  same('hook_stats sent', socks.map((c) => c.told.length > 0 && c.told.length <= 3));
  same('last hook_stats', socks.map((c) => shape(c.told.at(-1)).totalHooks));
  // POST /api/reset: every dashboard is told to clear its browser copy.
  await both('reset the browsers', (s) => ask(s, '/api/reset', 'POST').then((r) => [r.status, r.body]));
  await tick(500);
  same('told to clear', socks.map((c) => c.types.has('clearBrowserDb')));
  must('a dashboard was told to clear', socks.every((c) => c.types.has('clearBrowserDb')));
  await both('reset again', (s) => ask(s, '/api/hook-stats/reset', 'POST'));
  await stats('reset');
  await both('bad method', (s) => ask(s, '/api/hook-stats/reset').then((r) => r.status));
  for (const c of socks) c.ws.close();
} catch (e) { bad++; console.log(`NOT REACHED: ${e.message}`); }
agent.kill();
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
