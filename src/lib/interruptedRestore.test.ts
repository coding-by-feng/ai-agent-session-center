// interruptedRestore.test.ts — the reminder to continue sessions a quit interrupted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Posted = Awaited<ReturnType<typeof import('./promptApi').sendPrompt>>;
type Ended = Awaited<ReturnType<typeof import('./promptApi').waitForPrompt>>;
const send = vi.hoisted(() => vi.fn<(sessionId: string, input: unknown) => Promise<Posted>>());
const wait = vi.hoisted(() => vi.fn<(sessionId: string, key: string) => Promise<Ended>>());
const toast = vi.hoisted(() => vi.fn());
const sessions = vi.hoisted(() => ({ map: new Map<string, unknown>() }));

vi.mock('@/lib/promptApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./promptApi')>()),
  sendPrompt: send,
  waitForPrompt: wait,
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: toast }));
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: { getState: () => ({ sessions: sessions.map }) },
}));

import {
  CONTINUE_AFTER_RESTART_PROMPT,
  READY_SETTLE_MS,
  READY_TIMEOUT_MS,
  canGoOn,
  readyTimeout,
  continueInterrupted,
  getInterruptedOffer,
  isReadyToContinue,
  offerInterrupted,
  pickInterrupted,
  dismissInterrupted,
  subscribeInterrupted,
} from './interruptedRestore';

import { isContinuing } from './continuingSessions';

const snap = (status: string | undefined, title = 'T') =>
  ({ originalSessionId: `o-${title}`, title, status, sshConfig: { command: 'claude' } }) as never;

describe('pickInterrupted', () => {
  it('keeps only sessions whose saved status was mid-turn', () => {
    const picked = pickInterrupted([
      { terminalId: 't1', snap: snap('working', 'A') },
      { terminalId: 't2', snap: snap('prompting', 'B') },
      { terminalId: 't3', snap: snap('approval', 'C') },
      { terminalId: 't4', snap: snap('idle', 'D') },
      { terminalId: 't5', snap: snap('waiting', 'E') },
      { terminalId: 't6', snap: snap('input', 'F') },
      { terminalId: 't7', snap: snap('ended', 'G') },
      { terminalId: 't8', snap: snap(undefined, 'H') },
    ]);
    expect(picked).toEqual([
      { terminalId: 't1', title: 'A', status: 'working' },
      { terminalId: 't2', title: 'B', status: 'prompting' },
      { terminalId: 't3', title: 'C', status: 'approval' },
    ]);
  });

  it('names an untitled session by its project folder, or as untitled', () => {
    const picked = pickInterrupted([
      { terminalId: 't1', snap: { title: '', status: 'working', sshConfig: { workingDir: '/Users/k/proj/sms-ops' } } as never },
      { terminalId: 't2', snap: { title: '', status: 'working' } as never },
    ]);
    expect(picked.map((p) => p.title)).toEqual(['sms-ops', 'Untitled session']);
  });
});

describe('isReadyToContinue', () => {
  const restoreAt = 1_000_000;
  const started = (status: string, at: number) =>
    ({ status, events: [{ type: 'SessionStart', timestamp: at }] }) as never;

  it('waits for the resumed CLI to start after the restore and settle', () => {
    expect(isReadyToContinue(started('idle', restoreAt + 10), restoreAt, restoreAt + 10 + READY_SETTLE_MS)).toBe(true);
    expect(isReadyToContinue(started('idle', restoreAt + 10), restoreAt, restoreAt + 10 + READY_SETTLE_MS - 1)).toBe(false);
  });

  it('ignores a SessionStart from before the restore', () => {
    expect(isReadyToContinue(started('idle', restoreAt - 1), restoreAt, restoreAt + 60_000)).toBe(false);
  });

  it('is not ready while busy, asking a question, or with no start at all', () => {
    expect(isReadyToContinue(started('working', restoreAt + 10), restoreAt, restoreAt + 60_000)).toBe(false);
    expect(isReadyToContinue(started('input', restoreAt + 10), restoreAt, restoreAt + 60_000)).toBe(false);
    expect(isReadyToContinue({ status: 'idle', events: [] } as never, restoreAt, restoreAt + 60_000)).toBe(false);
    expect(isReadyToContinue(undefined, restoreAt, restoreAt + 60_000)).toBe(false);
  });

  it('counts the start even when an idle-prompt notification follows it', () => {
    const s = { status: 'waiting', events: [{ type: 'SessionStart', timestamp: restoreAt + 5 }, { type: 'Notification', timestamp: restoreAt + 6 }] };
    expect(isReadyToContinue(s as never, restoreAt, restoreAt + 5 + READY_SETTLE_MS)).toBe(true);
  });
});

