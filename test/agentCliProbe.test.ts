// Which agent CLIs this computer can start (Dec 8 2026): asked of a login shell, cached, never with request data.
import { describe, expect, it, vi } from 'vitest';
import { createAgentCliProbe, PROBE_TTL_MS } from '../server/agentCliProbe.js';

describe('createAgentCliProbe', () => {
  it('lists the agents whose command the shell finds, in AASC order, by agent kind', async () => {
    const run = vi.fn(async () => 'agy\nclaude\n');
    expect(await createAgentCliProbe(run).installed()).toEqual(['claude', 'antigravity']);
  });

  it('asks a fixed script naming the four commands, and nothing else', async () => {
    const run = vi.fn(async () => '');
    await createAgentCliProbe(run).installed();
    const [script] = run.mock.calls[0] as unknown as [string];
    expect(script).toBe('for c in claude codex opencode agy; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done');
  });

  it('keeps an answer for the TTL, shares one probe in flight, and retries an empty answer', async () => {
    let t = 0;
    const run = vi.fn(async () => 'claude\nopencode\n');
    const probe = createAgentCliProbe(run, () => t);
    await Promise.all([probe.installed(), probe.installed()]);
    expect(run).toHaveBeenCalledTimes(1);
    t = PROBE_TTL_MS - 1;
    await probe.installed();
    expect(run).toHaveBeenCalledTimes(1);
    t = PROBE_TTL_MS;
    await probe.installed();
    expect(run).toHaveBeenCalledTimes(2);

    const failing = vi.fn(async () => '');
    const p2 = createAgentCliProbe(failing, () => 0);
    expect(await p2.installed()).toEqual([]);
    await p2.installed();
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
