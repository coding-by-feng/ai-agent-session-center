// test/mcp/makeGlobalCentral.e2e.test.ts — Make Global Central with nothing of AASC's faked: its routes, its session
// store, real PTYs running a real shell, and the real /mcp endpoint. Only the agent is a stand-in: a script named
// `claude` / `codex` that resumes a conversation file or fails as the real ones do, connects to the MCP server its
// command line names with the token its environment holds, and writes down what it found.
//
// It proves what the route tests cannot: the shell really types and runs the line, the token really opens /mcp with
// Global reach, the one before it stops working, and a killed agent leaves its shell and no blank session.
//
// It can reach no real agent: HOME, CODEX_HOME and PATH are scratch, `findClaudeProcess` is a stub, and process.kill
// throws for any process this test did not start.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import { buildRespawnBody } from '../../src/lib/pinnedRespawn.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
vi.mock('../../server/sessionStore.js', async () => ({
  ...(await vi.importActual<typeof import('../../server/sessionStore.js')>('../../server/sessionStore.js')),
  findClaudeProcess: vi.fn(() => null),
}));

/** One start of the stand-in agent. */
interface Run {
  pid: number;
  terminal: string;
  args: string[];
  resumed: string | null;
  token: string | null;
  mcp: { status: number; tools: number; scope: string } | null;
}

