// Rooms, live: sessions come from hooks through the front door ($RUST → Node, $NODE), then a seeded
// run of room-list pushes (valid, invalid, the same list again, unknown and repeated session ids,
// junk alert levels, unknown fields), sharing changes (which bump the revision) and deletes; both
// servers' GET /api/rooms are compared after every request. Prints what it reached.
const { RUST, NODE } = process.env;
const N = Number(process.argv[2] ?? 300);
let seed = 23;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
let n = 0;
const ids = Array.from({ length: 6 }, (_, i) => `room_s${i}`);
const hook = (sid, event, fields = {}) => ({
  session_id: sid, cwd: `/work/${sid}`, transcript_path: `/work/${sid}.jsonl`, tty_path: `/dev/ttys9${String(n % 100).padStart(2, '0')}`,
  claude_pid: null, agent_terminal_id: null, permission_mode: 'default', hook_event_name: event, hook_sent_at: 1796000000000 + n++ * 1000, ...fields,
});
const send = (method, path, body) => fetch(`${RUST}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
const start = async (sid) => { await send('POST', '/api/hooks', hook(sid, 'SessionStart', { source: 'startup' })); await send('POST', '/api/hooks', hook(sid, 'UserPromptSubmit', { prompt: `go ${sid}` })); };
for (const sid of ids) await start(sid);
// A room zod accepts (unknown fields, junk alert levels and any key order are accepted too);
// `bad` breaks one field so the whole list is refused.
const room = (bad = false) => {
  const r = { id: pick(['r1', 'r2', 'r3', 'r4', 'r5']), name: pick(['Cloud', '', 'Front', '房间', 'n'.repeat(100)]), sessionIds: Array.from({ length: Math.floor(rnd() * 4) }, () => pick([...ids, ...ids, 'unknown_session'])) };
  if (rnd() < 0.5) r.collapsed = rnd() < 0.5;
  if (rnd() < 0.5) r.createdAt = pick([0, 1796000000123, -5, 1.5]);
  if (rnd() < 0.3) r.roomIndex = pick([0, 3, -1, 1000000]);
  if (rnd() < 0.3) r.listOrder = pick([1, 0.5, -2]);
  if (rnd() < 0.3) r.color = pick(['#ff0', '', 'c'.repeat(64)]);
  if (rnd() < 0.4) r.alertLevel = pick(['loud', 'silent', 'urgent', 'nope', null, 3]);
  if (rnd() < 0.2) r.extra = { x: 1 };
  if (bad) Object.assign(r, pick([{ id: '' }, { id: 'x'.repeat(129) }, { name: 'n'.repeat(101) }, { collapsed: 'yes' }, { createdAt: '7' }, { roomIndex: 2.5 }, { roomIndex: 2000001 }, { color: 'c'.repeat(65) }, { sessionIds: [''] }, { sessionIds: ['y'.repeat(201)] }, { name: 5 }]));
  if (rnd() < 0.2) { const { id, ...rest } = r; return { ...rest, id }; }
  return r;
};
const uniqueRooms = (k) => { const seen = new Set(); return Array.from({ length: k }, () => room()).filter((r) => !seen.has(r.id) && seen.add(r.id)); };
let last = { rooms: [] };
const actions = {
  push: () => { last = { rooms: uniqueRooms(Math.floor(rnd() * 5)) }; return ['PUT', '/api/rooms', last]; },
  'push bad': () => ['PUT', '/api/rooms', { rooms: [...uniqueRooms(2), room(true)] }],
  'push duplicate id': () => ['PUT', '/api/rooms', { rooms: [room(), room()].map((r) => ({ ...r, id: 'r1' })) }],
  'push same': () => ['PUT', '/api/rooms', last],
  'push junk': () => ['PUT', '/api/rooms', pick([{}, { rooms: 'x' }, { rooms: [1] }, []])],
  share: () => ['PUT', `/api/sessions/${pick(ids)}/remote-visible`, { remoteVisible: rnd() < 0.5 }],
  'share-all': () => ['POST', '/api/sessions/share-all', {}],
  delete: () => ['DELETE', `/api/sessions/${pick(ids)}`, undefined],
  restart: () => ['HOOK', pick(ids)],
};
const state = (base) => fetch(`${base}/api/rooms`).then((r) => r.text());
const reached = new Map();
let bad = 0;
for (let i = 1; i <= N; i++) {
  const name = pick(Object.keys(actions));
  const [method, a, b] = actions[name]();
  const status = method === 'HOOK' ? (await start(a), 'ok') : (await send(method, a, b)).status;
  reached.set(`${name} ${status}`, (reached.get(`${name} ${status}`) ?? 0) + 1);
  const [want, got] = [await state(NODE), await state(RUST)];
  if (want === got) continue;
  if (bad++ < 2) console.log(`DIFFER after ${i} (${name}):\n  node ${want.slice(0, 400)}\n  rust ${got.slice(0, 400)}`);
}
const final = JSON.parse(await state(NODE));
console.log(`reached: ${[...reached].sort().map(([k, v]) => `${k}×${v}`).join(', ')}; final revision ${final.revision}, ${final.rooms.length} rooms`);
console.log(`${N - bad}/${N} room lists equal`);
process.exit(bad ? 1 : 0);
