// Keep-awake live on plain Node ($NODE) and on the front door ($RUST, switched), each with the fake caffeinate the
// script put first on PATH: the answers, the saved setting and the holder process compared. Run through keepawake-live.sh.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
const { NODE, RUST, NODE_DATA, RUST_DATA, HOLD_LOG } = process.env;
const sides = [{ name: 'node', base: NODE, data: NODE_DATA }, { name: 'rust', base: RUST, data: RUST_DATA }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = (s, path, method = 'GET', body, type = 'application/json') => new Promise((done, fail) => {
  const headers = body === undefined ? {} : { 'content-type': type, 'content-length': Buffer.byteLength(body) };
  const req = request(`${s.base}${path}`, { method, headers }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, body: Buffer.concat(parts).toString() })); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
let bad = 0, checks = 0;
const same = (what, [a, b]) => { checks++; const [x, y] = [a, b].map((v) => JSON.stringify(v)); if (process.env.SHOW) console.log(`${what}: ${x.slice(0, 300)}`); if (x !== y) { bad++; console.log(`DIFFER ${what}\n node ${x.slice(0, 600)}\n rust ${y.slice(0, 600)}`); } };
const both = async (what, f) => { const v = await Promise.all(sides.map(f)); same(what, v); return v; };
const must = (what, ok) => { checks++; if (!ok) { bad++; console.log(`NOT REACHED: ${what}`); } };
const until = async (what, test, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(100); } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// The fake holders each side started: [pid, tool, args with the watched pid named].
const holders = () => readFileSync(HOLD_LOG, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')).map(([pid, tool, ...args]) => ({ pid: Number(pid), tool, args: args.join(' ') }));
const mineOf = (s) => holders().filter((h) => h.args.endsWith(` ${s.pid}`));
const running = (s) => mineOf(s).filter((h) => alive(h.pid));
const state = (s) => ask(s, '/api/config/keep-awake').then((r) => [r.status, r.body]);
const post = (what, body, type) => both(what, (s) => ask(s, '/api/config/keep-awake', 'POST', body, type).then((r) => [r.status, r.body]));
const saved = (s) => { try { return JSON.parse(readFileSync(`${s.data}/server-config.json`, 'utf8')).keepAwake ?? 'none'; } catch (e) { return e.code; } };
const agent = spawn('sleep', ['300'], { stdio: 'ignore' });
const hook = (o) => both(`hook ${o.hook_event_name}`, (s) => ask(s, '/api/hooks', 'POST', JSON.stringify({ session_id: '0a1b2c3d-0000-4000-8000-000000000001', claude_pid: agent.pid, cwd: '/p/one', tty_path: '/dev/ttys91', cli_source: 'claude', transcript_path: '', hook_sent_at: Date.now(), ...o })).then((r) => r.status));
try {
  // Each server's pid, from the fake holder's -w argument once one holds; until then by port.
  for (const s of sides) s.pid = Number(String(await new Promise((d) => { const p = spawn('lsof', ['-ti', `tcp:${new URL(s.base).port}`, '-sTCP:LISTEN']); let o = ''; p.stdout.on('data', (c) => (o += c)); p.on('close', () => d(o.trim().split('\n')[0])); })));
  await both('first', state);
  same('nothing saved', sides.map(saved));
  for (const [what, body, type] of [['empty', '{}'], ['not a mode', '{"mode":"x"}'], ['both keys', '{"mode":"busy","enabled":true}'], ['extra key', '{"mode":"off","x":1}'], ['enabled as text', '{"enabled":"true"}'], ['a list', '[]'], ['not json', 'mode=busy', 'text/plain'], ['broken json', '{"mode":'], ['a number', '5'], ['no body', '']]) await post(`refused: ${what}`, body, type);
  same('still nothing saved', sides.map(saved));
  same('nothing holds', sides.map((s) => running(s).length));
  await post('always', '{"mode":"always"}');
  same('saved always', sides.map(saved));
  await until('both hold', () => sides.every((s) => running(s).length === 1));
  same('the holder', sides.map((s) => running(s).map((h) => [h.tool, h.args.replace(String(s.pid), '<pid>')])));
  await post('enabled on keeps always', '{"enabled":true}');
  await post('enabled off', '{"enabled":false}');
  await until('both let go', () => sides.every((s) => running(s).length === 0));
  await post('busy, nothing busy', '{"mode":"busy"}');
  same('busy holds nothing', sides.map((s) => running(s).length));
  await hook({ hook_event_name: 'SessionStart', source: 'startup' });
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  await until('a prompting card holds', () => sides.every((s) => running(s).length === 1));
  await both('busy and holding', state);
  await hook({ hook_event_name: 'Stop' });
  await until('a waiting card lets go', () => sides.every((s) => running(s).length === 0));
  await both('busy, let go', state);
  await post('always again', '{"mode":"always"}');
  await until('both hold again', () => sides.every((s) => running(s).length === 1));
  for (const s of sides) process.kill(running(s)[0].pid);
  await tick(500);
  await both('the holder stopped on its own', state);
  await post('off', '{"mode":"off"}');
  same('saved off', sides.map(saved));
  // The front door's own original read the same mode and was told each change: after off nothing holds at all.
  await until('every holder let go, the front door\'s original\'s too', () => holders().every((h) => !alive(h.pid)));
  must('the front door\'s original held too while always', holders().some((h) => !sides.some((s) => h.args.endsWith(` ${s.pid}`))));
  same('holders started', sides.map((s) => mineOf(s).length));
} catch (e) { bad++; console.log(`NOT REACHED: ${e.message}`); }
agent.kill();
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
