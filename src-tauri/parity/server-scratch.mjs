// Starts the Node server from its TypeScript source on a scratch HOME, data folder and hook queue, on
// $PORT (default 3999), and keeps it up until SIGTERM/SIGINT; the scratch folder is removed on exit.
// Never touches the real sessions.db, settings or hook queue. Run: node --import tsx src-tauri/parity/server-scratch.mjs
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const scratch = mkdtempSync(join(process.env.SCRATCH_DIR ?? tmpdir(), 'aasc-parity-'));
for (const dir of ['home', 'data', 'queue']) mkdirSync(join(scratch, dir), { recursive: true });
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
