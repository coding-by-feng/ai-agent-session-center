// The per-session setters, live: sessions are made with hooks through the front door ($RUST, which
// forwards to Node, $NODE), then a seeded run of setter requests (valid, invalid, unknown ids, ended
// sessions) goes through the front door, and both servers' /api/sessions are compared every few
// requests. Counts which actions and outcomes the run reached, so a pass says what it covered.
const { RUST, NODE } = process.env;
const N = Number(process.argv[2] ?? 400);
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rnd() * a.length)];
let n = 0;
const ids = Array.from({ length: 8 }, (_, i) => `edit_s${i}`);
const hook = (sid, event, fields = {}) => ({
  session_id: sid, cwd: `/work/${sid}`, transcript_path: `/work/${sid}.jsonl`, tty_path: `/dev/ttys8${String(n % 100).padStart(2, '0')}`,
  claude_pid: null, agent_terminal_id: null, permission_mode: 'default', hook_event_name: event, hook_sent_at: 1796000000000 + n++ * 1000, ...fields,
});
const send = (method, path, body) => fetch(`${RUST}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
for (const sid of ids) {
  await send('POST', '/api/hooks', hook(sid, 'SessionStart', { source: 'startup' }));
  await send('POST', '/api/hooks', hook(sid, 'UserPromptSubmit', { prompt: `work on ${sid}` }));
}
await send('POST', '/api/hooks', hook(ids[7], 'SessionEnd', { reason: 'other' }));
const sid = () => (rnd() < 0.08 ? 'no_such_session' : pick(ids));
const LEVELS = ['silent', 'quiet', 'normal', 'loud', 'urgent', null, 'bogus'];
const actions = {
  title: () => ['PUT', `/api/sessions/${sid()}/title`, pick([{ title: `T${n}` }, { title: '' }, { title: 'x'.repeat(501) }, { title: 7 }, {}])],
  remark: () => ['PUT', `/api/sessions/${sid()}/remark`, pick([{ remark: `R${n}` }, { remark: '' }, { remark: 'y'.repeat(201) }])],
  'ai-popup': () => ['PUT', `/api/sessions/${sid()}/ai-popup`, pick([{ aiPopupEnabled: false }, { aiPopupEnabled: true }, {}, { aiPopupEnabled: 'no' }])],
  'hook-level': () => ['PUT', `/api/sessions/${sid()}/hook-level`, pick([{ hookLevel: 'lite' }, { hookLevel: null }, { hookLevel: 'full' }])],
  'remote-visible': () => ['PUT', `/api/sessions/${sid()}/remote-visible`, pick([{ remoteVisible: true }, { remoteVisible: false }, { remoteVisible: 'yes' }])],
  'share-all': () => ['POST', '/api/sessions/share-all', {}],
  pinned: () => ['PUT', `/api/sessions/${sid()}/pinned`, pick([{ pinned: true }, { pinned: true }, { pinned: false }, { pinned: 1 }])],
  'pinned-order': () => ['PUT', '/api/pinned-order', { sessionIds: Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => sid()) }],
  'alert-level': () => ['PUT', `/api/sessions/${sid()}/alert-level`, { level: pick(LEVELS) }],
  muted: () => ['PUT', `/api/sessions/${sid()}/muted`, pick([{ muted: true }, { muted: false }, { muted: 0 }])],
  alerted: () => ['PUT', `/api/sessions/${sid()}/alerted`, pick([{ alerted: true }, { alerted: false }])],
  'accent-color': () => ['PUT', `/api/sessions/${sid()}/accent-color`, pick([{ color: '#ff0' }, { color: '' }, { color: 'c'.repeat(51) }])],
  'character-model': () => ['PUT', `/api/sessions/${sid()}/character-model`, pick([{ model: 'robot' }, { model: 'mech' }, { model: '' }])],
};
const label = () => { const m = new Map(); return (k, v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(v) ? (m.has(v) || m.set(v, `<uuid${m.size + 1}>`), m.get(v)) : typeof v === 'number' && v > 1e12 ? '<t>' : v; };
const state = async (base) => JSON.stringify(await fetch(`${base}/api/sessions`).then((r) => r.json()), label());
const reached = new Map();
let bad = 0, checks = 0;
for (let i = 1; i <= N; i++) {
  const name = pick(Object.keys(actions));
  const [method, path, body] = actions[name]();
  const r = await send(method, path, body);
  const k = `${name} ${r.status}`;
  reached.set(k, (reached.get(k) ?? 0) + 1);
  if (i % 10 !== 0 && i !== N) continue;
  checks++;
  const [want, got] = [await state(NODE), await state(RUST)];
  if (want === got) continue;
  if (bad++ < 2) {
    const at = [...want].findIndex((c, j) => c !== got[j]);
    console.log(`DIFFER after ${i} (${name}):\n  node …${want.slice(Math.max(0, at - 120), at + 80)}\n  rust …${got.slice(Math.max(0, at - 120), at + 80)}`);
  }
}
console.log(`reached: ${[...reached].sort().map(([k, v]) => `${k}×${v}`).join(', ')}`);
console.log(`${checks - bad}/${checks} checkpoints equal after ${N} setter requests`);
process.exit(bad ? 1 : 0);
