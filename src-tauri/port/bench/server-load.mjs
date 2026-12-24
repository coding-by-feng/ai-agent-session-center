// server-load.mjs — a busy-day workload for profiling the AASC Node server (docs/plans/lite-plus.md, P2).
//
// Runs the server in-process from its TypeScript source on a scratch HOME, data folder and hook queue,
// then for LOAD_SECONDS: replays this Mac's real hook lines (read-only copy, new session ids, no
// terminal or pid claims) into the scratch queue as SESSIONS parallel sessions, streams a terminal's
// output to WS_CLIENTS dashboards, and rewrites plan-usage snapshots. Never touches the real queue,
// ~/.claude or sessions.db.
//   node --import tsx src-tauri/port/bench/server-load.mjs   (or under `rust-anything profile`)
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const LOAD_SECONDS = Number(process.env.LOAD_SECONDS ?? 45);
const SESSIONS = Number(process.env.SESSIONS ?? 24);
const WS_CLIENTS = Number(process.env.WS_CLIENTS ?? 3);
const PORT = Number(process.env.PORT ?? 3999);
const REAL_QUEUE = '/tmp/claude-session-center';

const scratch = mkdtempSync(join(process.env.BENCH_DIR ?? tmpdir(), 'aasc-load-'));
const queueDir = join(scratch, 'queue');
for (const dir of ['home', 'data', 'queue', 'work']) mkdirSync(join(scratch, dir), { recursive: true });
Object.assign(process.env, {
  HOME: join(scratch, 'home'),
  APP_USER_DATA: join(scratch, 'data'),
  AASC_TEST_QUEUE_DIR: queueDir,
  AASC_NO_PORT_KILL: '1',
  PORT: String(PORT),
});
for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SSE_PORT']) delete process.env[key];

const root = resolve(import.meta.dirname, '../../..');
const startedAt = process.memoryUsage().rss;
const { startServer, shutdownServer } = await import(join(root, 'server/index.ts'));
console.log(`[bench] rss before the server module: ${Math.round(startedAt / 1048576)} MB`);
const { WebSocket } = await import('ws');

const mem = (label) => {
  const m = process.memoryUsage();
  const mb = (n) => Math.round(n / 1048576);
  console.log(`[bench] memory ${label}: rss ${mb(m.rss)} MB, heap used ${mb(m.heapUsed)} MB, external ${mb(m.external)} MB, array buffers ${mb(m.arrayBuffers)} MB`);
};
mem('before import done');
const port = await startServer(PORT, { appInfo: { version: 'bench', lite: true } });
mem('after start');
const base = `http://localhost:${port}`;
console.log(`[bench] server on ${port}, scratch ${scratch}`);

// Real hook lines, re-keyed: each becomes SESSIONS sessions with their own ids, claiming no terminal or pid.
const realLines = readFileSync(join(REAL_QUEUE, 'queue.jsonl'), 'utf8').split('\n').flatMap((line) => {
  try { return [JSON.parse(line)]; } catch { return []; }
});
const rekey = (event, n, round) => JSON.stringify({
  ...event,
  session_id: `${event.session_id}-bench${n}-${round}`,
  tty_path: null,
  agent_terminal_id: null,
  claude_pid: null,
  hook_sent_at: Date.now(),
});
console.log(`[bench] ${realLines.length} real hook lines, ${SESSIONS} sessions`);

const sockets = Array.from({ length: WS_CLIENTS }, () => new WebSocket(`ws://localhost:${port}`));
let wsMessages = 0;
await Promise.all(sockets.map((ws) => new Promise((ok, fail) => { ws.once('open', ok); ws.once('error', fail); })));
for (const ws of sockets) ws.on('message', () => { wsMessages += 1; });

const term = await fetch(`${base}/api/terminals`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ command: 'seq 1 5000000', workingDir: join(scratch, 'work'), sessionTitle: 'bench output' }),
}).then((r) => r.json());
const terminalId = term.terminalId;
for (const ws of sockets) ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId }));
console.log(`[bench] terminal ${terminalId}`);

const usageSrc = join(REAL_QUEUE, 'usage');
const usageDst = join(queueDir, 'usage');
if (existsSync(usageSrc)) cpSync(usageSrc, usageDst, { recursive: true });

const queueFile = join(queueDir, 'queue.jsonl');
let cursor = 0;
let round = 0;
let written = 0;
const end = Date.now() + LOAD_SECONDS * 1000;
while (Date.now() < end) {
  const batch = [];
  for (let i = 0; i < 40 && realLines.length; i += 1) {
    const event = realLines[cursor % realLines.length];
    cursor += 1;
    if (cursor % realLines.length === 0) round += 1;
    for (let n = 0; n < SESSIONS; n += 1) batch.push(rekey(event, n, round));
  }
  appendFileSync(queueFile, `${batch.join('\n')}\n`);
  written += batch.length;
  if (existsSync(usageDst) && cursor % 200 < 40) {
    for (const name of readdirSync(usageDst)) {
      const path = join(usageDst, name);
      try { writeFileSync(path, readFileSync(path, 'utf8').replace(/"ts":\s*\d+/, `"ts":${Math.floor(Date.now() / 1000)}`)); } catch { /* a folder */ }
    }
  }
  await new Promise((ok) => setTimeout(ok, 250));
}

mem('after load');
const sessions = await fetch(`${base}/api/sessions`).then((r) => r.json()).catch(() => null);
const count = Array.isArray(sessions) ? sessions.length : Object.keys(sessions?.sessions ?? sessions ?? {}).length;
console.log(`[bench] wrote ${written} hook lines, ${wsMessages} ws messages, ${count} sessions`);
await fetch(`${base}/api/terminals/${terminalId}`, { method: 'DELETE' }).catch(() => {});
for (const ws of sockets) ws.close();
await shutdownServer();
process.exit(0);
