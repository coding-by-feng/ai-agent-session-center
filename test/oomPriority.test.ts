/**
 * Which process Linux ends first when memory runs out (Nov 2026).
 *
 * On a 2 GB box one runaway build can exhaust memory. Every process a session starts is marked as a
 * better victim than the server, so the kernel ends something in that session and the server, with
 * every other session, lives. (The systemd unit must also say OOMPolicy=continue, or systemd stops the
 * whole service whenever the kernel kills anything in it: test/serviceUnit.test.ts.)
 */
import { readFile } from 'node:fs/promises';
import { describe, it, expect, vi } from 'vitest';
import { AGENT_OOM_SCORE_ADJ, preferAsOomVictim } from '../server/oomPriority.js';

describe('preferAsOomVictim', () => {
  it('marks a terminal\'s first process on Linux; what it starts inherits the mark', () => {
    const write = vi.fn();
    expect(preferAsOomVictim(4321, { platform: 'linux', write })).toBe(true);
    expect(write).toHaveBeenCalledWith('/proc/4321/oom_score_adj', String(AGENT_OOM_SCORE_ADJ));
    expect(AGENT_OOM_SCORE_ADJ).toBeGreaterThan(200); // above what systemd gives a user's processes
    expect(AGENT_OOM_SCORE_ADJ).toBeLessThanOrEqual(1000);
  });

  it.each(['darwin', 'win32'] as const)('does nothing on %s', (platform) => {
    const write = vi.fn();
    expect(preferAsOomVictim(4321, { platform, write })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it.each([0, 1, -5, 1.5, Number.NaN])('never touches pid %s', (pid) => {
    const write = vi.fn();
    expect(preferAsOomVictim(pid, { platform: 'linux', write })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('is best effort: a process that already ended, or a kernel that refuses, changes nothing', () => {
    const write = vi.fn(() => { throw new Error('ESRCH'); });
    expect(preferAsOomVictim(4321, { platform: 'linux', write })).toBe(false);
  });
});

describe('where terminals are spawned', () => {
  it('marks every PTY right after it is spawned, before its shell can start anything', async () => {
    const source = await readFile(new URL('../server/sshManager.ts', import.meta.url), 'utf8');
    const spawns = [...source.matchAll(/pty\.spawn\(/g)].map((m) => m.index ?? 0);
    expect(spawns.length).toBeGreaterThanOrEqual(2);
    for (const at of spawns) {
      const next = source.slice(at, at + 420);
      expect(next, next.slice(0, 80)).toContain('preferAsOomVictim(ptyProcess.pid)');
    }
  });
});
