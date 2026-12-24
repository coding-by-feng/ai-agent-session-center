// A session's conversation reads, live: both servers get the same transcripts and cards, then each request goes
// to Node ($NODE) and to the front door ($RUST, switched); status, headers and body must be the same, and the
// dashboard told of the same growth. Run through conversation-live.sh.
import { appendFileSync, chmodSync, mkdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, NODE_RUNTIME, RUST_RUNTIME, WS } = process.env;
const { default: WebSocket } = await import(WS);
const N = Number(process.argv[2] ?? 600);
let seed = Number(process.argv[3] ?? 7);
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const int = (n) => Math.floor(rnd() * n), pick = (a) => a[int(a.length)], chance = (p) => rnd() < p;
const sides = [{ name: 'node', base: NODE, home: NODE_HOME, runtime: NODE_RUNTIME, tags: [] }, { name: 'rust', base: RUST, home: RUST_HOME, runtime: RUST_RUNTIME, tags: [] }];
const e = encodeURIComponent, tick = (ms) => new Promise((r) => setTimeout(r, ms));
const U = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, PROJECT = '/p/one';
// The same on both sides.
const made = new Map(), once = (key, f) => { if (!made.has(key)) made.set(key, f()); return made.get(key); };
const say = (o) => JSON.stringify(o) + '\n';
const ask = (side, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${side.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() })); res.on('error', fail); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const post = (s, path, o) => ask(s, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
const hook = async (s, o) => { const r = await post(s, '/api/hooks', { cwd: PROJECT, claude_pid: 999999, hook_sent_at: Date.now(), ...o }); if (r.status !== 200) throw new Error(`hook ${r.status} ${r.text}`); };
// Cards: 1 Claude, 2 Codex, 3 Claude with no transcript, 4 Claude reported elsewhere, 5 one for growth, 6.. many more.
const claude = (s, n) => join(s.home, `.claude/projects/-p-one/${U(n)}.jsonl`), codex = (s, n) => join(s.home, `.codex/sessions/2026/11/02/rollout-2026-11-02T00-00-00-${U(n)}.jsonl`);
const put = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const WORDS = ['hello', 'a', 'b\nc', 'é中😀', '<command-name>/x</command-name>', 'x'.repeat(3000), '', ' ', '.env'];
const fresh = (i) => [
  { type: 'user', timestamp: `2026-11-02T00:00:${String(i % 60).padStart(2, '0')}.000Z`, message: { role: 'user', content: `${pick(WORDS)} ${i}` } },
  { type: 'assistant', timestamp: '2026-11-02T00:00:00.000Z', message: { role: 'assistant', id: `m${i}`, model: 'claude-x', usage: { input_tokens: int(99), output_tokens: int(99), cache_read_input_tokens: int(9999), cache_creation_input_tokens: int(999) }, content: [{ type: 'text', text: pick(WORDS) + i }, pick([{ type: 'tool_use', id: `t${i}`, name: 'Edit', input: { file_path: pick([`${PROJECT}/src/a.ts`, `${PROJECT}/.env`, '/etc/x']), old_string: 'a\nb', new_string: `a\n${i}` } }, { type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: pick(['ls', 'cat .env']) } }, { type: 'tool_use', id: `t${i}`, name: 'Write', input: { file_path: `${PROJECT}/n${int(4)}.ts`, content: `l1\nl${i}\n` } }])] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: pick(WORDS), is_error: chance(0.1) }] }, toolUseResult: { structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', `+${i}`] }], originalFile: 'a\nb\n' } },
].map(say).join('');
const turn = (i) => once(`c${i}`, () => fresh(i));
const codexTurn = (i) => [{ type: 'event_msg', payload: { type: 'x' } }, { type: 'response_item', timestamp: '2026-11-02T00:00:00.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${pick(WORDS)} ${i}` }] } }, { type: 'response_item', payload: { type: 'custom_tool_call', call_id: `c${i}`, name: 'apply_patch', input: `*** Begin Patch\n*** Update File: src/c${int(3)}.ts\n@@\n a\n-b\n+${i}\n*** End Patch` } }, { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: `c${i}`, output: 'ok' } }, { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${pick(WORDS)} ${i}` }] } }].map(say).join('');
const texts = { 1: Array.from({ length: 160 }, (_, i) => turn(i)).join(''), 2: Array.from({ length: 120 }, (_, i) => codexTurn(i)).join(''), 4: turn(1) + turn(2), 5: turn(1), 6: turn(3) + turn(4) };
const sub = (n, agent) => (s) => join(s.home, `.claude/projects/-p-one/${U(n)}/subagents/agent-${agent}.jsonl`);
const agentText = say({ type: 'user', message: { role: 'user', content: 'the task' } }) + Array.from({ length: 60 }, (_, i) => turn(i)).join('');
const reported = (s) => join(s.home, '.claude/projects/-other/reported.jsonl');
for (const s of sides) {
  for (const n of [1, 5, 6]) put(claude(s, n), texts[n]);
  put(codex(s, 2), texts[2]); put(reported(s), texts[4]); put(sub(1, 'a1')(s), agentText); put(sub(1, 'empty')(s), '');
  mkdirSync(s.runtime, { recursive: true, mode: 0o700 });
  for (const [n, snap] of [[1, { cost: { usd: 1.25 } }], [5, { cost: { usd: -1 } }], [6, 'junk']]) writeFileSync(join(s.runtime, `${U(n)}.json`), JSON.stringify(snap));
  for (const n of [1, 3, 5, 6]) await hook(s, { session_id: U(n), hook_event_name: 'SessionStart', source: 'startup', tty_path: `/dev/ttys9${n}`, claude_pid: 999900 + n, transcript_path: n === 3 ? '' : claude(s, n), cli_source: 'claude' });
  await hook(s, { session_id: U(2), hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys92', claude_pid: 999902, transcript_path: codex(s, 2), cli_source: 'codex' });
  await hook(s, { session_id: U(4), hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys94', claude_pid: 999904, transcript_path: reported(s), cli_source: 'claude' });
  await hook(s, { session_id: U(7), cwd: '', hook_event_name: 'SessionStart', source: 'startup', tty_path: '/dev/ttys97', claude_pid: 999907, cli_source: 'gemini' });
  for (let n = 10; n < 20; n++) { put(claude(s, n), turn(n)); await hook(s, { session_id: U(n), hook_event_name: 'SessionStart', source: 'startup', tty_path: `/dev/ttys9${n}`, claude_pid: 999900 + n, transcript_path: claude(s, n), cli_source: 'claude' }); }
  for (const a of ['a1', 'empty', 'gone']) await hook(s, { session_id: U(1), hook_event_name: 'SubagentStart', claude_agent_id: a, claude_agent_type: 'Explore', cli_source: 'claude' });
}
// A terminal of this server's own: the context usage tells its size.
for (const s of sides) {
  mkdirSync(join(s.home, 'proj'), { recursive: true });
  const r = await post(s, '/api/terminals', { host: 'localhost', workingDir: join(s.home, 'proj'), command: 'claude', sessionTitle: 'T' });
  s.terminal = JSON.parse(r.text).terminalId; if (!s.terminal) throw new Error(`terminal ${r.status} ${r.text}`);
  for (let i = 0; i < 60 && !s.session; i++) { await tick(250); const all = Object.values(JSON.parse((await ask(s, '/api/sessions')).text).sessions ?? JSON.parse((await ask(s, '/api/sessions')).text)); s.session = all.find((c) => c.terminalId === s.terminal && /^[0-9a-f-]{36}$/.test(c.sessionId))?.sessionId; }
  if (!s.session) throw new Error('no card for the terminal');
  put(join(s.home, `.claude/projects/${join(s.home, 'proj').replace(/[/.]/g, '-')}/${s.session}.jsonl`), turn(1));
}
const DROP = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'etag', 'content-length', 'x-powered-by', 'vary']);
const norm = (s, t) => t.replaceAll(s.home, '<home>').replaceAll(s.session ?? '\0', '<session>').replaceAll(s.terminal ?? '\0', '<terminal>').replace(/"(before|after)":"([^":]*):(\d+)"/g, (_, k, tag, at) => { if (!s.tags.includes(tag)) s.tags.push(tag); return `"${k}":"#${s.tags.indexOf(tag)}:${at}"`; });
const view = (s, r) => ({ status: r.status, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !DROP.has(k)).sort()), text: norm(s, r.text) });
let bad = 0, checks = 0; const reached = new Map(), kinds = new Set();
const differ = (label, x, y) => { if (bad++ < 12) { let i = 0; while (i < x.length && x[i] === y[i]) i++; console.log(`DIFFER ${label}\n  node …${x.slice(Math.max(0, i - 150), i + 150)}\n  rust …${y.slice(Math.max(0, i - 150), i + 150)}`); } };
const both = async (label, path, opts) => {
  const raw = [];
  const [a, b] = await Promise.all(sides.map(async (s, k) => { try { const r = await ask(s, typeof path === 'function' ? path(s) : path, opts); raw[k] = r; return view(s, r); } catch (x) { return { error: String(x) }; } }));
  checks++; const k = `${label} ${a.status}`; reached.set(k, (reached.get(k) ?? 0) + 1); kinds.add(a.text);
  if (JSON.stringify(a) !== JSON.stringify(b)) differ(`${label} ${String(typeof path === 'function' ? path(sides[0]) : path).slice(0, 200)}`, JSON.stringify(a), JSON.stringify(b));
  return raw.map((r) => { try { return JSON.parse(r.text).data; } catch { return null; } });
};
const ids = [1, 1, 1, 2, 2, 4, 6, 3, 7].map(U), READS = ['chat', 'changes', 'context-breakdown', 'context-usage', 'transcript', 'source'];
for (const id of [...new Set(ids)]) for (const r of READS) await both(r, `/api/sessions/${id}/${r}`);
for (const r of READS) { await both(`${r} own`, (s) => `/api/sessions/${s.session}/${r}`); await both(`${r} by terminal`, (s) => `/api/sessions/${s.terminal}/${r}`); }
const size = await both('context-usage own', (s) => `/api/sessions/${s.session}/context-usage`);
if (!(size[0]?.terminal?.cols > 0)) { bad++; console.log(`no terminal size: ${JSON.stringify(size)}`); }
const cost = await both('context-usage', `/api/sessions/${U(1)}/context-usage`);
if (cost[0]?.costUsd !== 1.25 || !cost[0]?.totals) { bad++; console.log(`no cost: ${JSON.stringify(cost)}`); }
// A snapshot's file that is not to be believed.
for (const how of ['link', 'big', 'closed']) {
  for (const s of sides) { const f = join(s.runtime, `${U(1)}.json`); if (how === 'big') writeFileSync(f, JSON.stringify({ cost: { usd: 1.5 }, pad: 'x'.repeat(16 * 1024) })); else if (how === 'link') { unlinkSync(f); writeFileSync(f + '.real', JSON.stringify({ cost: { usd: 1.5 } })); symlinkSync(f + '.real', f); } else { writeFileSync(f, JSON.stringify({ cost: { usd: 2 } })); chmodSync(s.runtime, 0o777); } if (how === 'link') { s.unlink = f; } }
  await both(`cost ${how}`, `/api/sessions/${U(1)}/context-usage`);
  for (const s of sides) { if (how === 'link') { unlinkSync(s.unlink); } else if (how === 'closed') { chmodSync(s.runtime, 0o700); } }
}
const held = { before: [[], []], after: [[], []] };
const NUM = ['', '0', '1', '2', '5', '50', '199', '200', '201', '999', '1000', '-1', '1.5', 'x', ' 1', '1 ', '+1', '01', '007', '1e2', '٣'];
const chat = async () => {
  const id = pick(ids), parts = [[], []]; const add = (k, a, b = a) => { parts[0].push(`${k}=${e(a)}`); parts[1].push(`${k}=${e(b)}`); };
  if (chance(0.5)) add('limit', chance(0.6) ? String(1 + int(30)) : pick(NUM));
  if (chance(0.2)) add('assistantCap', pick([...NUM, '20000', '20001', '99999', '100000']));
  for (const k of ['before', 'after']) if (chance(k === 'before' ? 0.45 : 0.25)) { if (held[k][0].length && chance(0.85)) { const at = int(held[k][0].length); add(k, held[k][0][at], held[k][1][at]); } else add(k, pick(['', 'x', ':', 'a:1', `${'a'.repeat(64)}`, `${'a'.repeat(65)}`, '0:0', '中'.repeat(64), '😀'.repeat(33), 'a:-1'])); }
  if (chance(0.04)) { const at = int(parts[0].length || 1); if (parts[0][at]) parts.forEach((p) => p.push(p[at])); }
  if (chance(0.05)) parts.forEach((p) => p.push('limit[]=3', 'x=1'));
  const data = await both('chat', (s) => `/api/sessions/${id}/chat?${parts[sides.indexOf(s)].join('&')}`);
  if (id === U(1) || id === U(2)) for (const k of ['before', 'after']) if (data[0]?.[k] && data[1]?.[k]) { held[k][0].push(data[0][k]); held[k][1].push(data[1][k]); }
};
const agent = async () => {
  const parts = []; if (chance(0.5)) parts.push(`limit=${e(chance(0.6) ? String(1 + int(30)) : pick(NUM))}`);
  for (const k of ['before', 'from']) if (chance(0.35)) parts.push(`${k}=${e(chance(0.75) ? String(int(agentText.length + 50)) : pick(['', '0', 'x', '-1', '1.5', '999999999999999', '1000000000000000', ' 1']))}`);
  if (chance(0.05) && parts.length) parts.push(parts[0]);
  await both('subagent', `/api/sessions/${pick([U(1), U(1), U(1), U(2), U(3), 'none'])}/subagents/${pick(['a1', 'a1', 'a1', 'empty', 'gone', 'zz', 'a%2F1', '%2e%2e%2fx', 'a%20b', 'A1'])}/transcript?${parts.join('&')}`);
};
const file = () => both('file', `/api/sessions/${pick([U(1), U(2), U(3), U(6), 'none'])}/changes/${pick(['0', '1', '2', '3', '00', '0001', '00001', '9999', '10000', '-1', 'x', '1.0', '%31', '1%20', '%D9%A3', '12a', '%ff'])}`);
for (let i = 0; i < N; i++) {
  const k = rnd();
  if (k < 0.5) await chat(); else if (k < 0.7) await agent(); else if (k < 0.8) await file();
  else if (k < 0.95) await both('any', `/api/sessions/${pick([...ids, 'none', 'a%20b', '%ff', '%', `${U(1)}%20`, '%2e%2e', `x${U(1)}`])}/${pick(READS)}${pick(['', '?x=1', '?limit=2'])}`);
  else { const n = pick([1, 2, 6]), more = n === 2 ? codexTurn(500 + i) : turn(500 + i), at = (s) => (n === 2 ? codex(s, 2) : claude(s, n)); for (const s of sides) appendFileSync(at(s), more); }
}
// Files that are not there to read, one by one.
for (const how of ['unreadable', 'replaced', 'shorter', 'removed']) {
  for (const s of sides) for (const f of [claude(s, 6), codex(s, 2)]) { if (how === 'unreadable') chmodSync(f, 0o000); else if (how === 'replaced') { chmodSync(f, 0o600); writeFileSync(f + '.new', f === codex(s, 2) ? texts[2] : say({ type: 'assistant', message: { id: 'm', content: [], usage: { input_tokens: 3 } } })); renameSync(f + '.new', f); } else if (how === 'shorter') writeFileSync(f, 'x\n'); else rmSync(f); }
  for (const n of [6, 2]) for (const r of READS) await both(`${how} ${r}`, `/api/sessions/${U(n)}/${r}`);
  await both(`${how} cursor`, (s) => `/api/sessions/${U(2)}/chat?before=${e(held.before[sides.indexOf(s)].at(-1) ?? 'x:1')}`);
}
for (const s of sides) { chmodSync(sub(1, 'a1')(s), 0); }
await both('subagent unreadable', `/api/sessions/${U(1)}/subagents/a1/transcript`);
// Growth, told to a dashboard that reads a chat.
for (const s of sides) { s.told = []; s.ws = new WebSocket(`${s.base.replace('http', 'ws')}/?clientId=parity&label=parity`); s.ws.on('message', (m) => { try { const o = JSON.parse(String(m)); if (process.env.DEBUG_WS) console.log(s.name, o.type); if (o.type === 'chat_grew') s.told.push(JSON.stringify(o)); } catch { /* not JSON */ } }); await new Promise((r, f) => { s.ws.on('open', r); s.ws.on('error', f); }); }
await tick(500);
const grew = async (label, act, read = [U(5)], settle = 700) => {
  for (const id of read) for (const s of sides) await ask(s, `/api/sessions/${id}/chat?limit=1`);
  await tick(300); for (const s of sides) s.told = [];
  for (const s of sides) await act(s);
  await tick(settle); checks++;
  const said = sides.map((s) => JSON.stringify(s.told.map((t) => t)));
  const k = `grew ${label} ${sides[0].told.length}`; reached.set(k, (reached.get(k) ?? 0) + 1);
  if (said[0] !== said[1]) differ(`grew ${label}`, said[0], said[1]);
};
await grew('append', (s) => appendFileSync(claude(s, 5), turn(2)));
await grew('append again, unread', (s) => appendFileSync(claude(s, 5), turn(3)), []);
await grew('touch only', (s) => { const { size: n } = statSync(claude(s, 5)); writeFileSync(claude(s, 5), Buffer.alloc(n, 0x20)); }, [U(5)]);
await grew('shorter', (s) => writeFileSync(claude(s, 5), turn(1)));
await grew('replaced', (s) => { writeFileSync(claude(s, 5) + '.n', turn(1) + turn(2)); renameSync(claude(s, 5) + '.n', claude(s, 5)); });
await grew('after replaced, unread', (s) => appendFileSync(claude(s, 5), turn(3)), []);
await grew('removed', (s) => rmSync(claude(s, 5)));
await grew('after removed', (s) => put(claude(s, 5), turn(1)), []);
await grew('another chat', (s) => appendFileSync(claude(s, 10), turn(1)));
await grew('two quick', async (s) => { appendFileSync(claude(s, 5), turn(1)); await tick(20); appendFileSync(claude(s, 5), turn(2)); });
await grew('nine read: the first', (s) => appendFileSync(claude(s, 10), turn(1)), [10, 11, 12, 13, 14, 15, 16, 17, 18].map(U));
await grew('the last', (s) => appendFileSync(claude(s, 18), turn(1)), []);
await grew('a read renews', (s) => appendFileSync(claude(s, 11), turn(1)), [U(11), U(19)]);
await grew('not the renewed', (s) => appendFileSync(claude(s, 12), turn(1)), []);
await grew('other reads do not watch', (s) => appendFileSync(claude(s, 10), turn(1)), []);
if (process.argv[4] === 'lease') { for (const s of sides) await ask(s, `/api/sessions/${U(5)}/chat`); await tick(50_000); await grew('in the lease', (s) => appendFileSync(claude(s, 5), turn(1)), []); await tick(11_000); await grew('after the lease', (s) => appendFileSync(claude(s, 5), turn(1)), []); }
for (const s of sides) s.ws.close();
// Not plainly this computer: Node's gates decide for both.
for (const headers of [{ 'x-forwarded-for': '1.2.3.4' }, { host: 'evil.example' }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { via: '1.1 x' }]) for (const path of [...READS, 'changes/0', 'subagents/a1/transcript']) await both('remote', `/api/sessions/${U(1)}/${path}`, { headers });
for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH']) for (const path of [...READS, 'changes/0', 'subagents/a1/transcript']) await both(method, `/api/sessions/${U(1)}/${path}`, { method });
for (const s of sides) await ask(s, `/api/terminals/${s.terminal}`, { method: 'DELETE' });
console.log([...reached].sort().map(([k, v]) => `${k}: ${v}`).join(', '), `(${kinds.size} different answers)`);
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: conversations match Node`);
process.exit(bad ? 1 : 0);
