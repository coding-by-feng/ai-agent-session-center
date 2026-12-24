// What is read off a terminal's screen, live on plain Node ($NODE) and on the front door ($RUST, switched). Run through readers-live.sh.
import { mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, WS } = process.env;
const { default: WebSocket } = await import(WS);
const sides = [{ name: 'node', base: NODE, home: NODE_HOME }, { name: 'rust', base: RUST, home: RUST_HOME }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = (s, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${s.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], text: Buffer.concat(parts).toString() })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const send = (s, path, o, method = 'POST', headers = {}) => ask(s, path, { method, headers: { 'content-type': 'application/json', ...headers }, body: typeof o === 'string' ? o : JSON.stringify(o) });
const until = async (what, test, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(40); } };
let bad = 0, checks = 0;
const same = (what, values) => { checks++; const [a, b] = values.map((v) => JSON.stringify(v) ?? ''); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 400)}`); if (a !== b) { bad++; console.log(`DIFFER ${what}\n  node ${a.slice(0, 600)}\n  rust ${b.slice(0, 600)}`); } };
const both = async (what, f) => { const v = await Promise.all(sides.map((s) => f(s).catch((e) => `failed: ${e.message}`))); same(what, v); return v[0]; };
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
const ID = '0a1b2c3d-0000-4000-8000-000000000001';
// The process the card's hooks name lives on, or the card would end.
const agent = spawn('sleep', ['900'], { stdio: 'ignore' });
for (const s of sides) {
  s.dir = join(s.home, 'proj'); mkdirSync(s.dir, { recursive: true }); s.told = 0; s.out = '';
  s.ws = new WebSocket(`${s.base.replace('http', 'ws')}/?clientId=mac&label=Mac`);
  s.ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'session_update') { s.card = m.session; s.told++; } if (m.type === 'terminal_output') s.out = (s.out + Buffer.from(m.data, 'base64').toString()).slice(-20000); });
  await new Promise((r) => s.ws.once('open', r));
}
const hook = async (s, hook_event_name, more = {}) => { const r = await send(s, '/api/hooks', { session_id: ID, cwd: s.dir, claude_pid: agent.pid, hook_sent_at: Date.now(), tty_path: '/dev/ttys91', agent_terminal_id: s.term, cli_source: 'claude', transcript_path: '', hook_event_name, ...more }); if (r.status !== 200) throw new Error(`hook ${r.status} ${r.text}`); };
const card = async (s) => { const o = JSON.parse((await ask(s, '/api/sessions')).text); return Object.values(o.sessions ?? o).find((x) => x.terminalId === s.term); };
const marks = (c) => ({ status: c?.status, interruption: c?.interruption && { ...c.interruption, detectedAt: typeof c.interruption.detectedAt }, btw: c?.btwAnswers?.map((a) => [a.question, a.answer, typeof a.at]), suggestion: c?.promptSuggestion && { ...c.promptSuggestion, at: typeof c.promptSuggestion.at } });
const put = (s, file, text) => { writeFileSync(join(s.dir, `${file}.new`), text); renameSync(join(s.dir, `${file}.new`), join(s.dir, file)); };
const say = async (s, text) => { put(s, 'say', text); await until('said', () => !existsSync(join(s.dir, 'say'))); await tick(120); };
const draw = (s) => say(s, 'DRAW');
const type = (s, data) => s.ws.send(JSON.stringify({ type: 'terminal_input', terminalId: s.term, data }));
const write = async (s, data) => (await send(s, `/api/terminals/${s.term}/write`, { data })).status;
// The card once it is as `ready` says, or after `ms` as it is.
const after = async (s, ready, ms) => { const end = Date.now() + ms; let c; do { c = await card(s); if (ready(c)) break; await tick(60); } while (Date.now() < end); return marks(c); };
const step = (what, f, ready, ms = 6000) => both(what, async (s) => { await f(s); return after(s, ready, ms); });
const shown = (s, text) => until(`shown ${text}`, async () => s.out.includes(text));
await both('start', async (s) => { const r = await send(s, '/api/terminals', { host: 'localhost', workingDir: s.dir, command: 'claude', forceNew: true }); s.term = JSON.parse(r.text).terminalId; s.ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: s.term })); s.ws.send(JSON.stringify({ type: 'terminal_resize', terminalId: s.term, cols: 100, rows: 30 })); await shown(s, 'manual mode on'); await hook(s, 'SessionStart', { source: 'startup' }); return after(s, (c) => c?.status === 'idle', 5000); });
// ---- failures
const broken = (kind) => (c) => c?.interruption?.kind === kind;
const FAULTS = [['api_error', 'API Error: 529 {"type":"overloaded_error"}'], ['rate_limit', '  ⎿  Rate limited, retrying'], ['network', '\x1b[31mfetch failed\x1b[0m: ECONNRESET'], ['usage_limit', "  ⎿  You've hit your 5-hour limit · resets 1:30pm (Pacific/Auckland)"]];
for (const [kind, line] of FAULTS) must(kind, (await step(`fault ${kind}`, (s) => say(s, `\r\n${line}\r\n`), broken(kind))).interruption);
await both('the same again is not told', async (s) => { await tick(400); const was = s.told; await say(s, `\r\n${FAULTS[3][1]}\r\n`); await tick(500); return s.told - was; });
await step('in two pieces', async (s) => { await say(s, '\r\nAPI Er'); await say(s, 'ror: 503 gone\r\n'); }, (c) => c?.interruption?.line?.includes('503'));
await step('a long line is none', (s) => say(s, `\r\n${'x'.repeat(201)} API Error: 500\r\n`), () => false, 600);
for (const e of ['Notification', 'Stop', 'UserPromptSubmit']) await step(`after ${e}`, (s) => hook(s, e, { message: 'x', prompt: 'go' }), () => false, 500);
await step('fault again', (s) => say(s, '\r\nAPI Error: 500 x\r\n'), broken('api_error'));
await step('after PreToolUse', (s) => hook(s, 'PreToolUse', { tool_name: 'Read', tool_input: {} }), () => false, 500);
await step('back to waiting', (s) => hook(s, 'Stop', { last_assistant_message: 'x' }), () => false, 400);
// ---- /btw
const panel = (q, a, foot = '↑/↓ to scroll · c to copy · f to fork · Esc to close') => `\x1b[2J\x1b[H  /btw ${q}\r\n\r\n${a.split('\n').map((l) => `    ${l}`).join('\r\n')}\r\n\r\n  \x1b[2m${foot}\x1b[22m\r\n`;
const said = (n, text) => (c) => c?.btwAnswers?.length === n && c.btwAnswers[n - 1].answer.includes(text);
must('btw', (await step('btw', (s) => say(s, panel('why is it so?', '⏺ Because it is.\nSecond  line\n\n  in 你好')), said(1, '你好'))).btw?.length === 1);
await step('btw grows', (s) => say(s, panel('why is it so?', '⏺ Because it is.\nSecond  line\n\n  in 你好\nmore')), said(1, 'more'), 8000);
await both('btw again is not told', async (s) => { await tick(500); const was = s.told; await say(s, panel('why is it so?', '⏺ Because it is.\nSecond  line\n\n  in 你好\nmore')); await tick(3500); return s.told - was; });
await step('btw another, redrawn over', (s) => say(s, `${panel('why is it so?', 'x')}\x00\x1b[2J\x1b[H${panel('and how?', '● With care\x1b[1D!')}`), said(2, 'With'), 8000);
for (let i = 3; i <= 6; i++) await step(`btw ${i}`, (s) => say(s, panel(`q${i}`, `a${i} `.repeat(i === 5 ? 3000 : 2))), (c) => c?.btwAnswers?.some((a) => a.question === `q${i}`), 8000);
await step('btw without its footer', (s) => say(s, panel('none', 'none', 'c to copy')), (c) => c?.btwAnswers?.some((a) => a.question === 'none'), 3500);
// ---- the suggested next prompt
const suggestion = (text) => `\x1b[2J\x1b[HDone.\r\n${'─'.repeat(50)} my session ─\r\n❯ \x1b[2m${text}\x1b[22m\r\n${'─'.repeat(99)}\r\n`;
const has = (text) => (c) => c?.promptSuggestion?.text === text;
const stop = (s) => hook(s, 'Stop', { last_assistant_message: 'Done' });
must('suggestion', (await step('suggestion', async (s) => { await stop(s); await tick(300); await say(s, suggestion('run the tests')); }, has('run the tests'))).suggestion);
await step('a mouse report leaves it', async (s) => type(s, '\x1b[<0;10;5M'), () => false, 400);
await step('focus leaves it', async (s) => type(s, '\x1b[I'), () => false, 400);
must('typed away', (await step('typing ends it', async (s) => type(s, 'x'), (c) => !c?.promptSuggestion)).suggestion === null);
await step('not after typing', (s) => say(s, suggestion('too late')), () => false, 1500);
await step('drawn before the Stop', async (s) => { await say(s, suggestion('before it')); await stop(s); }, has('before it'));
await step('a write ends it', (s) => write(s, 'y\r'), (c) => !c?.promptSuggestion);
await step('a hint is none', async (s) => { await stop(s); await say(s, suggestion('Try "fix it"')); }, () => false, 1500);
await step('typed text is none', async (s) => { await stop(s); await say(s, suggestion('\x1b[22mtyped')); }, () => false, 1500);
await step('wrapped', async (s) => { await stop(s); await say(s, suggestion('one two\r\n  three')); }, has('one two three'));
for (const e of ['UserPromptSubmit', 'PreToolUse']) { await step(`before ${e}`, async (s) => { await stop(s); await tick(200); await say(s, suggestion(`for ${e}`)); }, has(`for ${e}`)); await step(`${e} ends it`, (s) => hook(s, e, { prompt: 'p', tool_name: 'Read', tool_input: {} }), (c) => !c?.promptSuggestion); }
await step('while working there is none', async (s) => { await stop(s); await hook(s, 'UserPromptSubmit', { prompt: 'p' }); await say(s, suggestion('at work')); }, has('at work'), 1500);
await step('for a Codex card there is none', async (s) => { await hook(s, 'Stop', { last_assistant_message: 'x', cli_source: 'codex' }); await say(s, suggestion('codex')); }, has('codex'), 1500);
await step('a Claude card again', (s) => hook(s, 'UserPromptSubmit', { prompt: 'p' }), () => false, 300);
// ---- the input box
const label = (s, t) => t.replaceAll(/queue-img-\d+-[a-z0-9]+/g, 'queue-img').replaceAll(s.home, '<home>');
const take = (s, path = `/api/terminals/${s.term}/take-input`, o = {}) => send(s, path, o).then((r) => `${r.status} ${r.type} ${label(s, r.text)}`);
const boxed = async (s, text) => { s.out = ''; type(s, text); await tick(500); };
const clean = async (s) => { writeFileSync(join(s.dir, 'mode'), ''); type(s, '\x15'); await tick(250); type(s, '\r'); await tick(250); };
const taking = async (what, f) => { await Promise.all(sides.map(clean)); return both(what, async (s) => { await f(s); return [await take(s), await (async () => { await tick(300); return take(s); })()]; }); };
must('taken', String(await taking('some text', (s) => boxed(s, 'fix the queue'))).includes('"text":"fix the queue"'));
await taking('nothing', async () => {});
await taking('several rows', (s) => boxed(s, `${'word '.repeat(60)}${'x'.repeat(210)} and 你好，世界 end`));
await taking('pasted text', (s) => boxed(s, 'see [Pasted text #1 +3 lines] now'));
await taking('a hint', async (s) => { writeFileSync(join(s.dir, 'mode'), 'hint'); await draw(s); });
await taking('a dialog', async (s) => { await boxed(s, 'hidden'); writeFileSync(join(s.dir, 'mode'), 'dialog'); await draw(s); });
await taking('no box', async (s) => { writeFileSync(join(s.dir, 'mode'), 'none'); await draw(s); });
await taking('a box that stays full', async (s) => { writeFileSync(join(s.dir, 'mode'), 'stuck'); await boxed(s, 'stays here'); });
await taking('a send under way', async (s) => { await write(s, 'half a send'); await tick(200); });
await taking('a send that ended', async (s) => { await write(s, 'all of it'); await write(s, '\r'); await tick(300); });
await taking('keys are no send', async (s) => { await write(s, '\x1b[A'); await write(s, '\x7f'); await boxed(s, 'typed'); });
// images
const PNG = `data:image/png;base64,${Buffer.from('a small picture').toString('base64')}`;
const image = async (s) => JSON.parse((await send(s, '/api/queue-images', { images: [{ name: 'a.png', dataUrl: PNG }] })).text).paths[0];
must('an image', String(await taking('an image', async (s) => boxed(s, `look at ${await image(s)} please`))).includes('"dataUrl"'));
await taking('two images', async (s) => boxed(s, `${await image(s)} and ${await image(s)}`));
await taking('an image and the box after it', async (s) => { await boxed(s, await image(s)); });
await taking('an image someone else attached', (s) => boxed(s, 'this [Image #7] one'));
await taking('an image that is gone', async (s) => { const p = await image(s); await boxed(s, p); rmSync(p); });
await taking('a link to another file', async (s) => { const p = await image(s); rmSync(p); writeFileSync(join(s.home, 'own.png'), 'mine'); symlinkSync(join(s.home, 'own.png'), p); await boxed(s, p); await tick(50); s.link = p; });
for (const s of sides) if (s.link) unlinkSync(s.link);
await taking('a folder named so', async (s) => { const p = await image(s); rmSync(p); mkdirSync(p); await boxed(s, p); s.link = p; });
for (const s of sides) rmSync(s.link, { recursive: true });
await taking('a large image', async (s) => { const p = await image(s); writeFileSync(p, Buffer.alloc(6 * 1024 * 1024 + 1)); await boxed(s, p); });
await taking('an image just small enough', async (s) => { const p = await image(s); writeFileSync(p, Buffer.alloc(6 * 1024 * 1024)); await boxed(s, p); });
await taking('outside the folder', async (s) => { const p = await image(s); await boxed(s, `${dirname(p)}/../${p.split('/').slice(-2).join('/')}`); });
await taking('in a paste', async (s) => boxed(s, `\x1b[200~${await image(s)}\x1b[201~`));
await taking('before an Enter', async (s) => { await boxed(s, await image(s)); type(s, '\r'); await tick(200); await boxed(s, 'next [Image #9]'); });
await taking('sent by the queue', async (s) => { await write(s, `${await image(s)} `); await write(s, '\x1b\r'); await tick(200); });
// the route
for (const p of ['/api/terminals/term-none/take-input', '/api/terminals/%20/take-input']) await both(`take ${p}`, (s) => take(s, p));
for (const m of ['GET', 'PUT', 'DELETE']) await both(`${m} take`, async (s) => (await send(s, `/api/terminals/${s.term}/take-input`, {}, m)).status);
await Promise.all(sides.map(clean));
await both('two at once', async (s) => { await boxed(s, 'only once'); const r = await Promise.all([take(s), take(s)]); return r.map((x) => x.slice(0, 3)); });
await both('a take ends a suggestion', async (s) => { await clean(s); await stop(s); await tick(200); await say(s, suggestion('take me')); const before = await after(s, has('take me'), 5000); await boxed(s, 'abc'); const t = await take(s); return [before, t, marks(await card(s))]; });
await both('when the agent has left', async (s) => { await clean(s); await boxed(s, 'left behind'); s.out = ''; type(s, '\x04'); await tick(700); return take(s); });
await both('ended', async (s) => [(await ask(s, `/api/terminals/${s.term}`, { method: 'DELETE' })).status, await take(s)]);
for (const s of sides) s.ws.close();
agent.kill();
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
