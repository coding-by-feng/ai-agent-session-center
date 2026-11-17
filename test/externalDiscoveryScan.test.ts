/**
 * The 20-second scan for agent sessions started outside the dashboard (Nov 2026).
 *
 * It ran `pgrep -f claude` and then three `ps` calls for EVERY match it did not already track. That
 * pattern matches anything with "claude" in its command line: MCP servers under ~/.claude, shells that
 * source ~/.claude snapshots. On the dev Mac that was about 100 matches for 47 real sessions, up to
 * 1.2 s of `ps` every pass. Now one `pgrep` returns each match with its command line, the filter runs
 * in this process, and one `ps` covers the few that qualify.
 *
 * Hermetic: every OS call goes through the injected `run`; nothing here reaches a real process.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../server/sshManager.js', () => ({
  getTerminalForSession: vi.fn(() => null),
  getTerminalByPtyPid: vi.fn(() => null),
}));

const { discoverExternalSessions } = await import('../server/processMonitor.js');

type Call = { command: string; args: string[] };

function harness(opts: {
  pgrep: string;
  ps?: string;
  platform?: NodeJS.Platform;
  ourPtys?: number[];
}) {
  const calls: Call[] = [];
  const run = vi.fn(async (command: string, args: string[]) => {
    calls.push({ command, args });
    if (command === 'pgrep') {
      if (opts.pgrep === '') throw Object.assign(new Error('exit 1'), { code: 1 }); // pgrep: no match
      return { stdout: opts.pgrep, stderr: '' };
    }
    if (command === 'ps') return { stdout: opts.ps ?? '', stderr: '' };
    throw new Error(`unexpected command ${command}`);
  });
  const registered: Array<Record<string, unknown>> = [];
  const deps = {
    run,
    platform: opts.platform ?? ('linux' as NodeJS.Platform),
    selfPid: 4000,
    cwdOf: vi.fn(async (pid: number) => `/home/dev/project-${pid}`),
    isOurPty: (ppid: number | null) => ppid !== null && (opts.ourPtys ?? []).includes(ppid),
  };
  return { calls, run, registered, deps, register: (p: Record<string, unknown>) => { registered.push(p); } };
}

const NOISE = [
  '900 bun /home/dev/.claude/plugins/cache/x/scripts/mcp-server.cjs',
  '901 /bin/zsh -c source /home/dev/.claude/shell-snapshots/snapshot-zsh-1.sh && ls',
  '902 node /home/dev/.npm/_npx/1/node_modules/.bin/playwright-mcp --claude',
  '903 claude daemon run --json-path /home/dev/.claude/daemon.json',
  '904 claude --output-format stream-json --verbose --input-format stream-json',
  '4000 node /srv/aasc/dist/server-bundle.cjs --claude-compat',
].join('\n');

describe('discoverExternalSessions', () => {
  it('asks the OS twice per pass, however many processes mention claude', async () => {
    const many = Array.from({ length: 80 }, (_, i) => `${2000 + i} bun /home/dev/.claude/plugins/p${i}/mcp-server.cjs`).join('\n');
    const h = harness({
      pgrep: `${many}\n${NOISE}\n5001 claude --model opus -n One\n5002 /usr/local/bin/claude -n Two --resume abc\n`,
      ps: ' 5001  700 pts/3\n 5002  701 pts/4\n',
    });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.calls.map((c) => c.command)).toEqual(['pgrep', 'ps']);
    expect(h.calls[1].args).toEqual(['-o', 'pid=,ppid=,tty=', '-p', '5001,5002']);
    expect(h.registered).toEqual([
      { pid: 5001, tty: 'pts/3', ppid: 700, cwd: '/home/dev/project-5001', name: 'One', model: 'opus' },
      { pid: 5002, tty: 'pts/4', ppid: 701, cwd: '/home/dev/project-5002', name: 'Two', model: null },
    ]);
  });

  it('asks nothing more when no match is an interactive agent', async () => {
    const h = harness({ pgrep: NOISE });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.calls.map((c) => c.command)).toEqual(['pgrep']);
    expect(h.registered).toEqual([]);
  });

  it('does nothing when pgrep finds no match at all', async () => {
    const h = harness({ pgrep: '' });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.calls.map((c) => c.command)).toEqual(['pgrep']);
  });

  it('lists each match with its command line: -fa on Linux, -fl on macOS', async () => {
    const linux = harness({ pgrep: NOISE, platform: 'linux' });
    await discoverExternalSessions(new Map(), new Map(), linux.register, linux.deps);
    expect(linux.calls[0].args).toEqual(['-fa', 'claude']);
    const mac = harness({ pgrep: NOISE, platform: 'darwin' });
    await discoverExternalSessions(new Map(), new Map(), mac.register, mac.deps);
    expect(mac.calls[0].args).toEqual(['-fl', 'claude']);
  });

  it('leaves alone a pid a session already holds, and never asks about it', async () => {
    const h = harness({ pgrep: '5001 claude -n Tracked\n5002 claude -n New\n', ps: '5002 701 pts/4\n' });
    const sessions = new Map([['real-1', { sessionId: 'real-1', cachedPid: 5001 }]]) as never;
    await discoverExternalSessions(sessions, new Map([[5001, 'real-1']]), h.register, h.deps);
    expect(h.calls[1].args.at(-1)).toBe('5002');
    expect(h.registered.map((r) => r.pid)).toEqual([5002]);
  });

  it('skips an agent with no terminal (a headless run) and one that ended between the two calls', async () => {
    const h = harness({ pgrep: '5001 claude -n Headless\n5002 claude -n Gone\n5003 claude -n Real\n', ps: '5001 1 ??\n5003 703 ttys004\n' });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.registered.map((r) => r.pid)).toEqual([5003]);
  });

  it('looks again at a pid held only by a discovered card, and re-registers it when its parent is one of our terminals', async () => {
    const sessions = new Map([['external-5001', { sessionId: 'external-5001', cachedPid: 5001 }]]) as never;
    const pidToSession = new Map([[5001, 'external-5001']]);
    const ours = harness({ pgrep: '5001 claude -n Adopt\n', ps: '5001 700 pts/3\n', ourPtys: [700] });
    await discoverExternalSessions(sessions, pidToSession, ours.register, ours.deps);
    expect(ours.registered.map((r) => r.pid)).toEqual([5001]);
    // Its parent is not ours: genuinely external, nothing will change, so the cwd lookup is not paid for.
    const foreign = harness({ pgrep: '5001 claude -n Stay\n', ps: '5001 999 pts/9\n' });
    await discoverExternalSessions(sessions, pidToSession, foreign.register, foreign.deps);
    expect(foreign.registered).toEqual([]);
    expect(foreign.deps.cwdOf).not.toHaveBeenCalled();
  });

  it('uses the rows ps printed even when it reports a failure (some systems do when a pid has gone)', async () => {
    const h = harness({ pgrep: '5001 claude -n Gone\n5003 claude -n Real\n' });
    h.run.mockImplementation(async (command: string, args: string[]) => {
      h.calls.push({ command, args });
      if (command === 'pgrep') return { stdout: '5001 claude -n Gone\n5003 claude -n Real\n', stderr: '' };
      throw Object.assign(new Error('exit 1'), { code: 1, stdout: ' 5003  703 ttys004\n' });
    });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.registered.map((r) => r.pid)).toEqual([5003]);
  });

  it('never registers this server itself', async () => {
    const h = harness({ pgrep: '4000 claude -n Self\n' });
    await discoverExternalSessions(new Map(), new Map(), h.register, h.deps);
    expect(h.registered).toEqual([]);
  });
});
