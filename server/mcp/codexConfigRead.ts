// codexConfigRead.ts — the Codex config that applies in a folder, as Codex itself resolves it: `codex app-server`'s
// `config/read`, asked for the folder and its layers. No model is called and nothing is written. Null on any failure
// (no Codex, a timeout, a config that does not parse): the caller refuses then (codexMode.ts).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import log from '../logger.js';
import { normalizeCodexConfig, projectFoldersOf, type CodexConfig } from './codexMode.js';

export const CODEX_CONFIG_TIMEOUT_MS = 8_000;

function startAppServer(): ChildProcessWithoutNullStreams {
  if (process.platform === 'win32') return spawn('codex app-server', [], { shell: true, stdio: 'pipe' });
  // A login shell, as codexModelCatalog.ts: a packaged app's PATH has no user-installed CLI.
  return spawn(process.env.SHELL || '/bin/sh', ['-lc', 'exec codex app-server'], { stdio: 'pipe' });
}

function parse(line: string): { id?: unknown; error?: unknown; result?: unknown } | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null; // a login shell's banner
  }
}

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** Does a project's .codex hold rules or hooks? One that cannot be looked at counts as if it did. */
async function holdsCode(dot: string): Promise<boolean> {
  const rules = await readdir(join(dot, 'rules')).then((n) => n.length > 0, (err) => !missing(err));
  return rules || stat(join(dot, 'hooks.json')).then(() => true, (err) => !missing(err));
}

async function withProjectFiles(result: unknown): Promise<CodexConfig | null> {
  const config = normalizeCodexConfig(result);
  if (config === null || config.projectCode === true) return config;
  const code = await Promise.all(projectFoldersOf(result).map(holdsCode));
  return { ...config, projectCode: code.includes(true) };
}

/** The effective config in `folder`, or null when it cannot be determined. */
export function readCodexConfig(
  folder: string,
  start: () => ChildProcessWithoutNullStreams = startAppServer,
  timeoutMs: number = CODEX_CONFIG_TIMEOUT_MS,
): Promise<CodexConfig | null> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = start();
    } catch {
      resolve(null);
      return;
    }
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    let asked = false;
    let answered = false;
    const finish = (config: CodexConfig | null, why?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.kill('SIGKILL');
      if (config === null) log.warn('mcp', `Reading the Codex config for a central failed: ${why ?? 'its mode cannot be determined'}`);
      resolve(config);
    };
    const timer = setTimeout(() => finish(null, 'timed out'), timeoutMs);
    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    child.stderr.resume();
    child.stdin.on('error', () => finish(null, 'its input closed'));
    child.on('error', () => finish(null, 'it did not start'));
    child.on('exit', () => finish(null, 'it ended early'));
    lines.on('line', (line) => {
      const message = parse(line);
      if (message === null || (message.id !== 1 && message.id !== 2)) return;
      if (message.error !== undefined) return finish(null, 'Codex refused the config');
      if (message.id === 2) {
        if (answered) return;
        answered = true;
        withProjectFiles(message.result).then((config) => finish(config), () => finish(null));
        return;
      }
      if (asked) return;
      asked = true;
      send({ method: 'initialized', params: {} });
      send({ method: 'config/read', id: 2, params: { includeLayers: true, cwd: folder } });
    });
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'ai_agent_session_center', title: 'AI Agent Session Center', version: '1.0.0' } } });
  });
}