describe('the offer channel', () => {
  afterEach(() => dismissInterrupted());

  it('holds the offer for a modal that mounts later, and tells subscribers', () => {
    const seen: unknown[] = [];
    const off = subscribeInterrupted(() => seen.push(getInterruptedOffer()));
    offerInterrupted({ items: [{ terminalId: 't1', title: 'A', status: 'working' }], restoreStartedAt: 5 });
    expect(getInterruptedOffer()?.items).toHaveLength(1);
    dismissInterrupted();
    expect(getInterruptedOffer()).toBeNull();
    expect(seen).toHaveLength(2);
    off();
  });

  it('never offers an empty list', () => {
    offerInterrupted({ items: [], restoreStartedAt: 5 });
    expect(getInterruptedOffer()).toBeNull();
  });
});

describe('continueInterrupted', () => {
  const restoreAt = 2_000_000;
  const refuse = (code: string): Posted => ({ ok: false, error: { code: code as never, message: 'no' } });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(restoreAt);
    send.mockReset().mockResolvedValue({ ok: true, key: 'k1' });
    wait.mockReset().mockResolvedValue('submitted');
    toast.mockClear();
    sessions.map = new Map();
  });
  afterEach(() => vi.useRealTimers());

  const live = (id: string, terminalId: string, status = 'idle', startAt: number | null = restoreAt + 1) => ({
    sessionId: id,
    terminalId,
    status,
    events: startAt === null ? [] : [{ type: 'SessionStart', timestamp: startAt }],
  });
  const item = (terminalId: string, title: string) => ({ terminalId, title, status: 'working' });
  const prompt = { text: CONTINUE_AFTER_RESTART_PROMPT, mode: 'now' };

  it('sends to each session once it is ready, by the id it has then', async () => {
    // t1 is ready soon; t2 becomes ready later, under a new id.
    sessions.map.set('term-1', live('term-1', 't1'));
    const run = continueInterrupted([item('t1', 'A'), item('t2', 'B')], restoreAt);
    await vi.advanceTimersByTimeAsync(READY_SETTLE_MS + 1_000);
    expect(send.mock.calls).toEqual([['term-1', prompt]]);
    expect(wait).toHaveBeenCalledWith('term-1', 'k1');

    sessions.map.set('uuid-2', live('uuid-2', 't2', 'idle', Date.now()));
    await vi.advanceTimersByTimeAsync(READY_SETTLE_MS + 2_000);
    expect(send.mock.calls.slice(1)).toEqual([['uuid-2', prompt]]);
    expect(await run).toEqual({ sent: ['A', 'B'], left: [] });
    expect(toast.mock.calls).toEqual([['Sent "continue" to 2 sessions.', 'success']]);
  });

  it('one slow session does not hold up the others', async () => {
    let end: (r: Ended) => void = () => {};
    wait.mockImplementationOnce(() => new Promise((r) => { end = r; }));
    sessions.map.set('s1', live('s1', 't1'));
    sessions.map.set('s2', live('s2', 't2'));
    const run = continueInterrupted([item('t1', 'Slow'), item('t2', 'B')], restoreAt);
    await vi.advanceTimersByTimeAsync(READY_SETTLE_MS + 1_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(toast).not.toHaveBeenCalled();
    end('submitted');
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await run).sent).toEqual(['B', 'Slow']);
  });

  it('asks again while the agent is still starting', async () => {
    send.mockResolvedValueOnce(refuse('agent_not_ready'));
    sessions.map.set('s1', live('s1', 't1'));
    const run = continueInterrupted([item('t1', 'A')], restoreAt);
    await vi.advanceTimersByTimeAsync(READY_SETTLE_MS + 3_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await run).sent).toEqual(['A']);
  });

  // Nov 12 2026: the prompt sat typed in the input box. The Mac presses Enter again itself now, and says when that failed.
  it('leaves for the person what the Mac refused, what the agent didn’t take and what never got ready', async () => {
    send.mockImplementation(async (id) => (id === 's1' ? refuse('agent_not_running') : { ok: true, key: 'k' }));
    wait.mockImplementation(async (id) => (id === 's2' ? 'gave-up' : 'submitted'));
    sessions.map.set('s1', live('s1', 't1'));
    sessions.map.set('s2', live('s2', 't2'));
    sessions.map.set('s3', live('s3', 't3'));
    sessions.map.set('s4', live('s4', 't4', 'working', null));
    const run = continueInterrupted([item('t1', 'A'), item('t2', 'B'), item('t3', 'C'), item('t4', 'D'), item('gone', 'E')], restoreAt);
    await vi.advanceTimersByTimeAsync(readyTimeout(5) + 2_000);
    expect(await run).toEqual({ sent: ['C'], left: ['A', 'B', 'D', 'E'] });
    expect(send).toHaveBeenCalledTimes(3);
    expect(toast.mock.calls).toEqual([['Sent "continue" to 1 session. Continue by hand: A, B, D…', 'warning', 10_000]]);
  });
});

