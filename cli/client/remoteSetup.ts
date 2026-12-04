/**
 * `aasc remote setup you@host` (Dec 5 2026): put the headless AASC server on a Linux machine and add it
 * here, from one command on this computer.
 *
 *   1 uploads scripts/install-remote.sh + install-server.sh (and --tarball with its checksum) to a
 *     0700 folder in the remote home, over `ssh` with BatchMode (key login, as `aasc add --ssh` needs)
 *   2 runs install-remote.sh there over `ssh -t`: preflight, download + SHA-256 check, the dashboard
 *     password (typed by you on the remote's prompt, never passed through here), the systemd service.
 *     Its output streams to this terminal; its last line `AASC-SETUP-OK <version> <port>` says it worked
 *   3 adds the server in SSH owner mode, the same path as `aasc add --ssh` (no pairing, no open port)
 *
 * Running it again upgrades the server or reports it is up to date, and keeps the server already added.
 * Every ssh is an argument array with `shell: false`; the remote commands' only variable parts are a
 * version and a file name, both checked against strict patterns.
 */
import { spawn as nodeSpawn } from 'child_process';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import { basename, dirname, join } from 'path';
import { addSsh, DEFAULT_SERVER_PORT } from './serverCommands.js';
import { parseSshTarget, SshError, type SshTarget } from './ssh.js';
import { flagString, parsePort, type ParsedArgs } from './args.js';
import { CliError, EXIT } from './exitCodes.js';
import type { Ctx } from './context.js';
import { cleanText } from './sanitize.js';

declare const __AASC_INSTALL_REMOTE_SH__: string | undefined;
declare const __AASC_INSTALL_SERVER_SH__: string | undefined;

/** Relative to the remote home (ssh runs commands there). Removed after each run. */
export const REMOTE_DIR = '.cache/aasc-setup';
const VERSION = /^\d+\.\d+\.\d+$/;
const TARBALL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.tgz$/;
const DONE = /AASC-SETUP-OK (\d+\.\d+\.\d+[^\s]*) (\d{1,5})/;
export const USAGE = 'Usage: aasc remote setup you@host[:port] [--name vps] [--release 2.10.95] [--tarball file.tgz]';

export interface Upload { name: string; data: Buffer | string }

/** What remote setup touches outside this process (fakes in tests). */
export interface RemoteSetupDeps {
  /** Run ssh with stdin = `input`; resolves with its exit code and stderr. */
  sshWithInput(args: string[], input: Buffer | string): Promise<{ code: number | null; stderr: string }>;
  /** Run ssh on this terminal (stdin/stderr inherited); each stdout chunk goes to onOut. */
  sshInteractive(args: string[], onOut: (chunk: string) => void): Promise<number | null>;
  readFile(path: string): Buffer;
  scripts(): { installRemote: string; installServer: string };
  /** Where the remote's output goes, as it arrives. */
  write(chunk: string): void;
  isTTY: boolean;
}

/** The two installer scripts: baked into the published bundle by pack-cli.mjs, read from the checkout otherwise. */
function bundledScripts(): { installRemote: string; installServer: string } {
  if (typeof __AASC_INSTALL_REMOTE_SH__ === 'string' && typeof __AASC_INSTALL_SERVER_SH__ === 'string') {
    return { installRemote: __AASC_INSTALL_REMOTE_SH__, installServer: __AASC_INSTALL_SERVER_SH__ };
  }
  // A checkout run (`tsx cli/client/bin.ts`): the scripts folder is two levels up from bin.ts.
  const scriptsDir = join(dirname(process.argv[1] ?? '.'), '..', '..', 'scripts');
  try {
    return {
      installRemote: readFileSync(join(scriptsDir, 'install-remote.sh'), 'utf8'),
      installServer: readFileSync(join(scriptsDir, 'install-server.sh'), 'utf8'),
    };
  } catch {
    throw new CliError(EXIT.USAGE, 'This aasc build carries no installer scripts. Use the published aasc package.');
  }
}

