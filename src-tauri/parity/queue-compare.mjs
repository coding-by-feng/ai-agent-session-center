// The shared prompt queue, live. Sessions come from hooks; then a seeded run of saves (valid, stale
// and current baseUpdatedAt, refused bodies), appends (text, images, refused), resumes, and writes
// sent straight to Node ($NODE), which stand in for MCP centrals: Rust learns of those only from
// Node's queue_update broadcast. After a write through the front door ($RUST) both reads are
// compared AT ONCE (the front door holds the answer until its copy has the write); after a write
// straight to Node they are compared once equal or after 2 s. Reads: GET /api/queues and
// GET /api/sessions/:id/queue for known, unknown and encoded ids.
const { RUST, NODE } = process.env;
const N = Number(process.argv[2] ?? 300);
let seed = 41;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
let n = 0;
const ids = ['q_s0', 'q_s1', 'q_s2', 'q_s3', 'q 空 4', 'q%5'];
const hook = (sid, event, fields = {}) => ({
  session_id: sid, cwd: `/work/q${ids.indexOf(sid)}`, transcript_path: `/work/q.jsonl`, tty_path: `/dev/ttys7${String(n % 100).padStart(2, '0')}`,
  claude_pid: null, agent_terminal_id: null, permission_mode: 'default', hook_event_name: event, hook_sent_at: Date.now(), ...fields,
});
const call = (base, method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
for (const sid of ids.slice(0, 4)) { await call(RUST, 'POST', '/api/hooks', hook(sid, 'SessionStart', { source: 'startup' })); n++; }
const enc = (id) => encodeURIComponent(id);
const version = new Map();
const item = () => pick([
  { id: `i${n++}`, text: pick(['fix it', '中文 ✓', 'é'.repeat(300), '"quoted"\n\\', '']), disabled: rnd() < 0.3, createdAt: 1796000000000 + n },
  { id: `i${n++}`, nested: { a: [1, 2.5, -3, 1e21, 0.1 + 0.2, null, true], b: { '': 'empty key', ' ': 'ls' } } },
  { id: `i${n++}`, steps: [{ text: '/clear' }, { effort: 'high' }], schedule: { at: 1796000000123.5 } },
  'a bare string item', 42,
]);
const automation = () => pick([undefined, null, { paused: true }, { loop: { every: 5, until: null } }, {}]);
const actions = {
  save: (base) => { const id = pick(ids); const b = { items: Array.from({ length: Math.floor(rnd() * 4) }, item), originClientId: pick([undefined, null, 'dev:win']) };
    const a = automation(); if (a !== undefined) b.automation = a;
    const mode = rnd(); if (mode < 0.4 && version.has(id)) b.baseUpdatedAt = version.get(id); else if (mode < 0.55) b.baseUpdatedAt = pick([1, 0]);
    return [base, 'PUT', `/api/sessions/${enc(id)}/queue`, b, id]; },
  'save refused': (base) => { const id = pick(ids); return [base, 'PUT', `/api/sessions/${enc(id)}/queue`, pick([{ items: 'x' }, { items: [], automation: [1] }, { items: [], originClientId: 'o'.repeat(201) }, { items: [], baseUpdatedAt: -1 }, { items: [], baseUpdatedAt: 1.5 }, {}]), id]; },
  append: (base) => { const id = pick(ids); return [base, 'POST', `/api/sessions/${enc(id)}/queue/items`, pick([{ text: '  shared text  ' }, { images: [{ name: 'a/b.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] }, { text: 'both', images: [{ name: '', dataUrl: 'data:image/gif;base64,R0lGOD==' }] }]), id]; },
  'append refused': (base) => { const id = pick(ids); return [base, 'POST', `/api/sessions/${enc(id)}/queue/items`, pick([{}, { text: '   ' }, { images: [{ name: 'x', dataUrl: 'data:text/plain;base64,AA==' }] }]), id]; },
  resume: (base) => { const id = pick(ids); return [base, 'POST', `/api/sessions/${enc(id)}/queue/resume`, {}, id]; },
};
const reads = (id) => ['/api/queues', `/api/sessions/${enc(id)}/queue`, `/api/sessions/${enc('never_seen')}/queue`, '/api/sessions/%ZZ/queue'];
const snapshot = async (base, id) => (await Promise.all(reads(id).map(async (p) => { const r = await fetch(`${base}${p}`); return `${r.status} ${await r.text()}`; }))).join('\n');
const reached = new Map();
let bad = 0;
for (let i = 1; i <= N; i++) {
  const name = pick(Object.keys(actions));
  const direct = rnd() < 0.35;
  const [base, method, path, body, id] = actions[name](direct ? NODE : RUST);
  const r = await call(base, method, path, body);
  if (r.status === 200) { try { const v = JSON.parse(r.text).updatedAt; if (typeof v === 'number') version.set(id, v); } catch {} }
  if (r.status === 409) { try { version.set(id, JSON.parse(r.text).queue.updatedAt); } catch {} }
  const key = `${direct ? 'node ' : ''}${name} ${r.status}`;
  reached.set(key, (reached.get(key) ?? 0) + 1);
  let [want, got] = [await snapshot(NODE, id), await snapshot(RUST, id)];
  for (let wait = 0; direct && want !== got && wait < 100; wait++) { await new Promise((ok) => setTimeout(ok, 20)); [want, got] = [await snapshot(NODE, id), await snapshot(RUST, id)]; }
  if (want === got) continue;
  if (bad++ < 2) { const at = [...want].findIndex((c, j) => c !== got[j]); console.log(`DIFFER after ${i} (${key}):\n  node …${want.slice(Math.max(0, at - 120), at + 120)}\n  rust …${got.slice(Math.max(0, at - 120), at + 120)}`); }
}
const final = JSON.parse(await (await fetch(`${NODE}/api/queues`)).text());
console.log(`reached: ${[...reached].sort().map(([k, v]) => `${k}×${v}`).join(', ')}; ${final.queues.length} queues, ${final.queues.reduce((s, q) => s + q.items.length, 0)} items`);
console.log(`${N - bad}/${N} queue reads equal`);
process.exit(bad ? 1 : 0);
