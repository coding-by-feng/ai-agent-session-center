// test/installRemote.test.ts — scripts/install-remote.sh (Dec 5 2026) on stand-ins for a Linux box.
//
// Every run gets its own HOME and a PATH whose first folder holds fake uname (Linux x86_64), curl (serves
// files from a fixture folder, logs each URL; never the network), systemctl and node (reports Node 22,
// runs the real one otherwise). The "server" is a tiny tarball whose aasc-server logs what it was asked
// to do. Runs are detached, so they have no terminal, like ssh without -t.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readlinkSync } from 'fs';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { spawnSync, execFileSync } from 'child_process';
import { createHash } from 'crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'install-remote.sh');
const NAME = 'ai-agent-session-center';
const REPO = 'coding-by-feng/ai-agent-session-center';

let work: string;
let home: string;
let bin: string;
let served: string;

function exe(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A release tarball stand-in in the served folder (+ .sha256), the way GitHub would serve it. */
function release(version: string): string {
  const src = mkdtempSync(join(work, 'src-'));
  const pkg = join(src, 'package');
  mkdirSync(join(pkg, 'bin'), { recursive: true });
  mkdirSync(join(pkg, 'node_modules'));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: NAME, version, engines: { node: '>=22.0.0' }, bin: { 'aasc-server': 'bin/cli.js' },
  }));
  // Logs each command; set-password writes the hash the way the real one does.
  exe(join(pkg, 'bin', 'cli.js'), `#!/usr/bin/env bash
echo "$*" >> "$HOME/aasc-server.log"
if [ "$1" = set-password ]; then
  mkdir -p "$HOME/.config/${NAME}"
  echo '{"passwordHash":"salt:hash"}' > "$HOME/.config/${NAME}/server-config.json"
fi
`);
  const file = `${NAME}-${version}-node22-linux-x64.tgz`;
  const dir = join(served, `v${version}`);
  mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-czf', join(dir, file), '-C', src, 'package']);
  const sha = createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
  writeFileSync(join(dir, `${file}.sha256`), `${sha}  ${file}\n`);
  writeFileSync(join(dir, 'install-server.sh'), readFileSync(join(ROOT, 'scripts', 'install-server.sh')));
  return join(dir, file);
}

function setup(opts: { os?: string; nodeMajor?: number; latest?: string; active?: boolean } = {}): void {
  exe(join(bin, 'uname'), `#!/bin/sh\ncase "$1" in -s) echo ${opts.os ?? 'Linux'} ;; -m) echo x86_64 ;; *) echo ${opts.os ?? 'Linux'} ;; esac\n`);
  const realNode = process.execPath;
  const major = opts.nodeMajor ?? 22;
  exe(join(bin, 'node'), `#!/bin/sh
if [ "$1" = -v ]; then echo v${major}.12.0; exit 0; fi
if [ "$1" = -p ] && [ "$2" = 'process.versions.node.split(".")[0]' ]; then echo ${major}; exit 0; fi
exec "${realNode}" "$@"
`);
  // curl -fsSL [-o out] url: GitHub API latest → the tag; releases/download/<tag>/<file> → the served file.
  exe(join(bin, 'curl'), `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done
echo "$url" >> "$HOME/curl.log"
case "$url" in
  https://api.github.com/repos/${REPO}/releases/latest) printf '{"tag_name":"v%s"}' "${opts.latest ?? '2.11.0'}" ;;
  https://github.com/${REPO}/releases/download/*)
    f="${served}/\${url#https://github.com/${REPO}/releases/download/}"
    [ -f "$f" ] || exit 22
    if [ -n "$out" ]; then cat "$f" > "$out"; else cat "$f"; fi ;;
  *) exit 6 ;;
esac
`);
  exe(join(bin, 'systemctl'), `#!/bin/sh
case "$*" in
  *show-environment*) exit 0 ;;
  *is-active*) ${opts.active ? 'exit 0' : 'exit 3'} ;;
esac
exit 0
`);
}