export function processRemoteDeps(): RemoteSetupDeps {
  return {
    sshWithInput: (args, input) => new Promise((resolve) => {
      const child = nodeSpawn('ssh', args, { shell: false, stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr?.on('data', (c: Buffer) => { if (stderr.length < 4096) stderr += c.toString(); });
      child.on('error', () => resolve({ code: null, stderr: 'ssh isn’t installed on this computer.' }));
      child.on('close', (code) => resolve({ code, stderr }));
      child.stdin?.on('error', () => undefined); // ssh may exit before reading it all; its exit code says why
      child.stdin?.end(input);
    }),
    sshInteractive: (args, onOut) => new Promise((resolve) => {
      const child = nodeSpawn('ssh', args, { shell: false, stdio: ['inherit', 'pipe', 'inherit'] });
      child.stdout?.on('data', (c: Buffer) => onOut(c.toString()));
      child.on('error', () => resolve(null));
      child.on('close', (code) => resolve(code));
    }),
    readFile: (path) => readFileSync(path),
    scripts: bundledScripts,
    write: (chunk) => { process.stdout.write(chunk); },
    isTTY: Boolean(process.stdin.isTTY),
  };
}

function portArgs(t: SshTarget): string[] {
  return t.port === null ? [] : ['-p', String(t.port)];
}

/** argv (after `ssh`) that writes stdin to REMOTE_DIR/<name>. */
export function uploadArgs(t: SshTarget, name: string): string[] {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new SshError('Invalid upload name.');
  return [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...portArgs(t), '--', t.destination,
    `umask 077 && mkdir -p ${REMOTE_DIR} && cat > ${REMOTE_DIR}/${name}`,
  ];
}

/** argv (after `ssh`) that runs the installer on a terminal and removes the uploads, whatever happens. */
export function runArgs(t: SshTarget, opts: { version?: string; tarballName?: string; tty: boolean }): string[] {
  const extra: string[] = [];
  if (opts.version !== undefined) {
    if (!VERSION.test(opts.version)) throw new CliError(EXIT.USAGE, '--release must look like 2.10.95.');
    extra.push('--version', opts.version);
  }
  if (opts.tarballName !== undefined) {
    if (!TARBALL_NAME.test(opts.tarballName)) throw new CliError(EXIT.USAGE, 'The --tarball file name must be letters, digits, . _ - and end in .tgz.');
    extra.push('--tarball', `${REMOTE_DIR}/${opts.tarballName}`);
  }
  const command = `bash ${REMOTE_DIR}/install-remote.sh${extra.map((a) => ` ${a}`).join('')}; rc=$?; rm -rf ${REMOTE_DIR}; exit $rc`;
  return [...(opts.tty ? ['-t'] : []), '-o', 'ConnectTimeout=10', ...portArgs(t), '--', t.destination, command];
}

/** The uploads for one run: both scripts, and a local tarball with a checksum file computed here. */
export function uploadsFor(deps: RemoteSetupDeps, tarballPath: string | undefined): { uploads: Upload[]; tarballName?: string } {
  const { installRemote, installServer } = deps.scripts();
  const uploads: Upload[] = [
    { name: 'install-remote.sh', data: installRemote },
    { name: 'install-server.sh', data: installServer },
  ];
  if (tarballPath === undefined) return { uploads };
  const name = basename(tarballPath);
  if (!TARBALL_NAME.test(name)) throw new CliError(EXIT.USAGE, 'The --tarball file name must be letters, digits, . _ - and end in .tgz.');
  let data: Buffer;
  try {
    data = deps.readFile(tarballPath);
  } catch {
    throw new CliError(EXIT.USAGE, `Can’t read ${cleanText(tarballPath).slice(0, 200)}.`);
  }
  const sha = createHash('sha256').update(data).digest('hex');
  uploads.push({ name, data }, { name: `${name}.sha256`, data: `${sha}  ${name}\n` });
  return { uploads, tarballName: name };
}

function sshFailure(t: SshTarget, stderr: string): SshError {
  const why = stderr.split('\n').map((l) => cleanText(l).trim()).filter(Boolean).at(-1)?.slice(0, 300);
  const keyHint = /Permission denied|publickey/i.test(stderr)
    ? ` Set up key login first: ssh-copy-id ${t.destination}` : '';
  return new SshError(`ssh ${t.destination} failed${why ? `: ${why}` : ''}.${keyHint}`);
}

export async function cmdRemote(ctx: Ctx, args: ParsedArgs, deps: RemoteSetupDeps = processRemoteDeps()): Promise<number> {
  const [sub, rawTarget] = args.positionals;
  if (sub !== 'setup' || !rawTarget) throw new CliError(EXIT.USAGE, USAGE);
  const target = parseSshTarget(rawTarget);
  if (!target) throw new CliError(EXIT.USAGE, 'Give user@host or user@host:port (letters, digits, . _ - only).');
  const version = flagString(args, 'release')?.replace(/^v/, '');
  if (version !== undefined && !VERSION.test(version)) throw new CliError(EXIT.USAGE, '--release must look like 2.10.95.');
  const wantedPort = flagString(args, 'port');
  if (wantedPort !== undefined) parsePort(wantedPort, DEFAULT_SERVER_PORT);

  const { uploads, tarballName } = uploadsFor(deps, flagString(args, 'tarball'));
  ctx.out(`→ ${target.destination}: uploading the installer${tarballName ? ` and ${tarballName}` : ''}`);
  for (const file of uploads) {
    const r = await deps.sshWithInput(uploadArgs(target, file.name), file.data);
    if (r.code !== 0) throw sshFailure(target, r.stderr);
  }

  if (!deps.isTTY) ctx.err('(No terminal here: if the server has no dashboard password yet, setup stops and says how to set one.)');
  let seen = '';
  let done: { version: string; port: number } | null = null;
  const code = await deps.sshInteractive(runArgs(target, { version, tarballName, tty: deps.isTTY }), (chunk) => {
    deps.write(chunk);
    seen = (seen + chunk).slice(-4096);
    const m = DONE.exec(seen);
    if (m) done = { version: m[1], port: Number(m[2]) };
  });
  if (code === null) throw new SshError('ssh isn’t installed on this computer.');
  const finished = done as { version: string; port: number } | null;
  if (code !== 0 || !finished) {
    throw new CliError(code === 255 ? EXIT.SSH : EXIT.USAGE,
      `Setup on ${target.destination} stopped (exit ${code}). Fix what the ✗ line above says, then run aasc remote setup ${rawTarget} again.`);
  }

  const existing = ctx.store.listServers().find((s) => s.mode === 'ssh' && s.sshTarget === rawTarget);
  if (existing) {
    ctx.out(`✓ aasc-server ${finished.version} on ${target.destination}, already added here as "${existing.name}".`);
    ctx.out(`  Next: aasc ls ${existing.name}  ·  aasc attach <session>  ·  aasc open ${existing.name}`);
    return EXIT.OK;
  }
  const port = wantedPort ?? String(finished.port);
  const added = await addSsh(ctx, { command: 'add', positionals: [], flags: { ...args.flags, port } }, rawTarget);
  if (added === EXIT.OK) {
    const name = ctx.store.listServers().find((s) => s.mode === 'ssh' && s.sshTarget === rawTarget)?.name ?? target.host;
    ctx.out(`  Next: aasc ls ${name}  ·  aasc attach <session>  ·  aasc open ${name}`);
  }
  return added;
}
