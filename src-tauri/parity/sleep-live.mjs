// Idle sleep, sessions to close, memory, disk and history resume, live on plain Node ($NODE) and on the front door
// ($RUST, switched): the same scenario on both, the answers, cards and typed lines compared. Run through sleep-live.sh.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, NODE_DATA, RUST_DATA, NODE_DB, RUST_DB, WS, PARITY_SKEW, PARITY_PS_FAIL } = process.env;
const { default: WebSocket } = await import(WS);
const sides = [{ name: 'node', base: NODE, home: NODE_HOME, data: NODE_DATA, db: NODE_DB }, { name: 'rust', base: RUST, home: RUST_HOME, data: RUST_DATA, db: RUST_DB }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms)), MIN = 60_000;
const U = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
let skew = 0;
const later = async (ms) => { skew += ms; writeFileSync(PARITY_SKEW, String(skew)); await tick(120); };
await later(0);
const ask = (s, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${s.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], text: Buffer.concat(parts).toString() })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const send = (s, path, o, method = 'POST') => ask(s, path, { method, headers: { 'content-type': 'application/json' }, body: typeof o === 'string' ? o : JSON.stringify(o) });
const cards = async (s) => { const all = JSON.parse((await ask(s, '/api/sessions')).text); return Object.values(all.sessions ?? all); };
const card = async (s, test) => (await cards(s)).find(test);
const until = async (what, test, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(100); } };
let bad = 0, checks = 0;
// Ids and times by first appearance, folders by name.
const label = (s, text) => { const m = new Map(); return text.replaceAll(s.home, '<home>').replaceAll(`/private${s.home}`, '<home>').replace(/\bterm-\d+-[a-z0-9]+\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b1[0-9]{12}\b|\/dev\/ttys\d+/g, (t) => { if (t.startsWith('0a1b2c3d')) return t; if (/^1\d{12}$/.test(t)) return '<time>'; if (!m.has(t)) m.set(t, `#${m.size}`); return m.get(t); }); };
const same = (what, values) => { checks++; const [a, b] = values.map((v, k) => label(sides[k], typeof v === 'string' ? v : JSON.stringify(v) ?? '')); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 600)}`); if (a !== b && bad++ < 14) { let i = 0; while (i < a.length && a[i] === b[i]) i++; console.log(`DIFFER ${what}\n  node …${a.slice(Math.max(0, i - 160), i + 240)}\n  rust …${b.slice(Math.max(0, i - 160), i + 240)}`); } return values; };
const both = (what, f) => Promise.all(sides.map(f)).then((v) => same(what, v));
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
const reply = (s, path, o) => ask(s, path, o).then((r) => `${r.status} ${r.type} ${r.text}`);
const put = (s, o) => send(s, '/api/session-sleep-setting', o, 'PUT').then((r) => `${r.status} ${r.text}`);
// ---- sockets: what each terminal printed, and what the dashboard was told.
for (const s of sides) {
  s.out = new Map(); s.told = [];
  s.ws = new WebSocket(`${s.base.replace('http', 'ws')}/?clientId=sleep-live&label=live`);
  s.ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'session_update' && m.session) s.told.push(m.session); if (m.type === 'session_removed') s.told.push({ removed: m.sessionId }); if (m.type === 'terminal_output') s.out.set(m.terminalId, (s.out.get(m.terminalId) ?? '') + Buffer.from(m.data ?? '', 'base64').toString('utf8')); });
  await new Promise((ok, no) => { s.ws.once('open', ok); s.ws.once('error', no); });
  mkdirSync(join(s.home, 'proj'), { recursive: true });
}
const type = (s, t, text) => s.ws.send(JSON.stringify({ type: 'terminal_input', terminalId: t, data: `${text}\r` }));
const join_ = (s, t) => s.ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t }));
const start = async (s, body) => {
  const r = await send(s, '/api/terminals', { host: 'localhost', workingDir: join(s.home, 'proj'), command: 'claude', forceNew: true, ...body });
  const t = JSON.parse(r.text).terminalId; if (!t) throw new Error(`terminal ${r.status} ${r.text}`);
  join_(s, t);
  await until(`${s.name}: fake claude in ${t}`, () => (s.out.get(t) ?? '').includes('PARITY-STUB-CLAUDE'));
  return t;
};
const hook = async (s, o) => { const r = await send(s, '/api/hooks', { cwd: '/p/one', claude_pid: 999999, hook_sent_at: Date.now(), ...o }); if (r.status !== 200) throw new Error(`hook ${r.status} ${r.text}`); };
// ---- the setting
const saved = (s) => { const f = join(s.data, 'session-sleep.json'); return existsSync(f) ? `${(statSync(f).mode & 0o777).toString(8)} ${readFileSync(f, 'utf8')}` : 'none'; };
await both('setting', (s) => reply(s, '/api/session-sleep-setting'));
for (const o of [{ idleMinutes: 15 }, { idleMinutes: 10080 }, { idleMinutes: 1 }, { idleMinutes: '15' }, { idleMinutes: 15.5 }, { idleMinutes: null }, {}, [], '', '{', 'null', '"x"', '[{"idleMinutes":15}]', { idleMinutes: 30, more: 1 }, '{"idleMinutes":30,"idleMinutes":60}', '{"idleMinutes":6e1}', '{"idleMinutes":-0}', { idleMinutes: 240 }]) {
  await both(`put ${JSON.stringify(o)}`, (s) => put(s, o)); await both(`saved ${JSON.stringify(o)}`, async (s) => saved(s));
}
for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) await both(`put as ${type}`, (s) => ask(s, '/api/session-sleep-setting', { method: 'PUT', headers: type ? { 'content-type': type } : {}, body: '{"idleMinutes":15}' }).then((r) => `${r.status} ${r.text}`));
await both('setting kept', (s) => reply(s, '/api/session-sleep-setting'));
for (const path of ['/api/session-sleep-setting', '/api/session-memory', '/api/session-close-suggestions', `/api/sessions/${U(1)}/disk`]) for (const headers of [{ 'x-forwarded-for': '203.0.113.9' }, { forwarded: 'for=203.0.113.9' }]) await both(`remote ${path}`, (s) => reply(s, path, { headers }));
await both('remote put', (s) => ask(s, '/api/session-sleep-setting', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: '{"idleMinutes":15}' }).then((r) => `${r.status} ${r.text}`));
// ---- cards: A may sleep, B has a switched-on queue item, C one switched off, D is pinned, and three cards only have hooks.
const NAMES = ['A', 'B', 'C', 'D'];
for (const s of sides) {
  s.term = {}; s.id = {};
  for (const n of NAMES) s.term[n] = await start(s, { sessionTitle: n });
  for (const n of NAMES) s.id[n] = (await until(`${s.name} ${n}`, () => card(s, (c) => c.terminalId === s.term[n] && /^[0-9a-f-]{36}$/.test(c.sessionId)))).sessionId;
  for (const [n, disabled] of [['B', false], ['C', true]]) { const r = await send(s, `/api/sessions/${s.id[n]}/queue`, { baseRev: 0, items: [{ id: 1, text: 'next', createdAt: 1, position: 0, ...(disabled ? { disabled } : {}) }], config: {} }, 'PUT'); if (r.status !== 200) throw new Error(`${s.name} queue ${r.status} ${r.text}`); }
  const pin = await send(s, `/api/sessions/${s.id.D}/pinned`, { pinned: true }, 'PUT'); if (pin.status !== 200) throw new Error(`pin ${pin.status} ${pin.text}`);
  await hook(s, { session_id: U(1), hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys91', claude_pid: 999901, cli_source: 'claude', transcript_path: '' });
  await hook(s, { session_id: U(2), cwd: '/no/such/folder', hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys92', claude_pid: 999902, cli_source: 'claude', transcript_path: '' });
  await hook(s, { session_id: U(3), cwd: '', hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys93', claude_pid: 999903, cli_source: 'claude', transcript_path: '' });
}
// ---- disk
for (const [what, path] of [['own', (s) => s.id.A], ['by terminal', (s) => s.term.A], ['no folder', () => U(2)], ['no path', () => U(3)], ['none', () => 'nobody'], ['odd', () => '%zz'], ['external', () => U(1)]]) {
  const read = async (s) => { const r = await ask(s, `/api/sessions/${path(s)}/disk`); return [r, r.text.replace(/"(free)Bytes":(\d+)/, (_, k, n) => { s.free = Number(n); return `"${k}Bytes":<n>`; })]; };
  const seen = await Promise.all(sides.map(read)); same(`disk ${what}`, seen.map(([r, t]) => `${r.status} ${r.type} ${t}`));
  if (seen[0][0].status === 200) must(`disk ${what}: free space ${sides.map((s) => s.free)}`, Math.abs(sides[0].free - sides[1].free) < 2e9 && sides[0].free > 0);
}
// ---- memory
const named = (s, text) => { const o = JSON.parse(text); for (const [k, v] of Object.entries(o.bySession ?? {})) o.bySession[k] = v > 0 && v < o.totalBytes ? 'some' : v; o.sums = o.ok ? Object.keys(o.bySession).length : 0; for (const k of ['totalBytes', 'appBytes']) if (o[k] > 4e6) o[k] = 'some'; return o; };
const memory = async (s) => { const r = await ask(s, '/api/session-memory'); s.memory = r.text; return [r.status, r.type, named(s, r.text)]; };
const before = await both('memory', memory);
must('memory by session', before[0][2].sums >= 4);
await both('memory adds up', async (s) => { const o = JSON.parse(s.memory); return o.totalBytes >= o.appBytes + Object.values(o.bySession).reduce((x, y) => x + y, 0); });
await both('memory kept', async (s) => { const old = s.memory; await memory(s); return old === s.memory; });
writeFileSync(PARITY_PS_FAIL, '');
await both('memory kept through a failure', async (s) => { const old = s.memory; await memory(s); return old === s.memory; });
await later(10 * MIN);
await both('memory unreadable', (s) => reply(s, '/api/session-memory'));
rmSync(PARITY_PS_FAIL);
await both('memory again', async (s) => { const old = s.memory; return [await memory(s), old === s.memory]; });
// ---- sessions to close
const close = (q = '') => both(`close ${q}`, (s) => reply(s, `/api/session-close-suggestions${q}`).then((r) => r.replace(/"quietMs":(\d+)/g, (_, n) => `"quietMs":"${Math.round(n / MIN / 10)}0 min"`)));
for (const q of ['', '?quietMinutes=30', '?quietMinutes=240', '?quietMinutes=31', '?quietMinutes=', '?quietMinutes=030', '?quietMinutes=3e1', '?quietMinutes=30&quietMinutes=30', '?quietMinutes[]=30', '?quietMinutes%5B%5D=30', '?quietMinutes[a]=30', '?other=1', '?quietMinutes=%330', '?QuietMinutes=31', '?quietMinutes=٣٠', '?quietMinutes=+30', '?quietMinutes=30%0A', '?quietminutes=30', '?quietMinutes=30.0', '?a=1&quietMinutes=60', '?quietMinutes', '?quietMinutes=%zz']) await close(q);
await later(60 * MIN); await close('?quietMinutes=30');
await later(24 * 60 * MIN); const sug = await close('?quietMinutes=1440'); await close('?quietMinutes=240');
must('sessions to close', JSON.parse(sug[0].slice(sug[0].indexOf('{'))).suggestions.length >= 2);
// ---- sleep: one pass after the setting is on
const view = async (s, id) => { const c = await card(s, (x) => x.sessionId === id); if (!c) return null; const { sessionId, status, asleepAt, terminalId, lastTerminalId, title, pinned, queueCount, animationState, emote, replacesId } = c; return { sessionId, status, asleep: !!asleepAt, terminalId, lastTerminalId, title, pinned, queueCount, animationState, emote, replacesId }; };
for (const s of sides) s.told.length = 0;
await both('sleep on', (s) => put(s, { idleMinutes: 15 }));
await Promise.all(sides.map((s) => until(`${s.name}: A asleep`, async () => (await view(s, s.id.A))?.asleep, 90000).catch((x) => console.log(String(x)))));
await Promise.all(sides.map((s) => until(`${s.name}: C asleep`, async () => (await view(s, s.id.C))?.asleep, 30000).catch((x) => console.log(String(x)))));
await tick(3000);
for (const n of NAMES) await both(`after the pass ${n}`, (s) => view(s, s.id[n]));
await both('told of the pass', async (s) => Object.entries(s.told.filter((c) => NAMES.includes(c.title)).reduce((o, c) => ({ ...o, [c.title || c.sessionId]: { status: c.status, asleep: !!c.asleepAt, replaced: c.replacesId ?? o[c.title || c.sessionId]?.replaced ?? null } }), {})).sort(([a], [b]) => (a < b ? -1 : 1)));
const slept = await both('who sleeps', async (s) => (await cards(s)).filter((c) => c.asleepAt).map((c) => c.title || c.sessionId).sort());
must(`A and C sleep, B and D do not: ${slept[0]}`, slept[0].join() === 'A,C');
await both('memory asleep', async (s) => { await later(0); return named(s, (await ask(s, '/api/session-memory')).text).asleep; });
await close('?quietMinutes=30');
const wake = async (s, n, path, body) => { const r = await send(s, path, body ?? {}); let o = {}; try { o = JSON.parse(r.text); } catch { /* text */ } s.woke = o.terminalId; let args = null; if (o.terminalId) { join_(s, o.terminalId); args = await until(`${s.name} ${n} woke`, () => /PARITY-STUB-ARGS ([^\r\n]*)/.exec(s.out.get(o.terminalId) ?? '')?.[1], 15000).catch(String); await tick(600); } return [r.status, r.text, args]; };
for (const n of ['A', 'C']) { await both(`wake ${n}`, (s) => wake(s, n, `/api/sessions/${s.id[n]}/resume`)); await both(`awake ${n}`, (s) => view(s, s.id[n])); }
await both('resume again', (s) => send(s, `/api/sessions/${s.id.A}/resume`, {}).then((r) => `${r.status} ${r.text}`));
await both('sleep off', (s) => put(s, { idleMinutes: 0 }));
// ---- history
const row = (s, id, project, title) => execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', s.db, `INSERT INTO sessions (id, project_path, project_name, title, status, started_at, last_activity_at) VALUES ('${id}', '${project}', 'p', ${title === null ? 'NULL' : `'${title}'`}, 'ended', 1, 1)`]);
const conversation = (s, id, dir, lines) => { const f = join(s.home, `.claude/projects/${dir.replace(/[/.]/g, '-')}/${id}.jsonl`); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); };
const CASES = [
  [40, (s) => join(s.home, 'proj'), 'Old one', (d) => [{ type: 'user', cwd: d, permissionMode: 'bypassPermissions', message: { role: 'user', content: 'hi' } }, { type: 'assistant', timestamp: '2026-10-20T01:02:03.000Z', message: { model: 'claude-opus-5-5', content: [] } }]],
  [41, (s) => join(s.home, 'proj'), null, (d) => [{ type: 'user', cwd: d, message: { role: 'user', content: 'hi' } }]],
  [42, (s) => join(s.home, 'gone'), 'Gone', (d) => [{ type: 'user', cwd: d, message: { role: 'user', content: 'hi' } }]],
  [43, (s) => join(s.home, 'proj'), 'No conversation', null],
  [44, (s) => join(s.home, "it's"), "Quote ''d", (d) => [{ type: 'user', cwd: d, permissionMode: 'plan', message: { role: 'user', content: 'hi' } }]],
  [45, () => '', '', () => [{ type: 'summary' }]],
];
for (const [n, dir, title, lines] of CASES) for (const s of sides) {
  const d = dir(s); if (n !== 42 && d) mkdirSync(d, { recursive: true });
  row(s, U(n), d.replaceAll("'", "''"), title); if (lines) conversation(s, U(n), d || '/x', lines(d));
}
for (const [n] of CASES) {
  for (const s of sides) s.told.length = 0;
  const r = await both(`history ${n}`, (s) => wake(s, n, `/api/sessions/${U(n)}/resume`));
  must(`history ${n} answers as meant: ${JSON.stringify(r[0]).slice(0, 200)}`, r[0][0] === ([42, 43].includes(n) ? 409 : 200));
  if (r[0][0] !== 200) continue;
  await both(`history ${n} card`, async (s) => { await tick(800); const c = (await cards(s)).filter((x) => [U(n), s.woke].includes(x.sessionId)); return c.map(({ sessionId, title, model, effortLevel, permissionMode, startupCommand, sshCommand, sshConfig, projectPath, projectName, status, source, terminalId, lastTerminalId, isExternal, resumeSessionId }) => ({ sessionId, title, model, effortLevel, permissionMode, startupCommand, sshCommand, sshConfig, projectPath, projectName, status, source, terminalId, lastTerminalId, isExternal, resumeSessionId })); });
  await both(`history ${n} told`, async (s) => [...new Set(s.told.map((c) => `${c.sessionId} ${c.title} ${c.replacesId ?? ''}`))].slice(0, 4));
  await both(`history ${n} again`, (s) => send(s, `/api/sessions/${U(n)}/resume`, {}).then((r) => `${r.status} ${r.text}`));
}
for (const id of [U(99), 'nobody', 'a.b', 'a b', '%27']) await both(`history ${id}`, (s) => send(s, `/api/sessions/${encodeURIComponent(id)}/resume`, {}).then((r) => `${r.status} ${r.text}`));
// ---- the replay buffer
for (const o of [{ bytes: 1 }, { bytes: 262144 }, { bytes: 1e12 }, { bytes: 'x' }, {}, '{', { bytes: 300000.7 }]) await both(`buffer ${JSON.stringify(o)}`, (s) => send(s, '/api/config/terminal-buffer', o).then((r) => `${r.status} ${r.text}`));
const replay = async (s, bytes) => {
  if (bytes) await send(s, '/api/config/terminal-buffer', { bytes });
  const t = await start(s, { sessionTitle: `ring ${bytes}` });
  type(s, t, '/exit'); await tick(800); type(s, t, "head -c 1500000 /dev/zero | tr '\\\\0' x; echo; echo RING''END");
  await until(`${s.name}: filled`, () => (s.out.get(t) ?? '').includes('RINGEND'), 30000); await tick(500);
  const ws = new WebSocket(`${s.base.replace('http', 'ws')}/?clientId=late-${bytes}&label=late`); let got = 0;
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'terminal_output' && m.terminalId === t) got += Buffer.from(m.data ?? '', 'base64').length; });
  await new Promise((ok) => ws.once('open', ok)); ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t })); await tick(2500); ws.close();
  return got;
};
for (const bytes of [262144, 1048576]) { const got = await Promise.all(sides.map((s) => replay(s, bytes))); checks++; console.log(`replayed of ${bytes}: ${got}`); if (Math.abs(got[0] - got[1]) > 8192 || Math.abs(got[0] - bytes) > 70000) { bad++; console.log(`DIFFER replay ${bytes}: node ${got[0]} rust ${got[1]}`); } }
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: idle sleep, closing, memory, disk and history resume match Node`);
for (const s of sides) { for (const c of await cards(s).catch(() => [])) if (c.terminalId) await ask(s, `/api/terminals/${c.terminalId}`, { method: 'DELETE' }).catch(() => null); s.ws.close(); }
process.exit(bad ? 1 : 0);