const AGENT = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), cli = path.basename(process.argv[1]);
if (args.includes('--help') || args.includes('--version')) { console.log(cli + ' 9.9.9 --no-daemon --no-alt-screen'); process.exit(0); }
const at = args.indexOf(cli === 'codex' ? 'resume' : '--resume');
const resumed = at === -1 ? null : args.slice(at + 1).find((a) => !a.startsWith('-')) ?? null;
const files = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : [];
const store = cli === 'codex' ? process.env.CODEX_HOME + '/sessions' : process.env.HOME + '/.claude/projects/' + process.cwd().replace(/[^a-zA-Z0-9]/g, '-');
const note = (run) => fs.appendFileSync(process.env.STANDIN_RUNS, JSON.stringify({ pid: process.pid, terminal: process.env.AGENT_MANAGER_TERMINAL_ID, args, resumed, token: process.env.AASC_MCP_TOKEN ?? null, mcp: null, ...run }) + '\\n');
if (resumed && !files(store).some((f) => f.endsWith(resumed + '.jsonl'))) { note({ resumed: 'missing' }); console.log('No conversation found'); process.exit(1); }
const url = (args.join(' ').match(/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp/) ?? [])[0];
const token = process.env.AASC_MCP_TOKEN;
let session;
async function rpc(method, params, id) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(id ? { id } : {}) }) });
  session = res.headers.get('mcp-session-id') ?? session;
  const text = await res.text();
  const json = text.split('\\n').find((l) => l.startsWith('data: {'))?.slice(6) ?? text;
  return { status: res.status, body: json ? JSON.parse(json) : null };
}
(async () => {
  if (!url || !token) return note({});
  const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: cli, version: '9' } }, 1);
  await rpc('notifications/initialized', {});
  const tools = await rpc('tools/list', {}, 2);
  const scope = await rpc('tools/call', { name: 'scope_get', arguments: {} }, 3);
  note({ mcp: { status: hello.status, tools: tools.body.result.tools.length, scope: JSON.stringify(scope.body.result ?? scope.body) } });
})().catch((e) => note({ mcp: { status: -1, tools: 0, scope: String(e) } }));
setInterval(() => {}, 1000);
`;

// Only what this test started: a process with this one among its ancestors.
const isOurs = (pid: number): boolean => {
  for (let at = Math.abs(pid), hops = 0; at > 1 && hops < 12; hops += 1) {
    if (at === process.pid) return at !== Math.abs(pid);
    try {
      at = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(at)], { encoding: 'utf8' }).trim());
    } catch {
      return false;
    }
  }
  return false;
};
const realKill = process.kill.bind(process);
const refusedKills: number[] = [];
const killGuard = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
  if (signal === 0 || isOurs(pid)) return realKill(pid, signal as NodeJS.Signals);
  const gone = Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
  try { realKill(Math.abs(pid), 0); } catch { throw gone; }
  refusedKills.push(pid);
  throw new Error(`makeGlobalCentral.e2e must never signal a process it did not start (pid ${pid})`);
}) as typeof process.kill);

const saved: Record<string, string | undefined> = {};
let home = '';
let base = '';
let server: Server;
let store: typeof import('../../server/sessionStore.js');
let ssh: typeof import('../../server/sshManager.js');
let registry: typeof import('../../server/mcp/centrals.js');

const alive = (pid: number): boolean => { try { realKill(pid, 0); return true; } catch { return false; } };
const runs = (): Run[] => existsSync(join(home, 'runs.jsonl'))
  ? readFileSync(join(home, 'runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Run)
  : [];
/** The `count`-th run, once it wrote itself down. */
const nthRun = (count: number): Promise<Run> => vi.waitFor(() => {
  const all = runs();
  if (all.length < count) throw new Error(`Only ${all.length} of ${count} runs`);
  return all[count - 1];
}, { timeout: 15_000, interval: 50 });

async function call(method: string, path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const mcpStatus = async (token: string): Promise<number> => (await fetch(`${base}/mcp`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
})).status;

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'aasc e2e ')));
  const set: Record<string, string> = {
    HOME: home, CODEX_HOME: join(home, '.codex'), ZDOTDIR: home, SHELL: '/bin/zsh', STANDIN_RUNS: join(home, 'runs.jsonl'),
    PATH: `${join(home, 'bin')}:${process.env.PATH}`, APP_USER_DATA: join(home, 'data'),
  };
  for (const [key, value] of Object.entries(set)) { saved[key] = process.env[key]; process.env[key] = value; }
  mkdirSync(join(home, 'bin'), { recursive: true });
  mkdirSync(join(home, 'data'), { recursive: true });
  for (const cli of ['claude', 'codex']) {
    writeFileSync(join(home, 'bin', cli), AGENT);
    chmodSync(join(home, 'bin', cli), 0o755);
  }
  // After /etc/zprofile has reordered PATH: the stand-ins come first, whatever is installed here.
  for (const rc of ['.zshrc', '.zprofile', '.zlogin']) writeFileSync(join(home, rc), `export PATH='${join(home, 'bin')}':$PATH\nPS1='$ '\n`);
  for (const cli of ['claude', 'codex']) {
    expect(execFileSync('/bin/zsh', ['-lic', `command -v ${cli}`], { encoding: 'utf8' }).trim()).toBe(join(home, 'bin', cli));
  }

  store = await import('../../server/sessionStore.js');
  ssh = await import('../../server/sshManager.js');
  registry = await import('../../server/mcp/centrals.js');
  const { default: apiRouter } = await import('../../server/apiRouter.js');
  const { createMcpRouter, mcpErrorHandler, centralClient } = await import('../../server/mcp/index.js');
  const { createEventHub } = await import('../../server/mcp/events.js');
  const { setMcpPort } = await import('../../server/mcp/runtime.js');
  const { watchCentralLifecycle } = await import('../../server/mcp/lifecycle.js');
  watchCentralLifecycle(registry.centrals, () => () => undefined, ssh.onTerminalExit);
  const app = express();
  app.use(express.json());
  app.use('/mcp', createMcpRouter({
    registry: registry.centrals, client: centralClient, sessions: () => Object.values(store.getAllSessions()), rooms: () => [],
    events: createEventHub(() => () => undefined),
  }), mcpErrorHandler);
  app.use('/api', apiRouter);
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
  setMcpPort(port);
}, 30_000);

afterAll(async () => {
  for (const t of ssh.getTerminals()) await ssh.closeTerminalAndWait(t.terminalId);
  for (const run of runs()) if (alive(run.pid) && isOurs(run.pid)) realKill(run.pid, 'SIGKILL');
  killGuard.mockRestore();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  rmSync(home, { recursive: true, force: true });
}, 30_000);

const BEGAN = new Date(2026, 11, 31, 9, 30);
const ms = BEGAN.getTime().toString(16).padStart(12, '0');

// The line is typed into a real login zsh, whose start files put the stand-ins first on PATH.
describe.skipIf(!existsSync('/bin/zsh')).each([
  { cli: 'claude', id: 'aaaaaaaa-2222-4333-8444-000000000001' },
  { cli: 'codex', id: `${ms.slice(0, 8)}-${ms.slice(8)}-7c91-a7c4-9e38e8680001` },
])('$cli, for real', ({ cli, id }) => {
  it('becomes a working Global central, and stays one through a restart, a kill and an AASC restart', async () => {
    const dir = join(home, 'Application Support', cli);
    mkdirSync(dir, { recursive: true });
    const saves = cli === 'codex' ? join(home, '.codex/sessions/2026/12/31') : join(home, '.claude/projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
    const conversation = join(saves, cli === 'codex' ? `rollout-2026-12-31T09-30-00-${id}.jsonl` : `${id}.jsonl`);
    const first = runs().length;
    const report = (run: Run, event: string, extra: Record<string, unknown> = {}) => store.handleEvent({
      session_id: id, hook_event_name: event, agent_terminal_id: run.terminal, cwd: dir, claude_pid: run.pid,
      tty_path: '/dev/ttys099', startup_command: [cli, ...run.args].join(' '), ...(cli === 'codex' ? { cli_source: 'codex' } : {}), ...extra,
    } as never);
    const card = (): Session => store.getSession(id)!;
    const reachesEverything = (run: Run): void => {
      expect(run.mcp?.status).toBe(200);
      expect(run.mcp!.tools).toBeGreaterThan(20);
      expect(run.mcp!.scope).toMatch(/every session on this Mac/i);
      expect(run.resumed).toBe(id);
      expect(run.args.join(' ')).not.toContain(run.token!);
    };

    // A plain session with a conversation.
    await call('POST', '/terminals', { host: 'localhost', workingDir: dir, command: cli, sessionTitle: `Real ${cli}`, forceNew: true, pinned: true });
    const plain = await nthRun(first + 1);
    mkdirSync(saves, { recursive: true });
    writeFileSync(conversation, '{"type":"user"}\n');
    report(plain, 'SessionStart');
    report(plain, 'UserPromptSubmit', { prompt: 'hello', prompt_id: 'p1' });
    report(plain, 'Stop');
    expect(card().central).toBeUndefined();
    // Its own seat, if it has one, does not reach what a Global one does: the check below can tell them apart.
    expect(plain.mcp?.scope ?? '').not.toMatch(/every session on this Mac/i);

    // Made a Global central.
    const made = await call('POST', `/sessions/${id}/make-global-central`, { confirm: true });
    expect(made.json).toMatchObject({ ok: true });
    const promoted = await nthRun(first + 2);
    reachesEverything(promoted);
    expect(alive(plain.pid)).toBe(false);
    if (plain.token) expect(await mcpStatus(plain.token)).toBe(401);
    report(promoted, 'SessionStart', { source: 'resume' });
    const marker = card().central!;
    expect(marker).toMatchObject({ kind: 'global', name: `Real ${cli}` });
    expect(card()).toMatchObject({ terminalId: promoted.terminal, pinned: true, title: `Real ${cli}` });
    expect(card().promptHistory.map((p) => p.text)).toEqual(['hello']);

    // Restarted from the toolbar.
    expect((await call('POST', `/sessions/${id}/restart-terminal`, { confirm: true })).status).toBe(200);
    const restarted = await nthRun(first + 3);
    reachesEverything(restarted);
    expect(restarted.token).not.toBe(promoted.token);
    expect(await mcpStatus(promoted.token!)).toBe(401);
    report(restarted, 'SessionStart', { source: 'resume' });
    expect(card().central).toEqual(marker);

    // Killed from outside, as on Jan 2: its shell stays, and starts no blank session.
    process.kill(restarted.pid, 'SIGKILL');
    await vi.waitFor(() => expect(alive(restarted.pid)).toBe(false), { timeout: 5_000 });
    await new Promise((r) => setTimeout(r, 700));
    expect(runs()).toHaveLength(first + 3);
    report(restarted, 'SessionEnd', { reason: 'other' });
    expect(ssh.getTerminals().some((t) => t.terminalId === restarted.terminal)).toBe(true);
    await call('POST', '/terminals', buildRespawnBody(card()));
    const respawned = await nthRun(first + 4);
    reachesEverything(respawned);
    report(respawned, 'SessionStart', { source: 'resume' });
    expect(card()).toMatchObject({ central: marker, terminalId: respawned.terminal, pinned: true });
    expect(store.getSession(respawned.terminal)?.sessionId ?? id).toBe(id);
    // The shell the dead agent left is nobody's now.
    await vi.waitFor(() => expect(ssh.getTerminals().map((t) => t.terminalId)).not.toContain(restarted.terminal), { timeout: 5_000 });

    // AASC quits: every terminal and every token goes. Its next start restores the card it saved.
    const body = buildRespawnBody(card());
    for (const t of ssh.getTerminals()) await ssh.closeTerminalAndWait(t.terminalId);
    registry.centrals.revoke(marker.centralId);
    report(respawned, 'SessionEnd', { reason: 'other' });
    await call('POST', '/terminals', body);
    const restored = await nthRun(first + 5);
    reachesEverything(restored);
    report(restored, 'SessionStart', { source: 'resume' });
    expect(card()).toMatchObject({ central: marker, terminalId: restored.terminal });
    expect(await mcpStatus(respawned.token!)).toBe(401);
    expect(runs().slice(first).some((r) => r.resumed === 'missing')).toBe(false);
    expect(refusedKills).toEqual([]);
  }, 55_000);
});
