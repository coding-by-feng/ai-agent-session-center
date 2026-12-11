// test/codexStartupRetry.test.ts — a Codex that failed to start is relaunched once, then shown as failed (Dec 11 2026).
import { describe, expect, it, vi } from 'vitest';
import { createCodexStartupRetry, CODEX_STARTUP_RETRY_DELAY_MS, CODEX_STARTUP_RETRY_WINDOW_MS } from '../server/codexStartupRetry.js';

function rig(restartOk = true) {
  let t = 1_000;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const restart = vi.fn(async () => restartOk);
  const markFailed = vi.fn();
  const retry = createCodexStartupRetry({
    restart, markFailed, now: () => t, schedule: (fn, ms) => { timers.push({ fn, ms }); },
  });
  return { retry, restart, markFailed, timers, advance: (ms: number) => { t += ms; } };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('codexStartupRetry', () => {
  it('relaunches the first failure once, after the delay, and marks nothing when it goes through', async () => {
    const r = rig();
    expect(r.retry.onFailure('s1', 'account/read failed')).toBe('retrying');
    expect(r.restart).not.toHaveBeenCalled();
    expect(r.timers[0].ms).toBe(CODEX_STARTUP_RETRY_DELAY_MS);
    r.timers[0].fn();
    await flush();
    expect(r.restart).toHaveBeenCalledWith('s1');
    expect(r.markFailed).not.toHaveBeenCalled();
  });

  it('gives up on a second failure inside the window: no second relaunch', () => {
    const r = rig();
    r.retry.onFailure('s1', 'x');
    r.advance(30_000);
    expect(r.retry.onFailure('s1', 'account/read failed again')).toBe('gave-up');
    expect(r.timers).toHaveLength(1);
    expect(r.markFailed).toHaveBeenCalledWith('s1', 'account/read failed again', true);
  });

  it('marks the card when the relaunch is refused', async () => {
    const r = rig(false);
    r.retry.onFailure('s1', 'x');
    r.timers[0].fn();
    await flush();
    expect(r.markFailed).toHaveBeenCalledWith('s1', 'x', false);
  });

  it('retries again once the window has passed, and keeps sessions apart', () => {
    const r = rig();
    r.retry.onFailure('s1', 'x');
    expect(r.retry.onFailure('s2', 'x')).toBe('retrying');
    r.advance(CODEX_STARTUP_RETRY_WINDOW_MS + 1);
    expect(r.retry.onFailure('s1', 'x')).toBe('retrying');
  });
});