describe('going on by itself after a restart', () => {
  const at = 1_000_000;
  it('counts a session that was working and has a conversation to go on with', () => {
    expect(canGoOn({ originalSessionId: 'abc', status: 'approval' })).toBe(true);
    expect(canGoOn({ originalSessionId: 'term-1', status: 'working' })).toBe(false);
    expect(canGoOn({ originalSessionId: 'abc', status: 'input' })).toBe(false);
  });
  it('takes the server at its word for a Codex, which reports no start', () => {
    const codex = { status: 'idle', codex: true, events: [{ type: 'Stop', timestamp: at - 5 }] };
    expect(isReadyToContinue(codex, at, at + 1)).toBe(true);
    expect(isReadyToContinue({ ...codex, status: 'connecting' }, at, at + 1)).toBe(false);
    expect(isReadyToContinue({ ...codex, startHeard: false }, at, at + 1)).toBe(false);
    expect(isReadyToContinue({ ...codex, events: [{ type: 'UserPromptSubmit', timestamp: at + 1 }] }, at, at + 2)).toBe(false);
  });
  it('never types into a Claude that has not reported its start', () => {
    expect(isReadyToContinue({ status: 'idle', events: [] }, at, at + 60_000)).toBe(false);
  });
  it('leaves an agent whose resume failed for the person: its conversation is empty', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(at + 60_000);
      send.mockReset();
      sessions.map = new Map([['a', { sessionId: 'a', terminalId: 'ta', cliSource: 'claude', status: 'idle', events: [{ type: 'SessionStart', timestamp: at, detail: 'Session started (startup)' }] }]]);
      const run = continueInterrupted([{ terminalId: 'ta', title: 'A', status: 'working' }], at);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(run).resolves.toEqual({ sent: [], left: ['A'] });
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it('gives a large workspace longer, and ultracode time to be typed', () => {
    expect(readyTimeout(1)).toBe(READY_TIMEOUT_MS);
    expect(readyTimeout(38)).toBe(READY_TIMEOUT_MS + 180_000);
    const claude = { status: 'idle', effortLevel: 'ultracode', events: [{ type: 'SessionStart', timestamp: at, detail: 'Session started (resume)' }] };
    expect(isReadyToContinue(claude, at, at + READY_SETTLE_MS)).toBe(false);
    expect(isReadyToContinue(claude, at, at + 10_000)).toBe(true);
  });
  it('holds the queue until the answer, and leaves a session the person already prompted alone', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(at);
      send.mockReset(); toast.mockReset();
      send.mockResolvedValue({ ok: true, key: 'k' } as Posted);
      wait.mockResolvedValue({ state: 'done' } as unknown as Ended);
      sessions.map = new Map([
        ['a', { sessionId: 'a', terminalId: 'ta', status: 'connecting', events: [] }],
        ['b', { sessionId: 'b', terminalId: 'tb', status: 'working', events: [{ type: 'SessionStart', timestamp: at }, { type: 'UserPromptSubmit', timestamp: at + 1 }] }],
      ]);
      const items = [{ terminalId: 'ta', title: 'A', status: 'working' }, { terminalId: 'tb', title: 'B', status: 'working' }];
      const run = continueInterrupted(items, at);
      expect([isContinuing('ta'), isContinuing('tb')]).toEqual([true, false]);
      await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS + 2_000);
      await expect(run).resolves.toEqual({ sent: [], left: ['A'] });
      expect(send).not.toHaveBeenCalled();
      expect(isContinuing('ta')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
