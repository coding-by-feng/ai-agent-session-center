// test/aascRemoteSetup.test.ts — `aasc remote setup you@host` (cli/client/remoteSetup.ts), Dec 5 2026.
//
// ssh is a fake: nothing here reaches a host. The last step (`aasc add --ssh`) is mocked; its own
// tunnel and token read are covered by aascSsh.test.ts.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createHash } from 'crypto';

const addSsh = vi.hoisted(() => vi.fn());
vi.mock('../cli/client/serverCommands.js', async (orig) => ({ ...(await orig<object>()), addSsh }));

import { cmdRemote, runArgs, uploadArgs, REMOTE_DIR, type RemoteSetupDeps } from '../cli/client/remoteSetup.js';
import { parseArgs } from '../cli/client/args.js';
import { parseSshTarget } from '../cli/client/ssh.js';
import { createStore, type Store } from '../cli/client/store.js';
import { EXIT } from '../cli/client/exitCodes.js';
import type { Ctx } from '../cli/client/context.js';

const TARGET = parseSshTarget('kason@vps.example.com')!;

interface Fake {
  deps: RemoteSetupDeps;
  uploads: Array<{ args: string[]; data: string }>;
  runs: string[][];
  written: string[];
}

function fakeSsh(opts: { uploadCode?: number; uploadStderr?: string; runCode?: number; runOutput?: string[]; tty?: boolean; files?: Record<string, string> } = {}): Fake {
  const f: Fake = { uploads: [], runs: [], written: [], deps: null as unknown as RemoteSetupDeps };
  f.deps = {
    sshWithInput: async (args, input) => {
      f.uploads.push({ args, data: input.toString() });
      return { code: opts.uploadCode ?? 0, stderr: opts.uploadStderr ?? '' };
    },
    sshInteractive: async (args, onOut) => {
      f.runs.push(args);
      for (const chunk of opts.runOutput ?? ['✓ installed aasc-server 2.10.95\r\n', 'AASC-SETUP-OK 2.10.95 3333\r\n']) onOut(chunk);
      return opts.runCode ?? 0;
    },
    readFile: (path) => {
      const text = opts.files?.[path];
      if (text === undefined) throw new Error('ENOENT');
      return Buffer.from(text);
    },
    scripts: () => ({ installRemote: '#!/usr/bin/env bash\n# remote\n', installServer: '#!/usr/bin/env bash\n# server\n' }),
    write: (chunk) => { f.written.push(chunk); },
    isTTY: opts.tty ?? true,
  };
  return f;
}

