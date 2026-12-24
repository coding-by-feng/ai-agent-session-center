// The dashboard's sockets and what is told over them, live on plain Node ($NODE) and on the front door ($RUST, switched):
// the same devices do the same things on both, and each one's frames and answers are compared. Run through hub-live.sh.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, NODE_DATA, RUST_DATA, WS } = process.env;
const { default: WebSocket } = await import(WS);
const sides = [{ name: 'node', base: NODE, home: NODE_HOME, data: NODE_DATA }, { name: 'rust', base: RUST, home: RUST_HOME, data: RUST_DATA }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const U = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ask = (s, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${s.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], text: Buffer.concat(parts).toString() })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const as = (c) => (c ? { 'x-aasc-client-id': c, 'x-aasc-client-label': `The ${c}` } : {});
const send = (s, path, o, c, method = 'POST', headers = {}) => ask(s, path, { method, headers: { 'content-type': 'application/json', ...as(c), ...headers }, body: typeof o === 'string' ? o : JSON.stringify(o) });
const until = async (what, test, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(50); } };
let bad = 0, checks = 0;
// Ids and times by first appearance, folders by name.
const label = (s, text) => { s.names ??= new Map(); const m = s.names; return text.replaceAll(`/private${s.home}`, '<home>').replaceAll(s.home, '<home>').replace(/\bterm-\d+-[a-z0-9]+\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b1[0-9]{12}(?:\.\d+)?\b|\/dev\/ttys\d+|::1\b|::ffff:127\.0\.0\.1/g, (t) => { if (t.startsWith('0a1b2c3d')) return t; if (/^1\d{12}/.test(t)) return '<time>'; if (t.startsWith('::')) return '127.0.0.1'; if (!m.has(t)) m.set(t, `#${m.size}`); return m.get(t); }); };
const same = (what, values) => { checks++; const [a, b] = values.map((v, k) => label(sides[k], typeof v === 'string' ? v : JSON.stringify(v) ?? '')); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 500)}`); if (a !== b && bad++ < 16) { let i = 0; while (i < a.length && a[i] === b[i]) i++; console.log(`DIFFER ${what}\n  node …${a.slice(Math.max(0, i - 200), i + 300)}\n  rust …${b.slice(Math.max(0, i - 200), i + 300)}`); } };
const both = async (what, f) => { const v = await Promise.all(sides.map(f)); same(what, v); return v; };
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
// ---- sockets
// What both send about; the rest (hook statistics, plan usage, the chat's growth) is the original's still.
const KINDS = new Set(['snapshot', 'session_update', 'session_removed', 'presence_update', 'rooms_update', 'room_op', 'control_requested', 'queue_update', 'queue_sent', 'snippets_update', 'clearBrowserDb', 'terminal_geometry', 'terminal_closed', 'terminal_cleared', 'terminal_error', 'terminal_probe', 'probe', 'terminal_ready', 'terminal_exit']);
const seen = new Set();
const connect = (s, name, query, headers = {}) => new Promise((done, fail) => {
  const ws = new WebSocket(`${s.base.replace('http', 'ws')}/${query}`, { headers }), c = { ws, frames: [], out: {}, closed: null };
  (s.c ??= {})[name] = c;
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)); seen.add(`${s.name} ${m.type}`);
    if (m.type === 'terminal_output') { c.out[m.terminalId] = (c.out[m.terminalId] ?? '') + Buffer.from(m.data ?? '', 'base64').toString('latin1'); return; }
    if (!KINDS.has(m.type) && !/^terminal_/.test(m.type)) return;
    if (m.type === 'snapshot') { c.snapshot = m; c.frames.push({ type: 'snapshot', keys: Object.keys(m), sessions: Object.values(m.sessions).map((x) => [x.sessionId, x.title, x.status, x.queueCount]), teams: m.teams, hiddenCount: m.hiddenCount }); done(c); return; }
    if (m.type === 'session_update') { c.frames.push({ type: m.type, id: m.session.sessionId, status: m.session.status, title: m.session.title, queueCount: m.session.queueCount, replaces: m.session.replacesId, keys: Object.keys(m) }); return; }
    c.frames.push(m.type === 'terminal_probe' ? { ...m, serverMs: typeof m.serverMs === 'number' && m.serverMs >= 0 && m.serverMs < 1000 } : m);
  });
  ws.on('close', (code, why) => { c.closed = `${code} ${why}`; done(c); }); ws.on('error', fail);
});
const frame = (s, name, o) => s.c[name].ws.send(typeof o === 'string' ? o : JSON.stringify(o));
// Runs one step on both, then compares what every socket was told of it.
const quiet = async (s, ms) => { const size = () => Object.values(s.c ?? {}).reduce((n, c) => n + c.frames.length, 0); let was = -1; while (was !== size()) { was = size(); await tick(ms); } };
// Two updates of one card in a row are one, as a throttle joins them.
const told = (c) => { const f = c.frames.splice(0).map((m) => JSON.stringify(m)); return f.filter((x, i) => x !== f[i - 1]); };
const step = async (what, f, ms = 350) => {
  const answers = await Promise.all(sides.map(async (s) => { const a = await f(s); await quiet(s, ms); return a === undefined ? '' : a; }));
  same(what, answers);
  for (const n of new Set(sides.flatMap((s) => Object.keys(s.c ?? {})))) same(`${what}: told ${n}`, sides.map((s) => told(s.c[n])));
};
const reply = (r) => `${r.status} ${r.type} ${r.text}`;
const post = (path, o, c, method, headers) => (s) => send(s, typeof path === 'function' ? path(s) : path, o, c, method, headers).then(reply);
const get = (path, c, headers = {}) => (s) => ask(s, typeof path === 'function' ? path(s) : path, { headers: { ...as(c), ...headers } }).then(reply);
for (const s of sides) mkdirSync(join(s.home, 'proj'), { recursive: true });
await step('first', (s) => connect(s, 'mac', '?clientId=mac&label=The%20Mac').then(() => {}));
await step('no id', (s) => connect(s, 'none', '').then(() => {}));
await step('a terminal client', (s) => connect(s, 'cli', '?clientId=cli&label=cli&role=cli').then(() => {}));
await step('second', (s) => connect(s, 'phone', '?clientId=phone&label=%20A%0Aphone%00%20').then(() => {}));
await step('second window', (s) => connect(s, 'mac2', '?clientId=mac&label=Other').then(() => {}));
await step('a long id', (s) => connect(s, 'long', `?clientId=${'x'.repeat(130)}&label=${'y'.repeat(300)}`).then(() => {}));
await step('by header', (s) => connect(s, 'header', '?clientId=h', { 'x-aasc-role': ' CLI ' }).then(() => {}));
for (const n of ['header', 'long']) await step(`${n} leaves`, (s) => { s.c[n].ws.close(); return undefined; });
await step('devices', get('/api/presence', 'mac'));
// ---- driving
const C = '/api/presence/control/';
for (const o of [{ sessionId: 's' }, {}, { sessionId: '' }, { sessionId: 'x'.repeat(200) }, { sessionId: 'x'.repeat(201) }, { sessionId: 5 }, { sessionId: 's', force: true }, { sessionId: 's', force: 'x' }, [], '', '{', 'null', '"s"']) for (const a of ['claim', 'release', 'request', 'grant']) await step(`${a} ${JSON.stringify(o).slice(0, 60)}`, post(C + a, o, 'mac'), 120);
await step('claim, no id', post(C + 'claim', { sessionId: 's' }));
await step('claim', post(C + 'claim', { sessionId: 's1' }, 'mac'));
await step('claim again', post(C + 'claim', { sessionId: 's1' }, 'phone'));
await step('request', post(C + 'request', { sessionId: 's1' }, 'mac'));
await step('request, no id', post(C + 'request', { sessionId: 's1' }));
await step('request free', post(C + 'request', { sessionId: 'free' }, 'mac'));
await step('grant, not its driver', post(C + 'grant', { sessionId: 's1', toClientId: 'mac' }, 'mac'));
for (const toClientId of ['', 'x'.repeat(128), 'x'.repeat(129), 5]) await step(`grant to ${String(toClientId).slice(0, 5)}${String(toClientId).length}`, post(C + 'grant', { sessionId: 's2', toClientId }, 'phone'));
await step('grant', post(C + 'grant', { sessionId: 's1', toClientId: 'mac' }, 'phone'));
await step('grant, free', post(C + 'grant', { sessionId: 'free2', toClientId: 'unknown' }, 'phone'));
await step('release, not its', post(C + 'release', { sessionId: 's1' }, 'phone'));
await step('release', post(C + 'release', { sessionId: 's1' }, 'mac'));
for (const n of [3, 4, 5]) await step(`claim ${n}`, post(C + 'claim', { sessionId: `s${n}` }, 'phone'), 120);
await step('release all', post(C + 'release-all', {}, 'phone'));
await step('release all, no body', (s) => ask(s, C + 'release-all', { method: 'POST', headers: as('phone') }).then(reply));
await step('another action', post(C + 'steal', { sessionId: 's1' }, 'mac'));
await step('as text', (s) => ask(s, C + 'claim', { method: 'POST', headers: { ...as('mac'), 'content-type': 'text/plain' }, body: '{"sessionId":"s1"}' }).then(reply));
await step('a label in a header', post(C + 'claim', { sessionId: 's9' }, 'ghost', 'POST', { 'x-aasc-client-label': `  ${'L'.repeat(90)}\t` }));
// ---- the workspace
const snap = (n) => ({ version: 1, exportedAt: 5, rooms: [], sessions: [{ title: n, sshConfig: { host: 'localhost', port: 22, workingDir: '/p' } }, { title: n, sshConfig: { host: 'localhost', port: '22', workingDir: '/p' } }, { title: n, originalSessionId: 'o' }] });
const saved = (s) => { const f = join(s.data, 'workspace-snapshot.json'); return existsSync(f) ? readFileSync(f, 'utf8') : 'none'; };
await step('load none', get('/api/workspace/load', 'mac'));
for (const [c, o, h] of [['phone', snap('p')], ['mac', snap('m')], [undefined, snap('n')], ['cli', snap('c')], ['mac', snap('k'), { 'x-aasc-role': 'cli' }], ['mac', {}], ['mac', { version: 1 }], ['mac', { version: 0, sessions: [] }], ['mac', { version: 'x', sessions: [null] }], ['mac', { version: [], sessions: [1, 'x', [], {}, true, {}] }], ['mac', []], ['mac', ''], ['mac', '{'], ['mac', { version: 1, sessions: [], 5: 1, b: { c: [] }, a: 'é "\\' }]])
  { await step(`save ${c} ${JSON.stringify(o).slice(0, 40)}`, post('/api/workspace/save', o, c, 'POST', h), 120); await both(`saved ${c}`, async (s) => saved(s)); }
await step('save', post('/api/workspace/save', snap('m'), 'mac')); await both('saved', async (s) => saved(s));
await step('load', get('/api/workspace/load'));
for (const t of ['{', '', 'null', '[1, 2]', '﻿{}', '{"a":1e400}']) { for (const s of sides) writeFileSync(join(s.data, 'workspace-snapshot.json'), t); await step(`load ${t}`, get('/api/workspace/load'), 100); }
for (const s of sides) rmSync(join(s.data, 'workspace-snapshot.json'));
// ---- rooms
const room = (id, more = {}) => ({ id, name: `Room ${id}`, sessionIds: [], collapsed: false, createdAt: 1, ...more });
await step('rooms, not the writer', post('/api/rooms', { rooms: [room('a')] }, 'phone', 'PUT'));
for (const o of [{ rooms: [room('a'), room('b')] }, { rooms: [room('a'), room('b')] }, { rooms: [room('b'), room('a', { sessionIds: ['s1', 's2'], roomIndex: 3, listOrder: 1, color: '#fff' })] }, {}, [], '{', { rooms: 5 }, { rooms: [5] }]) await step(`rooms ${JSON.stringify(o).slice(0, 60)}`, post('/api/rooms', o, 'mac', 'PUT'), 150);
await step('read rooms', get('/api/rooms', 'phone'));
for (const o of [{ type: 'create', name: 'New' }, { type: 'create', name: '' }, { type: 'rename', roomId: 'a', name: 'Other' }, { type: 'rename', roomId: 'zz', name: 'Other' }, { type: 'delete', roomId: 'a' }, { type: 'move', sessionId: 's1', roomId: 'b' }, { type: 'reorder', roomIds: ['b', 'a'] }, { type: 'reorder', roomIds: ['b', 'zz'] }, { type: 'alert-level', roomId: 'a', level: 'high' }, { type: 'none' }, {}, '{', []]) await step(`op ${JSON.stringify(o)}`, post('/api/rooms/ops', o, 'phone'), 150);
await step('op, no id', post('/api/rooms/ops', { type: 'create', name: 'N' }));
for (let i = 0; i < 70; i++) { const [a] = await Promise.all(sides.map((s) => send(s, '/api/rooms/ops', { type: 'none' }, 'flood'))); if (a.status === 429) break; }
await step('op, too many', post('/api/rooms/ops', { type: 'create', name: 'N' }, 'flood'));
await step('op, another', post('/api/rooms/ops', { type: 'create', name: 'N' }, 'phone'));
// ---- the queue
const Q = `/api/sessions/${U(1)}/queue`, item = (n) => ({ id: n, text: `do ${n}`, position: n, createdAt: 5 });
const version = async (s) => JSON.parse((await ask(s, Q)).text).updatedAt;
await step('no queue', get(Q));
await step('queue', post(Q, { items: [item(1)], automation: { paused: true }, originClientId: 'mac:1' }, 'mac', 'PUT'));
await step('queue read', get(Q));
await step('queue on it', async (s) => send(s, Q, { items: [item(1), item(2)], baseUpdatedAt: await version(s) }, 'mac', 'PUT').then(reply));
await step('queue stale', post(Q, { items: [], baseUpdatedAt: 5 }, 'phone', 'PUT'));
for (const o of [{}, [], '', '{', { items: 1 }, { items: [], automation: [] }, { items: [], baseUpdatedAt: -1 }, { items: [], originClientId: 'x'.repeat(201) }]) await step(`queue ${JSON.stringify(o).slice(0, 50)}`, post(Q, o, 'mac', 'PUT'), 120);
for (const o of [{ text: ' shared ' }, { text: '' }, {}, '', { images: [{ name: 'a/b', dataUrl: 'data:image/png;base64,AA==' }] }, { images: [{ name: 'a', dataUrl: 'data:x' }] }, { text: 5 }]) await step(`append ${JSON.stringify(o)}`, post(`${Q}/items`, o, 'phone'), 150);
await step('every queue', get('/api/queues'));
for (const o of [{ text: ' do  1\n' }, { text: 'x', sentAt: 1_700_000_000_000 }, { text: '' }, { text: ' ' }, {}, '', { text: 'x', sentAt: 0 }]) await step(`sent ${JSON.stringify(o)}`, post(`${Q}/sent`, o, 'mac'), 150);
await step('sent read', get(`${Q}/sent`)); await step('sent read none', get('/api/sessions/nobody/queue/sent'));
await step('odd id', (s) => send(s, '/api/sessions/%zz/queue', { items: [] }, 'mac', 'PUT').then((r) => r.status));
await step('an id in other letters', post('/api/sessions/a%2Fb%20%C3%A9/queue', { items: [1] }, 'mac', 'PUT'));
// ---- saved prompts
const P = '/api/snippets';
await step('none saved', get(P));
for (const o of [{ text: ' one ', label: ' L ' }, { text: 'one' }, { text: 'two' }, { text: '' }, {}, '', '[]', { text: 'x', label: 'l'.repeat(121) }]) await step(`save ${JSON.stringify(o).slice(0, 40)}`, post(P, o, 'mac'), 150);
for (const [m, path, o] of [['PATCH', '/1', { label: ' N ' }], ['PATCH', '/9', { label: 'n' }], ['PATCH', '/x', { label: 'n' }], ['PATCH', '/1', {}], ['POST', '/1/use', {}], ['POST', '/9/use', {}], ['POST', '/%31/use', {}], ['POST', '/import', { snippets: [{ text: 'one' }, { text: 'three', useCount: 2, createdAt: 5 }] }], ['POST', '/import', { snippets: [{ text: 'one' }] }], ['POST', '/import', {}], ['DELETE', '/1', {}], ['DELETE', '/1', {}], ['DELETE', '/0', {}]]) await step(`${m} ${path} ${JSON.stringify(o)}`, post(P + path, o, 'mac', m), 150);
await step('saved prompt, odd id', (s) => send(s, `${P}/%zz`, {}, 'mac', 'DELETE').then((r) => r.status));
await step('saved prompts', get(P));
// ---- frames
const junk = ['', 'x', 'null', '[]', '{}', '{"type":5}', { type: 'update_queue_count', sessionId: U(9), count: 2 }, { type: 'terminal_subscribe' }, { type: 'terminal_subscribe', terminalId: 'term-none' }, { type: 'terminal_input', terminalId: 'term-none', data: 'x' }, { type: 'terminal_resize', terminalId: 'term-none', cols: 10, rows: 10 }, { type: 'terminal_clear', terminalId: 'term-none' }, { type: 'terminal_disconnect', terminalId: 'term-none' }];
for (const o of junk) await step(`frame ${JSON.stringify(o)}`, (s) => { frame(s, 'mac', o); }, 120);
// The card's process lives for the whole check: a dead one would be ended by the liveness check at a moment
// that differs between the two servers.
const agent = spawn('sleep', ['3600'], { stdio: 'ignore' });
const hook = async (s, o) => { const r = await send(s, '/api/hooks', { cwd: '/p/one', claude_pid: 999999, hook_sent_at: Date.now(), ...o }); if (r.status !== 200) throw new Error(`hook ${r.status} ${r.text}`); };
await step('a card', (s) => hook(s, { session_id: U(1), hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys91', claude_pid: agent.pid, cli_source: 'claude', transcript_path: '' }), 700);
await step('a snapshot with a card', (s) => connect(s, 'late', '?clientId=late&label=late').then(() => {}));
for (const count of [2, 0, 10_000, 10_001, -1, 1.5, '3']) await step(`queue count ${count}`, (s) => { frame(s, 'phone', { type: 'update_queue_count', sessionId: U(1), count }); }, 500);
await step('a move of a card', post('/api/rooms/ops', { type: 'move', sessionId: U(1), roomId: 'b' }, 'phone'));
// ---- sharing
const share = (on) => post(`/api/sessions/${U(1)}/remote-visible`, { remoteVisible: on }, 'mac', 'PUT');
for (const on of [true, true, false, false]) await step(`shared ${on}`, share(on));
await step('share all', post('/api/sessions/share-all', {}, 'mac')); await step('share all again', post('/api/sessions/share-all', {}, 'mac')); await step('not shared again', share(false));
await step('delete a card it has not', (s) => ask(s, '/api/sessions/no%20body', { method: 'DELETE', headers: as('mac') }).then(reply));
// Two switches at once: the last to come is what stays.
for (const [a, b] of [[true, false], [false, true], [true, true]]) await step(`muted ${a} then ${b}`, async (s) => { const first = send(s, `/api/sessions/${U(1)}/muted`, { muted: a }, 'mac', 'PUT'); await tick(5); await send(s, `/api/sessions/${U(1)}/muted`, { muted: b }, 'mac', 'PUT'); await first; const c = JSON.parse((await ask(s, '/api/sessions')).text); const card = (c.sessions ?? c)[U(1)]; return [card.muted, card.alertLevel]; }, 400);
await step('late leaves', (s) => { s.c.late.ws.close(); });
// ---- terminals
const start = (c, title) => async (s) => { const r = await send(s, '/api/terminals', { host: 'localhost', workingDir: join(s.home, 'proj'), command: 'claude', forceNew: true, sessionTitle: title }, c); const id = JSON.parse(r.text).terminalId; if (!id) throw new Error(r.text); (s.t ??= {})[title] = id; return r.status; };
const T = (o, title, name = 'mac') => (s) => { frame(s, name, { terminalId: s.t[title], ...o }); };
// The card of it, once its agent said who it is (and so who drives it, under its new id).
const ready = (title) => async (s) => { await until(`${s.name} ${title} linked`, async () => { const all = JSON.parse((await ask(s, '/api/sessions')).text); return Object.values(all.sessions ?? all).some((c) => c.terminalId === s.t[title] && /^[0-9a-f-]{36}$/.test(c.sessionId)); }); await tick(600); };
for (const s of sides) { await start('mac', 'one')(s); await ready('one')(s); }
await tick(1500); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
await step('who drives it', get('/api/presence'));
await step('subscribe', T({ type: 'terminal_subscribe' }, 'one'));
await step('subscribe, another', T({ type: 'terminal_subscribe' }, 'one', 'phone'));
const screen = (c, title) => (s) => { const t = s.c[c].out[s.t[title]] ?? ''; return `${(t.match(/PARITY-STUB-CLAUDE/g) ?? []).length} ${(t.match(/MARK-\w+/g) ?? []).join(',')}`; };
await both('its screen', async (s) => screen('mac', 'one')(s)); await both('its screen, another', async (s) => screen('phone', 'one')(s)); await both('its screen, not asked', async (s) => Object.keys(s.c.none.out).length);
await step('resize', T({ type: 'terminal_resize', cols: 101, rows: 33 }, 'one'));
for (const [cols, rows] of [[0, 5], [501, 5], [5, 201], [500, 200], [80.5, 24], ['80', 24], [80, 24]]) await step(`resize ${cols}x${rows}`, T({ type: 'terminal_resize', cols, rows }, 'one', 'phone'), 200);
await step('who drives it after a resize', get('/api/presence'));
await step('type', T({ type: 'terminal_input', data: 'say MARK-A\r' }, 'one', 'phone'), 1200);
await step('who drives it after typing', get('/api/presence'));
await step('only a reply of the terminal', T({ type: 'terminal_input', data: '\x1b[?1;2c' }, 'one'));
await step('who drives it after a reply', get('/api/presence'));
for (const probe of [7, 0, -1, 1.5, '7']) await step(`probe ${probe}`, T({ type: 'terminal_input', data: 'x', probe }, 'one'), 200);
await step('not subscribed types', T({ type: 'terminal_input', data: 'MARK-NO\r' }, 'one', 'cli'), 600);
await step('clear', T({ type: 'terminal_clear' }, 'one'));
for (const s of sides) s.c.mac.out = {};
await step('subscribe after a clear', T({ type: 'terminal_subscribe' }, 'one'));
await both('screen after a clear', async (s) => screen('mac', 'one')(s));
await step('let go', T({ type: 'terminal_disconnect' }, 'one', 'phone'));
for (const s of sides) s.c.phone.out = {};
await step('type after another let go', T({ type: 'terminal_input', data: 'say MARK-B\r' }, 'one'), 1200);
await both('screen after it let go', async (s) => [screen('mac', 'one')(s), screen('phone', 'one')(s)]);
await step('resize after it let go', T({ type: 'terminal_resize', cols: 90, rows: 30 }, 'one', 'phone'));
for (const s of sides) { await start('phone', 'two')(s); await ready('two')(s); }
await tick(1500); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
await step('who drives both', get('/api/presence'));
await step('subscribe to it', T({ type: 'terminal_subscribe' }, 'two'));
await step('close it', async (s) => { const all = JSON.parse((await ask(s, '/api/sessions')).text); const c = Object.values(all.sessions ?? all).find((x) => x.terminalId === s.t.two); s.gone = c.sessionId; return reply(await ask(s, `/api/sessions/${c.sessionId}`, { method: 'DELETE', headers: as('mac') })); }, 900);
await step('who drives what is left', get('/api/presence'));
for (const o of [{ type: 'terminal_resize', cols: 80, rows: 24 }, { type: 'terminal_input', data: 'x' }, { type: 'terminal_clear' }, { type: 'terminal_subscribe' }, { type: 'terminal_disconnect' }]) await step(`gone ${o.type}`, T(o, 'two'), 250);
// ---- who hangs up
const hangUp = (s, path, o, c) => new Promise((done) => { const body = JSON.stringify(o), req = request(`${s.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...as(c), 'content-length': Buffer.byteLength(body) } }); req.on('error', () => {}); req.on('close', done); req.end(body, () => setTimeout(() => req.destroy(), 10)); });
for (const s of sides) { await start('mac', 'left')(s); await ready('left')(s); frame(s, 'mac', { type: 'terminal_subscribe', terminalId: s.t.left }); }
await tick(1500); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
// What is written in order is typed in order.
await both('written in order', async (s) => { s.c.mac.out[s.t.left] = ''; for (let i = 0; i < 40; i++) await send(s, `/api/terminals/${s.t.left}/write`, { data: `MARK-${i},` }, 'mac'); await tick(800); return [...new Set(screen('mac', 'left')(s).match(/MARK-\d+/g) ?? [])].join(' '); });
await step('a kill whose caller hangs up', async (s) => { const c = Object.values(await ask(s, '/api/sessions').then((r) => JSON.parse(r.text)).then((o) => o.sessions ?? o)).find((x) => x.terminalId === s.t.left); await hangUp(s, `/api/sessions/${c.sessionId}/kill`, { confirm: true }, 'mac'); await tick(6000); const all = JSON.parse((await ask(s, '/api/sessions')).text); return [(all.sessions ?? all)[c.sessionId]?.status, (await ask(s, '/api/terminals')).text.includes(s.t.left)]; }, 900);
// ---- restore
for (const c of ['phone', undefined, 'cli']) await step(`restore claim ${c}, sessions open`, post('/api/workspace/restore-claim', {}, c, 'POST', c === 'cli' ? { 'x-aasc-role': 'cli' } : {}));
await step('clear without it', post('/api/sessions/clear-all', { suppressBroadcast: true }, 'phone'));
await step('release what it has not', post('/api/workspace/restore-claim/release', {}, 'phone'));
await step('claim for the restore', post('/api/workspace/restore-claim', {}, 'mac'));
await step('claim for the restore, another', post('/api/workspace/restore-claim', {}, 'phone'));
// The last of the cards is closed, as by its own window; then nothing is in use.
const all = async (s) => Object.values(await ask(s, '/api/sessions').then((r) => JSON.parse(r.text)).then((o) => o.sessions ?? o));
await step('the cards', async (s) => (await all(s)).map((c) => [c.title, c.status]).sort());
await step('clear while in use', post('/api/sessions/clear-all', {}, 'phone'));
const outputs = (r) => { const o = JSON.parse(r.text); return [r.status, o.ok, o.error, o.by, o.liveSessions, o.removed, o.savedOutputs?.map((x) => [Object.keys(x), x.key, x.sessionId, (Buffer.from(x.data, 'base64').toString('latin1').match(/MARK-\w+|PARITY-STUB-CLAUDE/g) ?? []).join(',')]).sort()]; };
for (const s of sides) for (const c of await all(s)) if (c.source !== 'ssh') await ask(s, `/api/sessions/${c.sessionId}`, { method: 'DELETE' });
await tick(800); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
await step('release the restore', post('/api/workspace/restore-claim/release', {}, 'mac'));
// A restore claimed on an empty workspace keeps it while sessions come back; then a clear is its own to do.
for (const s of sides) { for (const c of await all(s)) await ask(s, `/api/sessions/${c.sessionId}`, { method: 'DELETE' }); }
await tick(800); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
await step('claim an empty one', post('/api/workspace/restore-claim', {}, 'mac'));
await step('claimed already', post('/api/workspace/restore-claim', {}, 'phone'));
for (const s of sides) { await start('mac', 'three')(s); await ready('three')(s); frame(s, 'mac', { type: 'terminal_subscribe', terminalId: s.t.three }); await tick(300); frame(s, 'mac', { type: 'terminal_input', terminalId: s.t.three, data: 'MARK-C\r' }); await tick(1200); await hook(s, { session_id: U(2), hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys92', claude_pid: 999902, cli_source: 'claude', transcript_path: '' }); }
await tick(1500); for (const s of sides) for (const c of Object.values(s.c)) c.frames.splice(0);
await step('clear, another device', post('/api/sessions/clear-all', {}, 'phone'));
await step('clear', async (s) => outputs(await send(s, '/api/sessions/clear-all', { suppressBroadcast: false }, 'mac')), 900);
await step('nothing left', async (s) => [(await all(s)).length, (await ask(s, '/api/terminals')).text]);
await step('who drives what', get('/api/presence'));
await step('clear, nothing open', async (s) => outputs(await send(s, '/api/sessions/clear-all', {}, 'phone')));
await step('clear, quietly', async (s) => outputs(await send(s, '/api/sessions/clear-all', { suppressBroadcast: true }, 'phone')));
await step('clear, no body', async (s) => outputs(await ask(s, '/api/sessions/clear-all', { method: 'POST', headers: as('phone') })));
// ---- the writer goes: who writes next
await step('the writer leaves', (s) => { s.c.mac.ws.close(); });
await step('its window leaves', (s) => { s.c.mac2.ws.close(); });
await step('rooms by the next', post('/api/rooms', { rooms: [room('z')] }, 'phone', 'PUT'));
await step('rooms by the one that left', post('/api/rooms', { rooms: [] }, 'mac', 'PUT'));
await step('op to the next', post('/api/rooms/ops', { type: 'rename', roomId: 'z', name: 'q' }, 'mac'));
await step('it goes too', (s) => { s.c.phone.ws.close(); });
await step('op to nobody', post('/api/rooms/ops', { type: 'rename', roomId: 'z', name: 'q' }, 'mac'));
// ---- a client that stops reading: the two that are told a lot, one of which reads
for (const s of sides) { await connect(s, 'stuck', '?clientId=stuck&label=stuck'); s.c.stuck.ws.pause(); await connect(s, 'reads', '?clientId=reads&label=reads'); }
for (let i = 0; i < 6; i++) for (const s of sides) await send(s, `/api/sessions/${U(30)}/queue`, { items: [{ id: 1, text: 'x'.repeat(6 << 20), position: 1, createdAt: i }] }, 'reads', 'PUT');
// Node keeps the stalled one (seen for 100 s); Rust lets go of it, and only of it.
await both('who is left', async (s) => { const here = async () => (await ask(s, '/api/presence')).text.match(/"clientId":"\w+"/g) ?? []; if (s.name === 'rust') await until('rust let go of it', async () => !(await here()).some((c) => c.includes('stuck')), 100_000); return (await here()).filter((c) => /reads/.test(c)); });
await both('the one that reads', async (s) => s.c.reads.frames.filter((f) => f.type === 'queue_update').length);
for (const s of sides) { s.c.stuck.ws.terminate(); s.c.reads.ws.close(); }
// ---- too many
for (const s of sides) { s.more = []; for (let i = 0; i < 52; i++) { const c = await connect(s, `n${i}`, `?clientId=n${i}`); s.more.push(c); } }
await tick(500);
await both('too many', async (s) => [s.more.filter((c) => c.closed).length, [...new Set(s.more.map((c) => c.closed))], s.more.filter((c) => c.snapshot).length]);
must('they were told', [...seen].length > 20);
for (const s of sides) for (const c of Object.values(s.c)) c.ws.terminate();
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} hub checks match Node`); console.log([...seen].sort().join(' '));
agent.kill();
process.exit(bad ? 1 : 0);
