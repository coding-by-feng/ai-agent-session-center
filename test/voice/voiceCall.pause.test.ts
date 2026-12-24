// Dec 24 2026: pause that costs nothing, the status from the first answer, alert levels, and calls kept apart.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startVoiceCall, PAUSED_MAX_MS, COMMAND_PAUSE_GRACE_MS, type VoiceCallDeps } from '../../server/voice/voiceCall.js';
import { QUIET_MS } from '../../server/voice/turnGate.js';
import type { Sideband, LiveEvent } from '../../server/voice/liveApi.js';
import type { DigestSession } from '../../server/voice/digest.js';

class PausableSideband implements Sideband {
  sent: LiveEvent[] = [];
  closed = false;
  suspended = 0;
  resumes: Array<() => string> = [];
  resumeResult: Promise<'resumed' | 'fresh'> = Promise.resolve('resumed');
  statusSource: (() => string) | null = null;
  ready = Promise.resolve();
  private events = new Set<(e: LiveEvent) => void>();
  private closes = new Set<() => void>();
  send(e: LiveEvent): void { this.sent.push(e); }
  onEvent(l: (e: LiveEvent) => void): () => void { this.events.add(l); return () => this.events.delete(l); }
  onClose(l: () => void): () => void { this.closes.add(l); return () => this.closes.delete(l); }
  close(): void { if (this.closed) return; this.closed = true; for (const l of [...this.closes]) l(); }
  suspend(): void { this.suspended += 1; }
  resume(ctx: () => string): Promise<'resumed' | 'fresh'> { this.resumes.push(ctx); return this.resumeResult; }
  setStatusSource(build: () => string): void { this.statusSource = build; }
  emit(e: LiveEvent): void { for (const l of [...this.events]) l(e); }
  said(): string[] { return this.sent.filter((e) => e.type === 'session.commentary.append').map((e) => String(e.content)); }
  digests(): string[] { return this.sent.filter((e) => e.type === 'session.thinking.append' && e.notice !== true).map((e) => String(e.content)); }
}

const sess = (id: string, status: string, title = id, extra: Partial<DigestSession> = {}): DigestSession => ({
  sessionId: id, title, status, lastActivityAt: Date.now(), isCentral: false, ...extra,
});