describe('aasc remote setup', () => {
  let root: string;
  let store: Store;
  let out: string[];
  let err: string[];
  let ctx: Ctx;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-remote-'));
    store = createStore(join(root, 'aasc'));
    out = [];
    err = [];
    ctx = {
      store, out: (l) => { out.push(l); }, err: (l) => { err.push(l); },
      confirm: async () => false, sleep: async () => undefined, now: () => Date.now(), env: {},
    };
    addSsh.mockReset();
    addSsh.mockImplementation(async (c: Ctx, _args: unknown, raw: string) => {
      c.store.addServer({ name: 'vps', mode: 'ssh', sshTarget: raw, port: 3333 });
      c.out('✓ Added "vps" (SSH, owner): 0 sessions.');
      return EXIT.OK;
    });
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const run = (argv: string[], fake: Fake) => cmdRemote(ctx, parseArgs(argv), fake.deps);

  it('uploads both installers, runs them on a terminal, then adds the server in SSH mode', async () => {
    const fake = fakeSsh();
    await expect(run(['remote', 'setup', 'kason@vps.example.com'], fake)).resolves.toBe(EXIT.OK);
    expect(fake.uploads.map((u) => u.args.at(-1))).toEqual([
      `umask 077 && mkdir -p ${REMOTE_DIR} && cat > ${REMOTE_DIR}/install-remote.sh`,
      `umask 077 && mkdir -p ${REMOTE_DIR} && cat > ${REMOTE_DIR}/install-server.sh`,
    ]);
    expect(fake.uploads[0].data).toContain('# remote');
    for (const u of fake.uploads) expect(u.args).toContain('BatchMode=yes'); // never a password prompt for an upload
    expect(fake.runs).toEqual([['-t', '-o', 'ConnectTimeout=10', '--', 'kason@vps.example.com',
      `bash ${REMOTE_DIR}/install-remote.sh; rc=$?; rm -rf ${REMOTE_DIR}; exit $rc`]]);
    expect(fake.written.join('')).toContain('AASC-SETUP-OK');
    expect(addSsh).toHaveBeenCalledTimes(1);
    expect(addSsh.mock.calls[0][1].flags.port).toBe('3333'); // the port the server reported
    expect(out.at(-1)).toContain('aasc ls vps');
  });

  it('passes --release and a local --tarball (with a checksum computed here) to the installer', async () => {
    const fake = fakeSsh({ files: { '/builds/ai-agent-session-center-2.10.95-node22-linux-x64.tgz': 'tarball bytes' } });
    await run(['remote', 'setup', 'kason@vps.example.com:2222', '--release', 'v2.10.95',
      '--tarball', '/builds/ai-agent-session-center-2.10.95-node22-linux-x64.tgz'], fake);
    const tgz = 'ai-agent-session-center-2.10.95-node22-linux-x64.tgz';
    expect(fake.uploads.map((u) => u.args.at(-1)?.split('/').at(-1))).toEqual(['install-remote.sh', 'install-server.sh', tgz, `${tgz}.sha256`]);
    expect(fake.uploads[3].data).toBe(`${createHash('sha256').update('tarball bytes').digest('hex')}  ${tgz}\n`);
    expect(fake.uploads[0].args).toEqual(expect.arrayContaining(['-p', '2222']));
    expect(fake.runs[0].at(-1)).toBe(`bash ${REMOTE_DIR}/install-remote.sh --version 2.10.95 --tarball ${REMOTE_DIR}/${tgz}; rc=$?; rm -rf ${REMOTE_DIR}; exit $rc`);
  });

  it('keeps a server already added for that target (a second run is an upgrade)', async () => {
    store.addServer({ name: 'box', mode: 'ssh', sshTarget: 'kason@vps.example.com', port: 3333 });
    const fake = fakeSsh();
    await expect(run(['remote', 'setup', 'kason@vps.example.com'], fake)).resolves.toBe(EXIT.OK);
    expect(addSsh).not.toHaveBeenCalled();
    expect(out.join('\n')).toContain('already added here as "box"');
  });

  it('adds nothing when the installer stops, and says to run it again', async () => {
    const fake = fakeSsh({ runCode: 1, runOutput: ['✗ jq is missing\r\n'] });
    await expect(run(['remote', 'setup', 'kason@vps.example.com'], fake)).rejects.toMatchObject({ code: EXIT.USAGE });
    expect(addSsh).not.toHaveBeenCalled();
    expect(store.listServers()).toEqual([]);
  });

  it('treats a run that exits 0 without the done line as stopped', async () => {
    const fake = fakeSsh({ runOutput: ['something else\n'] });
    await expect(run(['remote', 'setup', 'kason@vps.example.com'], fake)).rejects.toMatchObject({ code: EXIT.USAGE });
    expect(addSsh).not.toHaveBeenCalled();
  });

  it('stops before running anything when an upload is refused, pointing at key login', async () => {
    const fake = fakeSsh({ uploadCode: 255, uploadStderr: 'kason@vps.example.com: Permission denied (publickey).' });
    await expect(run(['remote', 'setup', 'kason@vps.example.com'], fake))
      .rejects.toMatchObject({ exitCode: 5, message: expect.stringContaining('ssh-copy-id kason@vps.example.com') });
    expect(fake.runs).toEqual([]);
  });

  it('runs without -t when this is no terminal, and says the password step may stop it', async () => {
    const fake = fakeSsh({ tty: false });
    await run(['remote', 'setup', 'kason@vps.example.com'], fake);
    expect(fake.runs[0][0]).not.toBe('-t');
    expect(err.join('\n')).toContain('No terminal here');
  });

  it.each([
    [['remote'], 'Usage'],
    [['remote', 'install', 'kason@vps'], 'Usage'],
    [['remote', 'setup', 'kason@vps;rm -rf ~'], 'user@host'],
    [['remote', 'setup', 'kason@vps', '--release', '2.10'], '--release'],
    [['remote', 'setup', 'kason@vps', '--tarball', '/x/evil name.tgz'], '.tgz'],
  ])('refuses %j before touching ssh', async (argv, message) => {
    const fake = fakeSsh({ files: { '/x/evil name.tgz': 'x' } });
    await expect(run(argv, fake)).rejects.toMatchObject({ code: EXIT.USAGE, message: expect.stringContaining(message) });
    expect(fake.uploads).toEqual([]);
    expect(fake.runs).toEqual([]);
  });

  it('builds remote commands only from checked parts', () => {
    expect(() => uploadArgs(TARGET, '../x')).toThrow();
    expect(() => runArgs(TARGET, { version: '1.0.0; reboot', tty: true })).toThrow();
    expect(() => runArgs(TARGET, { tarballName: '$(id).tgz', tty: true })).toThrow();
  });
});
