// Every kind of launch and relaunch, live on plain Node ($NODE) and on the front door ($RUST, switched): the answers,
// what each agent was started with, and the whole cards compared. Run through launch-live.sh.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, NODE_DB, RUST_DB, WS, PARITY_SKEW } = process.env;
const { default: WebSocket } = await import(WS);
const sides = [{ name: 'node', base: NODE, home: realpathSync(NODE_HOME), db: NODE_DB }, { name: 'rust', base: RUST, home: realpathSync(RUST_HOME), db: RUST_DB }];
for (const [i, h] of [NODE_HOME, RUST_HOME].entries()) sides[i].raw = h;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const U = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
let skew = 0;
const later = async (ms) => { skew += ms; writeFileSync(PARITY_SKEW, String(skew)); await tick(120); };
await later(0);
const ask = (s, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${s.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const send = (s, path, o, method = 'POST') => ask(s, path, { method, headers: { 'content-type': 'application/json' }, body: typeof o === 'string' ? o : JSON.stringify(o) });
const all = async (s) => { const r = JSON.parse((await ask(s, '/api/sessions')).text); return Object.values(r.sessions ?? r); };
const until = async (what, test, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) { console.log(`timed out: ${what}`); return null; } await tick(100); } };
let bad = 0, checks = 0;
const label = (s, text) => { const m = new Map(); return text.replaceAll(s.raw, '<home>').replaceAll(s.home, '<home>').replace(/"cachedPid":\d+/g, '"cachedPid":0').replace(/\bterm-\d+-[a-z0-9]+\b|\bpopup-[a-z0-9-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b1[0-9]{12}\b|\/dev\/ttys\d+/g, (t) => { if (t.startsWith('0a1b2c3d')) return t; if (/^1\d{12}$/.test(t)) return '<time>'; if (!m.has(t)) m.set(t, `#${m.size}`); return m.get(t); }).replace(/claude-[0-9a-z]{6,}/g, 'claude-<t>'); };
const same = (what, values) => { checks++; const [a, b] = values.map((v, k) => label(sides[k], typeof v === 'string' ? v : JSON.stringify(v) ?? '')); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 900)}`); if (a !== b && bad++ < 25) { let i = 0; while (i < a.length && a[i] === b[i]) i++; console.log(`DIFFER ${what}\n  node …${a.slice(Math.max(0, i - 200), i + 300)}\n  rust …${b.slice(Math.max(0, i - 200), i + 300)}`); } return values; };
const both = (what, f) => Promise.all(sides.map(f)).then((v) => same(what, v));
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
const PROJ = 'proj', FREE = 'trusted', CODEX = U(60);
for (const s of sides) {
  s.out = new Map();
  s.ws = new WebSocket(`${s.base.replace('http', 'ws')}/?clientId=launch-live&label=live`);
  s.ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'terminal_output') s.out.set(m.terminalId, (s.out.get(m.terminalId) ?? '') + Buffer.from(m.data ?? '', 'base64').toString('utf8')); });
  await new Promise((ok, no) => { s.ws.once('open', ok); s.ws.once('error', no); });
  for (const d of [PROJ, FREE, '.codex', `.codex/sessions/2026/10/20`]) mkdirSync(join(s.raw, d), { recursive: true });
  writeFileSync(join(s.raw, '.codex/config.toml'), `[projects."${join(s.home, FREE)}"]\ntrust_level = "trusted"\n[projects."${join(s.home, PROJ)}"]\ntrust_level = "untrusted"\n`);
}
const type = (s, t, text) => s.ws.send(JSON.stringify({ type: 'terminal_input', terminalId: t, data: `${text}\r` }));
// How the agent in a terminal says it was started.
// Node gives a resumed or restored Codex its key under Claude's name; Rust under Codex's (README).
const started = (s, t) => { const said = (s.out.get(t) ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ''); return [/PARITY-SSH[^\r\n]*/, /PARITY-TMUX[^\r\n]*/, /PARITY-AGENT [^\r\n]*PARITY-END/, /PARITY-STUB-ARGS [^\r\n]*/, /PARITY-STUB-LEVEL [^\r\n]*/].map((r) => said.match(r)?.[0] ?? '').filter(Boolean).map((t) => (s.name === 'node' && /PARITY-AGENT codex/.test(t) ? t.replace('keys=ANTHROPIC_API_KEY=sk-', 'keys=OPENAI_API_KEY=sk-') : t)); };
const follow = async (s, t, ms = 15000) => { s.ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t })); await until(`${s.name}: an agent in ${t}`, () => started(s, t).some((l) => /AGENT|ARGS|attach/.test(l)), ms); return started(s, t); };
const path = (r) => { try { return JSON.parse(r.text); } catch { return {}; } };
const launched = async (what, body, { quiet = false, where = PROJ, ms } = {}) => both(`launch ${what}`, async (s) => {
  const r = await send(s, '/api/terminals', { workingDir: join(s.raw, where), forceNew: true, ...body });
  const t = path(r).terminalId; s.term ??= {}; s.term[what] = t;
  if (!t || r.status !== 200) return [r.status, r.text];
  if (quiet) { s.ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t })); return [r.status, r.text]; }
  const how = await follow(s, t, ms); return [r.status, r.text, how, (s.out.get(t) ?? '').includes('RESTORED')];
});
// This Mac has few PTYs and they are everyone's: a terminal is closed once its card was compared.
const drop = async (s, t) => { if (t) await ask(s, `/api/terminals/${t}`, { method: 'DELETE' }).catch(() => null); };
const limit = async () => { for (const s of sides) { const n = (path(await ask(s, '/api/terminals')).terminals ?? []).length; if (n > 75) throw new Error(`${s.name} has ${n} terminals open`); } };
const cardOf = async (s, t) => (await all(s)).find((c) => c.terminalId === t || c.sessionId === t) ?? null;
const codexHelp = (mode) => { for (const s of sides) writeFileSync(join(s.raw, '.parity-codex-help'), mode); };
const asked = (s) => { try { return readFileSync(join(s.raw, '.parity-codex-asked'), 'utf8').split('\n').length - 1; } catch { return 0; } };
// ---- what Codex's help says decides its launch line, and is asked once for ten minutes (30 s when it failed)
codexHelp('slow');
await both('codex help shared', async (s) => { const b = { workingDir: join(s.raw, PROJ), forceNew: true, command: 'codex', sessionTitle: 'shared' }; const r = await Promise.all([send(s, '/api/terminals', b), send(s, '/api/terminals', b)]); const lines = []; for (const x of r) lines.push(await follow(s, path(x).terminalId)); return [lines, asked(s)]; });
codexHelp('none'); await launched('codex help kept', { command: 'codex', sessionTitle: 'kept' });
await later(9 * 60_000); await launched('codex help 9 min', { command: 'codex --no-daemon', sessionTitle: '9m' });
await later(61_000); await launched('codex help none', { command: 'codex --no-daemon --no-alt-screen -m gpt-6', sessionTitle: '10m' });
await later(10 * 60_000); codexHelp('one'); await launched('codex help one', { command: 'codex --no-daemon', sessionTitle: 'one' });
await later(10 * 60_000); codexHelp('fail'); await launched('codex help failed', { command: 'codex --no-daemon', sessionTitle: 'failed' });
codexHelp('both'); await later(20_000); await launched('codex help 20 s', { command: 'codex', sessionTitle: '20s' });
await later(10_001); await launched('codex help 30 s', { command: 'codex', sessionTitle: '30s' });
await both('codex help asked', async (s) => asked(s));
must('codex flags were added', (await Promise.all(sides.map(async (s) => started(s, s.term['codex help 30 s']).join()))).every((l) => l.includes('--no-daemon') && l.includes('--no-alt-screen')));
// ---- every kind
const KINDS = [
  ['codex model', { command: 'codex', model: 'gpt-6', effortLevel: 'high', sessionTitle: "it's Codex" }],
  ['codex bypass', { command: 'codex --dangerously-bypass-approvals-and-sandbox', sessionTitle: 'bypass', permissionMode: 'bypassPermissions' }],
  ['codex ultracode', { command: 'codex', effortLevel: 'ultracode', remoteControlName: 'rc', sessionTitle: 'ultra' }],
  ['codex untitled', { command: 'codex' }],
  ['codex path', { command: 'codex -c model_reasoning_effort=low', sessionTitle: 'cfg', model: 'gpt-6', effortLevel: 'low' }],
  ['codex startup', { command: '', startupCommand: 'codex --model gpt-6', sessionTitle: 'startup', model: 'gpt-7', effortLevel: 'low' }],
  ['codex resume', { command: 'codex', resumeSessionId: U(1), sessionTitle: 'resume', model: 'gpt-6' }],
  ['codex resume last', { command: 'codex', resumeSessionId: 'term-5', sessionTitle: 'resume last' }],
  ['codex resume startup', { command: '', startupCommand: 'codex --yolo', resumeSessionId: U(2), sessionTitle: 'resume startup', originalSessionId: U(2) }],
  ['opencode', { command: 'opencode', sessionTitle: 'open', model: 'x', effortLevel: 'high' }],
  ['opencode standalone', { command: 'opencode --standalone', sessionTitle: 'open alone' }],
  ['opencode startup', { command: '', startupCommand: 'opencode', sessionTitle: 'open startup' }],
  ['opencode resume', { command: 'opencode', resumeSessionId: 'ses_1234abcd', sessionTitle: 'open resume' }],
  ['opencode resume odd', { command: 'opencode', resumeSessionId: 'nope', sessionTitle: 'open resume odd' }],
  ['agy', { command: 'agy', sessionTitle: 'agy', model: 'x' }],
  ['agy startup', { command: '', startupCommand: 'agy --x', sessionTitle: 'agy startup' }],
  ['agy resume', { command: 'agy', resumeSessionId: U(3), sessionTitle: 'agy resume' }],
  ['gemini', { command: 'gemini', apiKey: 'g-key', sessionTitle: 'gemini' }],
  ['claude flags', { command: 'claude --permission-mode plan', model: 'opus', effortLevel: 'max', sessionTitle: 'flags' }],
  ['claude ultra', { command: 'claude --verbose', effortLevel: 'ultracode', sessionTitle: 'claude ultra' }],
  ['claude resume ultra', { command: 'claude', effortLevel: 'ultracode', resumeSessionId: U(4), sessionTitle: 'resume ultra', permissionMode: 'plan' }],
  ['claude startup model', { command: '', startupCommand: "claude --model 'opus[1m]' --mcp-config x", sessionTitle: 'startup model' }],
  ['claude stripped', { command: '', startupCommand: "AASC_MCP_TOKEN=x claude --mcp-config '{\"mcpServers\":{\"aasc\":{\"type\":\"http\",\"url\":\"http://127.0.0.1:1/mcp\"}}}' --strict-mcp-config", sessionTitle: 'stripped' }],
  ['key claude', { command: 'claude', apiKey: "k'1", sessionTitle: 'key claude' }], ['key codex', { command: 'codex', apiKey: 'sk-1', sessionTitle: 'key codex' }],
  ['key opencode', { command: 'opencode', apiKey: 'o-1', sessionTitle: 'key opencode' }], ['key agy', { command: 'agy', apiKey: 'a-1', sessionTitle: 'key agy' }],
  ['key empty', { command: 'codex', apiKey: '', sessionTitle: 'key empty' }], ['key startup', { command: '', startupCommand: 'codex', apiKey: 'sk-2', sessionTitle: 'key startup' }],
  ['key resume', { command: 'codex', resumeSessionId: U(5), apiKey: 'sk-3', sessionTitle: 'key resume' }],
  ['lite', { command: 'codex', hookLevel: 'lite', sessionTitle: 'lite' }], ['lite claude', { command: 'claude', hookLevel: 'lite', sessionTitle: 'lite claude' }],
  ['tmux codex', { command: 'codex', useTmux: true, hookLevel: 'lite', sessionTitle: 'tmux codex' }], ['tmux opencode', { command: 'opencode', useTmux: true, apiKey: 'o', sessionTitle: 'tmux open' }],
  ['missing folder', { command: 'codex', sessionTitle: 'missing' }, { where: 'nowhere' }], ['home', { command: 'codex', workingDir: '~', sessionTitle: 'home' }], ['tilde', { command: 'codex', workingDir: '~/proj', sessionTitle: 'tilde' }],
  ['remote codex', { command: 'codex', host: 'box', username: 'me', apiKey: "k'ey", sessionTitle: 'remote codex', hookLevel: 'lite' }],
  ['remote codex startup', { command: '', startupCommand: 'codex --yolo', host: 'box', username: 'me', sessionTitle: 'remote startup' }],
  ['remote codex resume', { command: 'codex', resumeSessionId: U(6), host: 'box', username: 'me', sessionTitle: 'remote resume' }],
  ['remote opencode', { command: 'opencode', host: 'box', username: 'me', sessionTitle: 'remote open', useTmux: true }],
  ['remote agy', { command: 'agy', host: 'box', username: 'me', sessionTitle: 'remote agy' }], ['remote claude key', { command: 'claude', host: 'box', username: 'me', apiKey: 'c', sessionTitle: 'remote claude' }],
  ['shell', { command: 'sh', sessionTitle: 'shell' }, { quiet: true }], ['shell startup', { command: '', startupCommand: 'echo hi && exec sh', sessionTitle: 'shell startup', hookLevel: 'lite' }, { quiet: true }],
  ['prefill', { command: 'codex', prefillOutput: Buffer.from('RESTORED\r\n').toString('base64'), sessionTitle: 'prefill' }],
  ['central', { command: 'claude', central: { kind: 'global', scopeRef: null, centralId: '0a1b2c3d-0000-4000-8000-000000000099' }, originalSessionId: 'was-central', sessionTitle: 'central' }],
];
const RELAUNCH = ['codex model', 'codex startup', 'codex resume', 'codex resume startup', 'opencode', 'opencode resume', 'agy', 'agy resume', 'gemini', 'claude resume ultra', 'lite', 'key codex', 'key resume', 'tmux codex', 'remote codex resume', 'remote claude key', 'remote opencode', 'missing folder', 'shell', 'shell startup'];
const KEPT = new Set([...RELAUNCH, 'codex ultracode']);
for (const what of ['codex help kept', 'codex help 9 min', 'codex help none', 'codex help one', 'codex help failed', 'codex help 20 s', 'codex help 30 s']) for (const s of sides) await drop(s, s.term[what]);
const whole = (what) => both(`card ${what}`, async (s) => { const c = await cardOf(s, s.term[what]); if (c) { delete c.central; } return c; });
const settle = async (list) => { await tick(34_000); for (const w of list) await whole(w); for (const w of list) if (!KEPT.has(w)) for (const s of sides) await drop(s, s.term[w]); await limit(); };
let group = [];
for (const [what, body, o] of KINDS) { await launched(what, body, o); group.push(what); if (group.length === 15) { await settle(group); group = []; } }
await settle(group);
// ---- what a restore says about the card
const RESTORED = [
  { pinned: true }, { pinned: true, pinOrder: 7 }, { pinned: true, pinOrder: 1.5 }, { pinned: true, pinOrder: 0 }, { pinned: true, pinOrder: 100000 }, { pinOrder: 5 }, { pinned: false, pinOrder: 5 }, { pinned: true },
  { muted: true }, { alerted: true }, { muted: true, alerted: true }, { alertLevel: 'silent' }, { alertLevel: 'quiet', muted: true }, { alertLevel: 'normal', alerted: true }, { alertLevel: 'loud' }, { alertLevel: 'urgent' }, { alertLevel: 'odd', muted: true }, { alertLevel: 5 }, { alerted: 'x' }, { muted: false, alerted: false },
  { handsOff: true }, { handsOff: false }, { hookLevel: 'full' }, { hookLevel: 5 }, { accentColor: '#fff' }, { accentColor: '' }, { characterModel: 'Robot' }, { remark: "a 'note'" }, { remark: '' },
  { isFork: true, originSessionId: 'o-1' }, { isFork: true }, { originSessionId: 'o-2' }, { isFork: false, originSessionId: 'o-3' }, { isFork: true, originSessionId: '' }, { isFloating: true, originSessionId: 'o-4', isFork: true }, { isFloating: true }, { isFloating: false },
  { remoteVisible: true }, { remoteVisible: false }, { autoConfirmTrust: false }, { enableOpsTerminal: true }, { label: 'L' }, { label: '' }, { restoreBatch: 'x' }, { model: 'bad model!' }, { model: '' }, { effortLevel: 'odd' }, { effortLevel: '' }, { permissionMode: '' }, { tmuxSession: 'w.1' },
  { pinned: true, pinOrder: 3, alertLevel: 'loud', handsOff: true, hookLevel: 'lite', accentColor: '#abc', characterModel: 'M', remark: 'r', effortLevel: 'high', model: 'opus', isFork: true, originSessionId: 'o-5', isFloating: true, remoteVisible: true, originalSessionId: 'full', startupCommand: 'claude --x', enableOpsTerminal: true, autoConfirmTrust: false },
];
const quietly = (what, o, i) => launched(what, { command: 'sh', sessionTitle: `card ${i}`, ...o }, { quiet: true });
const several = async (list) => { for (let i = 0; i < list.length; i += 12) { for (const [w, o, n] of list.slice(i, i + 12)) await quietly(w, o, n); await tick(4200); for (const [w] of list.slice(i, i + 12)) await whole(w); if (i === 0) await both('terminals', (s) => ask(s, '/api/terminals').then((r) => [r.status, r.text.slice(0, 20000)])); for (const [w] of list.slice(i, i + 12)) for (const s of sides) { const c = await cardOf(s, s.term[w]); await drop(s, c?.opsTerminalId); await drop(s, s.term[w]); } await limit(); } };
await several(RESTORED.map((o, i) => [`restored ${i} ${JSON.stringify(o)}`, o, i]));
const share = (on) => both(`share ${on}`, (s) => send(s, '/api/sharing-default', { shareNewSessions: on }, 'PUT').then((r) => r.status));
await share(true);
await several([{}, { remoteVisible: false }, { remoteVisible: true }].map((o, i) => [`shared ${i}`, o, `s${i}`]));
await share(false);
await several([['blank', { command: '' }, 'blank'], ['blank ops', { command: '', enableOpsTerminal: true }, 'blank ops'], ['startup only', { command: '', startupCommand: 'sh -i' }, 'st']]);
await quietly('missing required', { requireExistingDir: true, workingDir: '/no/such' }, 'req'); await quietly('found required', { requireExistingDir: true }, 'req2'); await quietly('required file', { requireExistingDir: true, workingDir: '/etc/hosts' }, 'req3');
// ---- refused, and deduplicated
for (const o of [{ command: 'a;b' }, { command: 'x'.repeat(513) }, { command: 5 }, { command: null }, { apiKey: 'x'.repeat(513) }, { startupCommand: 'x'.repeat(1025) }, { resumeSessionId: 'a b' }, { resumeSessionId: 'x'.repeat(201) }, { tmuxSession: 'a b' }, { tmuxSession: 'x'.repeat(129) }, { accentColor: 'x'.repeat(51) }, { remark: 'x'.repeat(201) }, { characterModel: 5 }, { pinned: 'x' }, { handsOff: 1 }, { remoteVisible: null }, { autoConfirmTrust: true }, { isFork: 'x' }, { label: 5 }, { central: { kind: 'x' } }, { central: 5 }, { sessionTitle: 'x'.repeat(501) }, { originSessionId: 'x'.repeat(201) }, { port: 0 }, { authMethod: 'x' }, { workingDir: '/a;b' }, { workingDir: 5 }, { muted: 1 }, { isFloating: null }, { permissionMode: 'x'.repeat(101) }, { enableOpsTerminal: 'yes' }, { remoteControlName: 'a b' }]) { const w = `refused ${JSON.stringify(o).slice(0, 60)}`; await quietly(w, o, 'bad'); for (const s of sides) await drop(s, s.term[w]); }
for (const body of ['', '{', '[]', 'null', '{}x']) await both(`body ${body}`, async (s) => { const r = await send(s, '/api/terminals', body); if (path(r).terminalId) await drop(s, path(r).terminalId); return `${r.status} ${r.text}`; });
for (const o of [{ command: 'codex' }, { command: '', startupCommand: 'codex' }, { command: 'codex', sessionTitle: 'lite' }, { command: 'agy' }, { command: 'codex', originalSessionId: 'was-central' }, { command: 'opencode', host: 'box', username: 'me' }]) await both(`dedup ${JSON.stringify(o)}`, async (s) => { const r = await send(s, '/api/terminals', { workingDir: join(s.raw, PROJ), ...o }); const c = await cardOf(s, path(r).terminalId); return [r.status, path(r).deduplicated ?? false, path(r).hasTerminal ?? null, c?.title]; });
// ---- Codex at its input
for (const [what, o, where] of [['trusted', {}, FREE], ['trusted menu', { command: 'codex parity-menu' }, FREE], ['trusted slow', { command: 'codex parity-wait' }, FREE], ['untrusted', {}, PROJ], ['trusted startup', { command: '', startupCommand: 'codex' }, FREE], ['trusted opencode', { command: 'opencode' }, FREE], ['trusted remote', { host: 'box', username: 'me' }, FREE]]) await launched(`input ${what}`, { command: 'codex', sessionTitle: `input ${what}`, ...o }, { where });
await tick(3300);
const seen = async (s, t) => { const c = await cardOf(s, t); return c && [c.status, c.startHeard, c.animationState]; };
for (const w of ['trusted', 'trusted menu', 'trusted slow', 'untrusted', 'trusted startup', 'trusted opencode', 'trusted remote']) await both(`early ${w}`, (s) => seen(s, s.term[`input ${w}`]));
must('a trusted Codex leaves connecting early', (await Promise.all(sides.map((s) => seen(s, s.term['input trusted'])))).every((v) => v?.[0] === 'idle' && v[1] === undefined));
must('an untrusted one does not', (await Promise.all(sides.map((s) => seen(s, s.term['input untrusted'])))).every((v) => v?.[0] === 'connecting'));
await tick(32_000);
for (const w of ['trusted menu', 'untrusted', 'trusted remote']) await both(`late ${w}`, (s) => seen(s, s.term[`input ${w}`]));
for (const w of ['trusted', 'trusted menu', 'trusted slow', 'untrusted', 'trusted startup', 'trusted opencode', 'trusted remote']) { await whole(`input ${w}`); for (const s of sides) await drop(s, s.term[`input ${w}`]); }
await both('terminals left', (s) => ask(s, '/api/terminals').then((r) => [r.status, r.text]));
// ---- relaunches of each kind
const act = async (s, what, p, body) => { const r = await send(s, p, body ?? {}); const o = path(r); if (r.status !== 200 || !o.terminalId) return [r.status, r.text]; const how = await follow(s, o.terminalId, 'shell' === what.split(' ')[1] ? 1500 : 15000); s.made ??= {}; s.made[what] = o.terminalId; return [r.status, r.text, how]; };
const rel = (what, verb, body) => both(`${verb} ${what}`, async (s) => { const c = await cardOf(s, s.term[what]); return c ? act(s, `${verb} ${what}`, `/api/sessions/${c.sessionId}/${verb}`, body) : 'no card'; });
// A card that leaves `connecting` by itself in a few seconds: everything but Codex.
const calm = async (s, t) => { for (let i = 0; i < 60; i++) { const c = await cardOf(s, t); if (!c || c.status !== 'connecting' || c.sshCommand.startsWith('codex') || (c.startupCommand ?? '').startsWith('codex')) return c; await tick(100); } return cardOf(s, t); };
const shown = (what, verb) => both(`${verb} ${what} card`, async (s) => { await tick(300); return calm(s, s.made?.[`${verb} ${what}`]); });
for (const w of RELAUNCH) for (const verb of ['fork', 'clone']) { await rel(w, verb); await shown(w, verb); for (const s of sides) await drop(s, s.made?.[`${verb} ${w}`]); }
await limit();
for (const w of RELAUNCH) { await rel(w, 'restart-terminal', { confirm: true }); await both(`restarted ${w}`, async (s) => { const t = s.made?.[`restart-terminal ${w}`]; await tick(300); if (t) s.term[w] = t; return calm(s, t); }); }
await limit();
for (const w of RELAUNCH) { await rel(w, 'reconnect-terminal'); await both(`reconnected ${w}`, async (s) => { const t = s.made?.[`reconnect-terminal ${w}`]; const c = await calm(s, t); if (t) { await drop(s, s.term[w]); s.term[w] = t; } return c && [c.title, c.status, c.sshCommand, c.startupCommand, c.hookLevel]; }); }
await limit();
// A prompt gives a Codex card its conversation; then it can be restarted, resumed, forked and asked about.
for (const w of ['codex model', 'codex startup', 'lite', 'key codex']) {
  await both(`prompt ${w}`, async (s) => { const c = (await all(s)).find((x) => x.title === (w === 'codex model' ? "it's Codex" : w === 'codex startup' ? 'startup' : w === 'lite' ? 'lite' : 'key codex')); if (!c?.terminalId) return 'no terminal'; s.term[w] = c.terminalId; type(s, c.terminalId, 'hello there'); await until(`${s.name}: ${w} answered`, async () => (await cardOf(s, c.terminalId))?.currentPrompt === 'hello there', 8000); await tick(700); const n = await cardOf(s, c.terminalId); return n && [n.status, n.sessionId !== c.sessionId, n.backendType, n.title]; });
  for (const verb of ['restart-terminal', 'resume', 'fork', 'clone', 'restart-terminal']) { await rel(w, verb, verb === 'restart-terminal' ? { confirm: true } : {}); await both(`${verb} ${w} then`, async (s) => { const t = s.made?.[`${verb} ${w}`]; const c = await cardOf(s, t); if (verb === 'restart-terminal' && t) s.term[w] = t; else await drop(s, t); return c; }); }
}
// ---- popups from a Codex card: the answer from its rollout
const rollout = (s, id, lines, name = `rollout-2026-10-20T00-00-00-${id}.jsonl`) => { const f = join(s.raw, '.codex/sessions/2026/10/20', name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); return f; };
const said = (text) => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
for (const s of sides) rollout(s, CODEX, [{ type: 'session_meta', payload: { id: CODEX, cwd: join(s.raw, PROJ) } }, said('first answer'), said('the last answer')]);
await both('codex origin', async (s) => { for (const e of [{ hook_event_name: 'SessionStart', source: 'startup' }, { hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'Stop' }]) await send(s, '/api/hooks', { session_id: CODEX, cwd: join(s.raw, PROJ), cli_source: 'codex', tty_path: '/dev/ttys95', claude_pid: null, agent_terminal_id: s.term['codex ultracode'], hook_sent_at: Date.now(), ...e }); await tick(600); const c = await cardOf(s, CODEX); return c && [c.status, c.backendType, c.sshCommand]; });
const pop = (what, body) => both(`popup ${what}`, async (s) => { const r = await send(s, '/api/sessions/spawn-floating', { originSessionId: CODEX, nativeLanguage: '中文', learningLanguage: 'English', ...body }); const t = path(r).terminalId; if (!t) return [r.status, r.text]; const how = await follow(s, t); await tick(300); return [r.status, r.text, how.map((l) => l.replace(/\/[^ '\]]*aasc[^ '\]]*/g, '<file>')), await calm(s, t), await drop(s, t)]; });
await pop('answer', { mode: 'translate-answer' }); await pop('explain', { mode: 'explain-native', selection: "it's", contextLine: 'line' }); await pop('context', { mode: 'custom', customPrompt: 'why?', selection: 'x', inheritContext: true });
await pop('model', { mode: 'explain-native', selection: 's', model: 'gpt-6', effortLevel: 'ultracode' }); await pop('effort', { mode: 'explain-native', selection: 's', effortLevel: 'low' });
for (const o of ['opencode', 'agy', 'gemini', 'remote codex resume']) await both(`popup of ${o}`, async (s) => { const c = await cardOf(s, s.made?.[`reconnect-terminal ${o}`] ?? s.term[o]); const r = await send(s, '/api/sessions/spawn-floating', { originSessionId: c?.sessionId ?? 'x', mode: 'explain-native', selection: 'q', nativeLanguage: 'a', learningLanguage: 'b' }); const t = path(r).terminalId; return t ? [r.status, r.text, await follow(s, t), await calm(s, t), await drop(s, t)] : [r.status, r.text]; });
// ---- a Codex conversation that is only in the history
const row = (s, id, title) => execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', s.db, `INSERT INTO sessions (id, project_path, project_name, title, status, started_at, last_activity_at) VALUES ('${id}', '${join(s.raw, PROJ)}', 'p', '${title}', 'ended', 1, 1)`]);
const turn = (o) => ({ type: 'turn_context', payload: { cwd: '/x', model: 'gpt-6', effort: 'high', ...o } });
for (const [n, lines] of [[70, (d) => [{ type: 'session_meta', payload: { cwd: d } }, turn({ cwd: d })]], [71, (d) => [{ type: 'session_meta', payload: { cwd: d } }, turn({ cwd: d, approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } })]], [72, () => [{ type: 'session_meta', payload: { cwd: '/no/such/folder' } }]]]) {
  for (const s of sides) { row(s, U(n), `history ${n}`); rollout(s, U(n), lines(join(s.raw, PROJ))); }
  await both(`history ${n}`, (s) => act(s, `h${n}`, `/api/sessions/${U(n)}/resume`)); await both(`history ${n} card`, async (s) => { await tick(300); return cardOf(s, s.made?.[`h${n}`]); });
}
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: launches match Node`);
for (const s of sides) { for (const t of path(await ask(s, '/api/terminals')).terminals ?? []) await ask(s, `/api/terminals/${t.terminalId}`, { method: 'DELETE' }).catch(() => null); s.ws.close(); }
process.exit(bad ? 1 : 0);