function run(args: string[] = []): { code: number | null; out: string; err: string } {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    detached: true, // a new session: no controlling terminal, like ssh without -t
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'C.UTF-8' },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const serverLog = (): string => (existsSync(join(home, 'aasc-server.log')) ? readFileSync(join(home, 'aasc-server.log'), 'utf8') : '');
const curlLog = (): string => (existsSync(join(home, 'curl.log')) ? readFileSync(join(home, 'curl.log'), 'utf8') : '');
function withPassword(): void {
  mkdirSync(join(home, '.config', NAME), { recursive: true });
  writeFileSync(join(home, '.config', NAME, 'server-config.json'), JSON.stringify({ passwordHash: 'salt:hash' }));
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'install-remote-'));
  home = join(work, 'home');
  bin = join(work, 'bin');
  served = join(work, 'served');
  mkdirSync(home);
  mkdirSync(bin);
  mkdirSync(served);
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('install-remote.sh', () => {
  it('installs the latest release, starts the service, and ends with the done line', () => {
    setup();
    release('2.11.0');
    withPassword();
    const r = run();
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.out).toContain('✓ installed aasc-server 2.11.0 (SHA-256 ✓)');
    expect(r.out.trim().split('\n').at(-1)).toBe('AASC-SETUP-OK 2.11.0 3333');
    expect(readlinkSync(join(home, '.local/share/aasc-server/current'))).toBe('2.11.0');
    expect(serverLog()).toBe('install-service\n');
    expect(curlLog()).toContain(`https://github.com/${REPO}/releases/download/v2.11.0/${NAME}-2.11.0-node22-linux-x64.tgz.sha256`);
  });

  it('reports "up to date" on a second run and leaves a running service alone', () => {
    setup({ active: true });
    release('2.11.0');
    withPassword();
    expect(run().code).toBe(0);
    rmSync(join(home, 'aasc-server.log'));
    const again = run();
    expect(again.code, again.err).toBe(0);
    expect(again.out).toContain('✓ aasc-server 2.11.0 is already installed');
    expect(again.out).toContain('✓ service aasc-server is running');
    expect(serverLog()).toBe('');
  });

  it('upgrades to a newer release and restarts the service on it', () => {
    setup({ latest: '2.11.0', active: true });
    release('2.11.0');
    release('2.11.1');
    withPassword();
    expect(run().code).toBe(0);
    const up = run(['--version', '2.11.1']);
    expect(up.code, up.err).toBe(0);
    expect(up.out).toContain('✓ upgraded aasc-server 2.11.0 → 2.11.1');
    expect(serverLog().trim().split('\n').at(-1)).toBe('install-service');
  });

  it('installs a given --tarball without downloading it', () => {
    setup();
    const tgz = release('2.11.0');
    withPassword();
    const r = run(['--tarball', tgz]);
    expect(r.code, r.err).toBe(0);
    expect(curlLog()).not.toContain('.tgz');
  });

  it('stops with the set-password command when there is no password and no terminal to ask on', () => {
    setup();
    release('2.11.0');
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain('set-password');
    expect(r.out).not.toContain('AASC-SETUP-OK');
    expect(serverLog()).not.toContain('install-service');
  });

  it.each([
    ['not Linux', { os: 'Darwin' }, 'this installs the Linux server'],
    ['Node is not 22', { nodeMajor: 20 }, 'nvm install 22'],
  ])('refuses before downloading when %s', (_why, opts, message) => {
    setup(opts);
    release('2.11.0');
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(curlLog()).toBe('');
    expect(existsSync(join(home, '.local'))).toBe(false);
  });

  it('refuses a damaged download and installs nothing', () => {
    setup();
    const tgz = release('2.11.0');
    writeFileSync(`${tgz}.sha256`, `${'f'.repeat(64)}  x\n`);
    withPassword();
    const r = run();
    expect(r.code).toBe(1);
    expect(r.err).toContain('SHA-256 mismatch');
    expect(existsSync(join(home, '.local/share/aasc-server/current'))).toBe(false);
  });
});
