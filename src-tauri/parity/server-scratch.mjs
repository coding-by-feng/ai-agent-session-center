// Starts the Node server from its TypeScript source on a scratch HOME, data folder and hook queue, on
// $PORT (default 3999), and keeps it up until SIGTERM/SIGINT; the scratch folder is removed on exit.
// Never touches the real sessions.db, settings or hook queue. Run: node --import tsx src-tauri/parity/server-scratch.mjs
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const scratch = mkdtempSync(join(process.env.SCRATCH_DIR ?? tmpdir(), 'aasc-parity-'));
for (const dir of ['home', 'data', 'queue', 'bin']) mkdirSync(join(scratch, dir), { recursive: true });
// The server must never see this Mac's real processes (its 20 s scan would turn every running claude
// into a card): ps, pgrep and lsof print nothing here.
for (const tool of ['ps', 'pgrep', 'lsof']) {
  writeFileSync(join(scratch, 'bin', tool), tool === 'ps' ? '#!/bin/sh\necho "  PID  PPID TTY      ARGS"\n' : '#!/bin/sh\nexit 1\n');
  chmodSync(join(scratch, 'bin', tool), 0o755);
}
// Nor the real Claude CLI: a `claude -p` (summaries) gets a canned answer after PARITY_CLAUDE_DELAY s.
writeFileSync(join(scratch, 'bin', 'claude'), '#!/bin/sh\ncat >/dev/null\nsleep "${PARITY_CLAUDE_DELAY:-1}"\nprintf \'Here is the day:\\n- Worked on the parity check\\n2) Wrote the stub\\n\'\n');
chmodSync(join(scratch, 'bin', 'claude'), 0o755);
process.env.PATH = `${join(scratch, 'bin')}:${process.env.PATH}`;
// resolveCli asks `$SHELL -lc 'command -v claude'`, and a login profile (path_helper) can put the
// real CLI ahead of the stub: that one lookup runs without a profile; anything else gets zsh.
writeFileSync(join(scratch, 'bin', 'login-shell'), '#!/bin/sh\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/zsh "$@"\n');
chmodSync(join(scratch, 'bin', 'login-shell'), 0o755);
process.env.SHELL = join(scratch, 'bin', 'login-shell');
Object.assign(process.env, { HOME: join(scratch, 'home'), APP_USER_DATA: join(scratch, 'data'), AASC_TEST_QUEUE_DIR: join(scratch, 'queue'), AASC_NO_PORT_KILL: '1', TZ: 'UTC' });
for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SSE_PORT', 'AASC_DATA_DIR']) delete process.env[key];
const root = resolve(import.meta.dirname, '../..');
const { startServer, shutdownServer } = await import(join(root, 'server/index.ts'));
const port = await startServer(Number(process.env.PORT ?? 3999), { appInfo: { version: 'parity', lite: true } });
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
process.stdout.write(`[parity] server on ${port}, scratch ${scratch}\n`);
const stop = async () => { try { await shutdownServer?.(); } finally { rmSync(scratch, { recursive: true, force: true }); process.exit(0); } };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