/** One shared "sessions changed" broadcaster, as wiring.ts gives every call. */
function broadcaster() {
  const listeners = new Set<() => void>();
  return {
    on: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    fire: () => { for (const l of [...listeners]) l(); },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(over: Partial<VoiceCallDeps> = {}) {
  const sb = new PausableSideband();
  let sessions: DigestSession[] = [sess('a', 'working', 'build-fix')];
  const bus = broadcaster();
  const ask = vi.fn(async () => 'Done.');
  const call = startVoiceCall({
    sideband: sb, brain: { ask }, isLocal: true,
    sessions: () => sessions, onSessionsChanged: bus.on, ...over,
  });
  return { sb, call, ask, bus, set: (next: DigestSession[]) => { sessions = next; } };
}

describe('the status from the first answer (Part 1)', () => {
  it('gives the line a way to build the status at once', () => {
    const { sb } = setup();
    expect(sb.statusSource?.()).toContain('build-fix');
  });

  it('a session call\'s digest carries one line about the other sessions the caller can see', async () => {
    const others = [sess('a', 'working', 'build-fix'), sess('b', 'approval', 'api-tests'), sess('c', 'working', 'docs')];
    const { sb } = setup({ others: () => others, calledSessionId: 'a' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sb.digests()[0]).toMatch(/"build-fix"[\s\S]*Other sessions[\s\S]*2 open, 1 working, 1 needs the user: "api-tests"/);
  });
});

describe('pause (Part 2)', () => {
  it('drops the Gemini line, holds every update, and says one catch-up note on resume', async () => {
    const { sb, call, bus, set } = setup();
    await vi.advanceTimersByTimeAsync(0);
    sb.emit({ type: 'session.input_transcript.delta', delta: 'fix the build please', start_ms: 0, end_ms: 500 });
    await call.setPaused(true);
    expect(sb.suspended).toBe(1);
    expect(call.pauseState()).toEqual({ paused: true, pausedAt: expect.any(Number) });
    set([sess('a', 'waiting', 'build-fix')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sb.said()).toEqual([]);
    await call.setPaused(false);
    expect(sb.resumes).toHaveLength(1);
    expect(sb.resumes[0]()).toMatch(/fix the build please/);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(sb.said()).toEqual(['While paused: "build-fix" has finished.']);
    expect(call.pauseState()).toEqual({ paused: false, pausedAt: null });
  });

  it('says nothing on resume when nothing happened', async () => {
    const { sb, call } = setup();
    await call.setPaused(true);
    await call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(sb.said()).toEqual([]);
  });

  it('moves updates still waiting for the person to stop into the catch-up', async () => {
    const { sb, call, bus, set } = setup();
    await vi.advanceTimersByTimeAsync(0);
    sb.emit({ type: 'session.input_transcript.delta', delta: 'and then', start_ms: 0, end_ms: 100 });
    set([sess('a', 'approval', 'build-fix')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(2_000); // announced, but held by the gate: the person was just talking
    await call.setPaused(true);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(sb.said()).toEqual([]);
    await call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(sb.said()).toEqual(['While paused: "build-fix" needs the user\'s answer.']);
  });

  it('the idle hang-up does not apply while paused; the paused limit does', async () => {
    const { sb, call } = setup({ idleMs: 60_000 });
    const ended = vi.fn();
    call.onEnded(ended);
    await call.setPaused(true);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(call.isActive()).toBe(true);
    await vi.advanceTimersByTimeAsync(PAUSED_MAX_MS);
    expect(call.isActive()).toBe(false);
    expect(ended).toHaveBeenCalledWith('paused_limit');
    expect(sb.closed).toBe(true);
  });

  it('a resume that cannot reopen the line ends the call', async () => {
    const { sb, call } = setup();
    sb.resumeResult = Promise.reject(new Error('no line'));
    const ended = vi.fn();
    call.onEnded(ended);
    await call.setPaused(true);
    await call.setPaused(false);
    expect(call.isActive()).toBe(false);
    expect(ended).toHaveBeenCalledWith('connection_lost');
  });

  it('a spoken "pause the call" pauses on the Mac too, after the voice has said so', async () => {
    const { sb, call } = setup();
    sb.emit({ type: 'session.input_transcript.delta', delta: 'Pause the call.', start_ms: 0, end_ms: 500 });
    await vi.advanceTimersByTimeAsync(1_600);
    expect(call.takeControl()).toBe('pause');
    expect(sb.suspended).toBe(0);
    await vi.advanceTimersByTimeAsync(COMMAND_PAUSE_GRACE_MS);
    expect(sb.suspended).toBe(1);
    expect(call.pauseState().paused).toBe(true);
  });

  it('a pause asked for while the line is still reopening pauses again once it is back', async () => {
    const { sb, call } = setup();
    await call.setPaused(true);
    let reopen: (how: 'resumed') => void = () => {};
    sb.resumeResult = new Promise((r) => { reopen = r; });
    const resumed = call.setPaused(false);
    await call.setPaused(true);
    reopen('resumed');
    await resumed;
    await vi.advanceTimersByTimeAsync(0);
    expect(call.pauseState().paused).toBe(true);
    expect(sb.suspended).toBe(2);
  });

  it('leaves out of the catch-up what is no longer true', async () => {
    const { sb, call, bus, set } = setup();
    await vi.advanceTimersByTimeAsync(0);
    await call.setPaused(true);
    set([sess('a', 'approval', 'build-fix')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    set([sess('a', 'working', 'build-fix')]); // answered on the screen meanwhile
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    await call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(sb.said()).toEqual([]);
  });

  it('never says the voice\'s own "Paused…" again in the catch-up', async () => {
    const { sb, call } = setup();
    sb.emit({ type: 'session.input_transcript.delta', delta: 'Pause the call.', start_ms: 0, end_ms: 500 });
    sb.emit({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'd1', target: 'client' } });
    // The person keeps talking, so the answer is still held by the turn gate when the Mac pauses.
    for (let t = 1_000; t <= COMMAND_PAUSE_GRACE_MS + 2_000; t += 1_000) {
      await vi.advanceTimersByTimeAsync(1_000);
      sb.emit({ type: 'session.input_transcript.delta', delta: ' um', start_ms: t, end_ms: t + 100 });
    }
    expect(call.pauseState().paused).toBe(true);
    await call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(sb.said().filter((t) => t.startsWith('While paused'))).toEqual([]);
  });

  it('asks the Voice central no finish summary while paused, and does not even read which sessions it touched', async () => {
    const touched = vi.fn(() => new Map([['a', 'T1']]));
    const { ask, call, bus, set } = setup({ touched });
    await vi.advanceTimersByTimeAsync(0);
    await call.setPaused(true);
    set([sess('a', 'waiting', 'build-fix')]);
    bus.fire();
    touched.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ask).not.toHaveBeenCalled();
    expect(touched).not.toHaveBeenCalled();
  });

  it('builds no digest for its suspended line while paused, and sends the current one on resume', async () => {
    const { sb, call, bus, set } = setup();
    await vi.advanceTimersByTimeAsync(0);
    const before = sb.digests().length;
    await call.setPaused(true);
    set([sess('a', 'approval', 'build-fix')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sb.digests()).toHaveLength(before);
    await call.setPaused(false);
    expect(sb.digests()).toHaveLength(before + 1);
    expect(sb.digests().at(-1)).toMatch(/build-fix/);
  });

  it('asks the Voice central to read a remote answer only once the call is back', async () => {
    let remote: ((end: { computer: string; sessionTitle: string; key: string; state: string }) => void) | null = null;
    const { sb, call, ask } = setup({ onRemoteAsk: (l) => { remote = l; return () => { remote = null; }; } });
    ask.mockResolvedValue('The build session says the release is notarizing.');
    await vi.advanceTimersByTimeAsync(0);
    await call.setPaused(true);
    remote!({ computer: 'macmini', sessionTitle: 'Build', key: 'ask-0123456789abcdef', state: 'answered' });
    remote!({ computer: 'macmini', sessionTitle: 'Build', key: 'ask-fedcba9876543210', state: 'stopped' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ask).not.toHaveBeenCalled();
    await call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(ask).toHaveBeenCalledTimes(1);
    const said = sb.said().join(' ');
    expect(said).toMatch(/notarizing/);
    expect(said).toMatch(/was stopped there/);
  });

  it('pausing twice or resuming a live call does nothing', async () => {
    const { sb, call } = setup();
    await call.setPaused(false);
    expect(sb.resumes).toHaveLength(0);
    await call.setPaused(true);
    await call.setPaused(true);
    expect(sb.suspended).toBe(1);
  });
});

describe('alert levels decide what a call says (Part 4)', () => {
  it('never says a change of a silent or quiet session; says an urgent one first', async () => {
    const { sb, bus, set } = setup();
    set([
      sess('q', 'working', 'quiet-one', { spoken: 'never' }),
      sess('n', 'working', 'normal-one', { spoken: 'pause' }),
      sess('u', 'working', 'urgent-one', { spoken: 'first' }),
    ]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    sb.sent = [];
    sb.emit({ type: 'session.input_transcript.delta', delta: 'so the plan is', start_ms: 0, end_ms: 100 });
    set([
      sess('q', 'approval', 'quiet-one', { spoken: 'never' }),
      sess('n', 'waiting', 'normal-one', { spoken: 'pause' }),
      sess('u', 'input', 'urgent-one', { spoken: 'first' }),
    ]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000 + QUIET_MS);
    expect(sb.said()).toEqual([
      'AASC update: "urgent-one" needs the user\'s answer.',
      'AASC update: "normal-one" has finished.',
    ]);
  });

  it('a quiet session this call gave work to is not summarized aloud', async () => {
    const { ask, bus, set } = setup({ touched: () => new Map([['q', 'T1']]) });
    set([sess('q', 'working', 'quiet-one', { spoken: 'never' })]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    set([sess('q', 'waiting', 'quiet-one', { spoken: 'never' })]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('two calls are kept apart (Part 3)', () => {
  function two() {
    const bus = broadcaster();
    let all: DigestSession[] = [sess('s1', 'working', 'build-fix'), sess('s2', 'working', 'api-tests')];
    const mk = (id: string) => {
      const sb = new PausableSideband();
      const ask = vi.fn(async () => `answer from ${id}`);
      const call = startVoiceCall({
        sideband: sb, brain: { ask }, isLocal: true, onSessionsChanged: bus.on,
        sessions: () => all.filter((s) => s.sessionId === id),
      });
      return { sb, ask, call };
    };
    return { a: mk('s1'), b: mk('s2'), bus, set: (next: DigestSession[]) => { all = next; } };
  }

  it('words on A never reach B\'s transcript or brain', async () => {
    const { a, b } = two();
    a.sb.emit({ type: 'session.input_transcript.delta', delta: 'run the tests', start_ms: 0, end_ms: 500 });
    a.sb.emit({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'd1', target: 'client' } });
    await vi.advanceTimersByTimeAsync(1_000 + QUIET_MS);
    expect(a.ask).toHaveBeenCalledTimes(1);
    expect(b.ask).not.toHaveBeenCalled();
    expect(b.call.transcript()).toEqual([]);
    expect(b.sb.said()).toEqual([]);
    expect(a.sb.said()).toEqual(['answer from s1']);
  });

  it('a change of B\'s session is said only on B', async () => {
    const { a, b, bus, set } = two();
    set([sess('s1', 'working', 'build-fix'), sess('s2', 'approval', 'api-tests')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(b.sb.said()).toEqual(['AASC update: "api-tests" needs the user\'s answer.']);
    expect(a.sb.said()).toEqual([]);
  });

  it('A → B → A keeps A\'s transcript and held updates, with nothing from B', async () => {
    const { a, b, bus, set } = two();
    a.sb.emit({ type: 'session.input_transcript.delta', delta: 'hello A', start_ms: 0, end_ms: 100 });
    await a.call.setPaused(true); // switch to B
    b.sb.emit({ type: 'session.input_transcript.delta', delta: 'hello B', start_ms: 0, end_ms: 100 });
    set([sess('s1', 'waiting', 'build-fix'), sess('s2', 'approval', 'api-tests')]);
    bus.fire();
    await vi.advanceTimersByTimeAsync(5_000);
    await b.call.setPaused(true); // back to A
    await a.call.setPaused(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(a.call.transcript().map((l) => l.text)).toEqual(['hello A']);
    expect(a.sb.said()).toEqual(['While paused: "build-fix" has finished.']);
    expect(a.sb.resumes[0]()).not.toMatch(/hello B|api-tests/);
  });

  it('a spoken "pause the call" on A pauses only A', async () => {
    const { a, b } = two();
    a.sb.emit({ type: 'session.input_transcript.delta', delta: 'Pause the call.', start_ms: 0, end_ms: 500 });
    await vi.advanceTimersByTimeAsync(1_600 + COMMAND_PAUSE_GRACE_MS);
    expect(a.call.pauseState().paused).toBe(true);
    expect(b.call.pauseState().paused).toBe(false);
    expect(b.call.takeControl()).toBeNull();
    expect(b.sb.suspended).toBe(0);
  });
});
