// Random remote launches: Node's createTerminal on a fake PTY and a fake clock against server/src/ssh.rs
// (examples/ssh_replay): what it spawns, and every line it types, when. No ssh ever runs.
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [bin, cases = '4000', seed = '1'] = process.argv.slice(2);
const fake = `${process.env.APP_USER_DATA}/pty-mock.mts`;
writeFileSync(fake, 'const spawn = (...a) => globalThis.__spawn(...a);\nexport default { spawn };\nexport { spawn };\n');
let mocked = 0;
registerHooks({ resolve(spec, ctx, next) { if (spec === 'node-pty') { mocked++; return { url: pathToFileURL(fake).href, shortCircuit: true }; } return next(spec, ctx); } });
const { createTerminal } = await import(pathToFileURL('server/sshManager.ts').href);
if (!mocked) throw new Error('node-pty was not replaced');
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(list: readonly T[]): T => list[rnd(list.length)];
const some = <T,>(p: number, f: () => T): T | undefined => (rnd(100) < p ? f() : undefined);
const PIECES = ["me@box's password: ", 'Password: ', 'PASSWORD:', 'pass', 'word: ', '[sudo] password for me: ', 'Permission denied, please try again.\r\n', 'Last login: Tue\r\n', 'LAST LOGIN', 'last ', 'login',
  'box$ ', 'box % ', '\u001b[32mbox\u001b[0m# ', '> ', 'x>', '\r\n', '\n', '\r', '  ', ' ', ' ', 'Welcome to the box\r\n', '50% off\r\n', '\u001b]0;title\u0007', '\u001b]0;half', '\u001b\\', '\u001b[', '1m', 'x'.repeat(199), 'y'.repeat(4000), '密码: ', '😀', '$', '\u001b[2J', '$ \u001b[K', '#​', '﻿'];
const chunk = (): string => { let s = ''; for (let n = 1 + rnd(3); n > 0; n--) s += pick(PIECES); return s; };
const flush = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise<void>((ok) => setImmediate(ok)); };
Math.random = () => 0.5;
mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 });
const want: string[] = [], inputs: string[] = [];
const seen = { password: 0, twice: 0, third: 0, prompt: 0, fallback: 0, tmux: 0, attach: 0, blank: 0, key: 0, port: 0 };
for (let i = 0; i < Number(cases); i++) {
  const chunks = Array.from({ length: rnd(9) }, () => ({ after: pick([0, 1, 10, 49, 50, 51, 90, 100, 101, 400, 3000, 9000, 9949, 29000]), data: chunk() }));
  const config = JSON.parse(JSON.stringify({
    host: pick(['box', 'h.example', '10.9.8.7', 'fe80::1234']), port: pick([undefined, 22, 2222, 1]), username: pick(['me', 'a.b-c_d']), authMethod: pick(['key', 'password', undefined]),
    privateKeyPath: some(40, () => pick(['~/.ssh/id', '/k/id', 'rel', '', '~'])), password: some(50, () => pick(['s3cret', '', "p'w\"d"])),
    workingDir: pick(['~', '/w/a b', "/w/it's", '~/p', '/w/密', undefined]), command: rnd(10) ? pick(['claude', 'claude', 'claude --permission-mode plan', 'codex', 'codex --yolo', '/x/codex', 'CODEX', 'opencode', 'agy', 'bash -l', 'claude --effort low', 'codex -m gpt-6']) : '', apiKey: some(35, () => pick(['sk-1', "k'ey", '', '密'])), tmuxSession: some(15, () => pick(['dev', 'a.b-c_1'])), useTmux: some(30, () => true),
    sessionTitle: pick(['Alpha', "it's", 'a b', '$(x)', '标题']), model: some(40, () => pick(['opus', 'claude-sonnet-5-5'])), effortLevel: some(40, () => pick(['low', 'max', 'minimal'])), hookLevel: some(20, () => 'lite'),
  }));
  const start = Date.now();
  const data: ((d: string) => void)[] = [], exit: ((e: object) => void)[] = [], typed: [number, string][] = [];
  let spawned: any = null;
  const on = (list: any[]) => (f: any) => { list.push(f); return { dispose: () => { const at = list.indexOf(f); if (at >= 0) list.splice(at, 1); } }; };
  (globalThis as any).__spawn = (shell: string, args: string[], o: any) => { spawned = { shell, args, cwd: o.cwd, level: o.env.AASC_HOOK_LEVEL ?? null, id: o.env.AGENT_MANAGER_TERMINAL_ID, token: o.env.AASC_MCP_TOKEN ?? null }; return { pid: 1, onData: on(data), onExit: on(exit), write: (d: string) => typed.push([Date.now() - start, d]), kill() {}, resize() {} }; };
  const id = await createTerminal({ ...config, autoConfirmTrust: false }, null);
  await flush();
  // The clock stops at every moment something can be due, so a line typed there is stamped with it.
  const stops = new Set([10_000, 30_000]);
  const advance = async (ms: number): Promise<void> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const now = Date.now();
      mock.timers.tick(Math.min(end - now, ...[...stops].map((s) => start + s - now).filter((d) => d > 0)));
      await flush();
    }
  };
  for (const c of chunks) { await advance(c.after); const t = Date.now() - start; stops.add(t + 50).add(t + 100); for (const f of [...data]) f(c.data); await flush(); }
  await advance(11_000);
  want.push(JSON.stringify({ shell: spawned.shell, args: spawned.args, cwd: spawned.cwd, level: spawned.level, token: spawned.token, typed }));
  inputs.push(JSON.stringify({ config, chunks, id, now: start }));
  const pw = typed.filter(([, d]) => config.password && d === `${config.password}\r`).length;
  if (pw) seen.password++; if (pw > 1) seen.twice++; if (pw > 1 && chunks.filter((c) => /password/i.test(c.data)).length > 2) seen.third++;
  const line = typed.find(([, d]) => /AGENT_MANAGER|tmux attach/.test(d)); if (line) { if (line[0] === 10_000) seen.fallback++; else seen.prompt++; if (/new-session/.test(line[1])) seen.tmux++; if (/attach/.test(line[1])) seen.attach++; } else seen.blank++;
  if (spawned.args.includes('-i')) seen.key++; if (spawned.args.includes('-p')) seen.port++;
  for (const f of [...exit]) f({ exitCode: 0 });
  mock.timers.tick(60_000); await flush();
}
const run = spawnSync(bin, { input: inputs.join('\n'), maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
const got = run.stdout.split('\n').filter(Boolean);
let same = 0, shown = 0;
want.forEach((w, i) => { if (w === got[i]) same++; else if (shown++ < 3) process.stdout.write(`case ${inputs[i]}\n node ${w}\n rust ${got[i]}\n`); });
for (const [k, n] of Object.entries(seen)) if (!n) process.stdout.write(`NEVER REACHED: ${k}\n`);
process.stdout.write(`${same}/${want.length} cases match (${Object.entries(seen).map(([k, n]) => `${k} ${n}`).join(', ')})\n`);
process.exit(same === want.length ? 0 : 1);
