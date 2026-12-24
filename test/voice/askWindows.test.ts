import { describe, it, expect } from 'vitest';
import { createAskWindows } from '../../server/voice/askWindows.js';

/** A brain that answers one question at a time, as brain.ts does, on a clock the test moves. */
function sharedBrain() {
  let clock = 0;
  let line: Promise<unknown> = Promise.resolve();
  const brain = {
    ask(compose: (tag: string) => string, _opts: unknown): Promise<string> {
      const next = line.then(async () => {
        compose('q');
        clock += 100; // the central's turn
        return 'ok';
      });
      line = next.catch(() => {});
      return next;
    },
  };
  return { brain, now: () => clock, tick: (ms: number) => { clock += ms; } };
}

describe('createAskWindows (whose central work is it, Dec 24 2026)', () => {
  it('covers only the time this call\'s own questions were with the central', async () => {
    const shared = sharedBrain();
    const a = createAskWindows(shared.now);
    const b = createAskWindows(shared.now);
    const brainA = a.wrap(shared.brain);
    const brainB = b.wrap(shared.brain);
    shared.tick(1_000);
    await Promise.all([brainA.ask(() => 'A asks', {}), brainB.ask(() => 'B asks', {})]);
    // A's turn ran 1000–1100, B's 1100–1200 (one at a time).
    expect(a.covers(1_050)).toBe(true);
    expect(a.covers(1_150)).toBe(false);
    expect(b.covers(1_150)).toBe(true);
    expect(b.covers(1_050)).toBe(false);
    expect(a.covers(500)).toBe(false);
  });

  it('covers a question still with the central', async () => {
    let clock = 10;
    let release: (v: string) => void = () => {};
    const w = createAskWindows(() => clock);
    const pending = w.wrap({ ask: (compose: (t: string) => string) => { compose('q'); return new Promise<string>((r) => { release = r; }); } }).ask(() => 'x', {});
    clock = 50;
    expect(w.covers(40)).toBe(true);
    release('done');
    await pending;
    clock = 90;
    expect(w.covers(80)).toBe(false);
  });

  it('a question that was never typed covers nothing', async () => {
    const w = createAskWindows(() => 5);
    await expect(w.wrap({ ask: async () => { throw new Error('cancelled'); } }).ask(() => 'x', {})).rejects.toThrow();
    expect(w.covers(5)).toBe(false);
  });

  it('a cancelled question keeps its call\'s window open until the central\'s turn ends; the next call\'s opens after', async () => {
    const { createBrain } = await import('../../server/voice/brain.js');
    const listeners = new Set<(s: { event: string; status?: string }) => void>();
    const typed: string[] = [];
    let clock = 1_000;
    const brain = createBrain({
      centrals: () => [{ centralId: 'c1', kind: 'global' }],
      preferredCentralId: () => null,
      sessionOfCentral: () => ({ sessionId: 's', terminalId: 't', status: 'waiting', title: 'Voice', projectName: 'p', remoteVisible: true, centralId: 'c1', lastActivityAt: 1 }),
      submit: async (req) => { typed.push(req.text); return { outcome: 'submitted', typed: true }; },
      onTerminalHook: (_t, l) => { listeners.add(l as never); return () => listeners.delete(l as never); },
      readEntries: async () => typed.flatMap((text) => [{ kind: 'user', text }, { kind: 'assistant', text: 'ok' }]),
      sleep: async () => {},
    });
    const stop = () => { for (const l of [...listeners]) l({ event: 'Stop', status: 'waiting' }); };
    const a = createAskWindows(() => clock);
    const b = createAskWindows(() => clock);
    const callA = new AbortController();
    const askedA = a.wrap(brain).ask((tag) => `[AASC · voice ${tag}] A`, { isLocal: true, signal: callA.signal }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(typed).toHaveLength(1);
    callA.abort(); // call A hung up; the central goes on with A's turn
    await askedA;
    const askedB = b.wrap(brain).ask((tag) => `[AASC · voice ${tag}] B`, { isLocal: true });
    clock = 1_500; // A's turn sends a remote ask now
    await new Promise((r) => setTimeout(r, 5));
    expect(b.covers(1_500)).toBe(false);
    expect(a.covers(1_500)).toBe(true);
    clock = 2_000;
    stop(); // A's turn ends
    await new Promise((r) => setTimeout(r, 5));
    expect(typed).toHaveLength(2);
    clock = 2_500;
    stop();
    await askedB;
    expect(a.covers(2_200)).toBe(false);
    expect(b.covers(2_200)).toBe(true);
    expect(b.covers(1_500)).toBe(false);
  });
});
