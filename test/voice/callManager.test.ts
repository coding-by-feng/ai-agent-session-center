import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as callManagerModule from '../../server/voice/callManager.js';
import { CallBusyError, SWITCH_TIMEOUT_MS, SwitchTimeoutError, createCallManager, type CallManagerDeps } from '../../server/voice/callManager.js';

const MAC = { isLocal: true, key: '' };
const PHONE = { isLocal: false, key: 'lineage-phone' };
const OTHER_PHONE = { isLocal: false, key: 'lineage-other' };
import { LiveApiError } from '../../server/voice/liveApi.js';
import type { VoiceCall } from '../../server/voice/voiceCall.js';
import type { GeminiCall } from '../../server/voice/geminiLive.js';

function fakeCall(): VoiceCall & { fireEnded: (r: string) => void; ended: boolean; paused: boolean; failResume: boolean } {
  const listeners = new Set<(r: string) => void>();
  const call = {
    ended: false,
    paused: false,
    failResume: false,
    setPaused: vi.fn(async (p: boolean) => {
      if (!p && call.failResume) { call.fireEnded('connection_lost'); return; }
      call.paused = p;
    }),
    pauseState: () => ({ paused: call.paused, pausedAt: call.paused ? 1 : null }),
    isActive: () => !call.ended,
    end: vi.fn(() => { call.ended = true; for (const l of [...listeners]) l('close_requested'); }),
    onEnded: (l: (r: string) => void) => { listeners.add(l); return () => listeners.delete(l); },
    transcript: () => [],
    replies: () => [],
    busySince: () => null,
    fireEnded: (r: string) => { call.ended = true; for (const l of [...listeners]) l(r); },
  };
  return call;
}

/** A Gemini line whose setup succeeds (or is held/failed by the test through `ready`). */
function fakeLine(ready: Promise<void> = Promise.resolve()) {
  return { ready, close: vi.fn(), send: vi.fn(), onEvent: vi.fn(), onClose: vi.fn(), sendAudio: vi.fn(), onAudio: vi.fn(), onInterrupted: vi.fn(), onLineState: vi.fn() } as unknown as GeminiCall & { close: ReturnType<typeof vi.fn> };
}

function deps(over: Partial<CallManagerDeps> = {}) {
  const calls: ReturnType<typeof fakeCall>[] = [];
  let clock = 42;
  const d: CallManagerDeps = {
    apiKey: () => 'AIza-key-1234567890abcdefghij',
    voice: () => 'Kore',
    openLine: vi.fn(() => fakeLine()),
    startCall: vi.fn(() => { const c = fakeCall(); calls.push(c); return c; }),
    newId: (() => { let n = 0; return () => `call-${(n += 1)}`; })(),
    newTicket: (() => { let n = 0; return () => `ticket-${(n += 1)}`; })(),
    now: () => clock,
    ...over,
  };
  return { d, calls, tick: (ms: number) => { clock += ms; } };
}

/** A line whose setup the test settles. */
function heldLine() {
  let release: () => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const line = fakeLine(new Promise<void>((res, rej) => { release = res; fail = rej; }));
  return { line, release: () => release(), fail: (e: unknown) => fail(e) };
}

describe('createCallManager', () => {
  it('opens the Gemini line, waits for its setup, starts the call and answers its id and audio ticket', async () => {
    const { d } = deps();
    const m = createCallManager(d);
    await expect(m.start({ owner: MAC })).resolves.toEqual({ callId: 'call-1', ticket: 'ticket-1' });
    expect(d.openLine).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'AIza-key-1234567890abcdefghij', voice: 'Kore' }));
    expect(d.startCall).toHaveBeenCalledWith(expect.objectContaining({ owner: MAC, sideband: expect.anything() }));
    expect(m.calls()).toEqual([{ callId: 'call-1', startedAt: 42, owner: MAC, target: null, paused: false, pausedAt: null, live: true }]);
  });

  it('ends a removed phone’s calls, and nobody else’s', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    await m.start({ owner: OTHER_PHONE });
    await m.start({ owner: MAC });
    await m.start({ owner: PHONE });
    m.endFor('');
    expect(m.calls()).toHaveLength(4);
    m.endFor(PHONE.key);
    expect(m.calls().map((c) => c.callId)).toEqual(['call-2', 'call-3']);
    expect(calls.map((c) => c.ended)).toEqual([true, false, false, true]);
  });

  // Dec 20 2026: the device's audio socket proves itself with the ticket, once and only for a minute.
  it('gives the call\'s line once for its ticket, within the ticket\'s minute', async () => {
    const { d, calls, tick } = deps();
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    expect(m.claimAudio('call-1', 'wrong-ticket')).toBeNull();
    expect(m.claimAudio('call-9', 'ticket-1')).toBeNull();
    expect(m.claimAudio('call-1', '')).toBeNull();
    const got = m.claimAudio('call-1', 'ticket-1');
    expect(got?.call).toBe(calls[0]);
    expect(m.claimAudio('call-1', 'ticket-1')).toBeNull(); // used
    await m.start({ owner: PHONE });
    tick(60_001);
    expect(m.claimAudio('call-2', 'ticket-2')).toBeNull(); // expired
  });

  // Dec 20 2026 (review): a device that never opens its audio socket (app killed, offline) must not leave a paid line up.
  it('ends a call whose audio ticket was never used once the ticket runs out', async () => {
    vi.useFakeTimers();
    try {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: PHONE });
      vi.advanceTimersByTime(59_000);
      expect(calls[0].end).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2_000);
      expect(calls[0].end).toHaveBeenCalled();
      expect(m.calls()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a call whose ticket was used, and a second call has its own', async () => {
    vi.useFakeTimers();
    try {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: PHONE });
      expect(m.claimAudio('call-1', 'ticket-1')).not.toBeNull();
      vi.advanceTimersByTime(120_000);
      expect(calls[0].end).not.toHaveBeenCalled();
      await m.start({ owner: PHONE });
      expect(m.claimAudio('call-2', 'ticket-2')).not.toBeNull();
      vi.advanceTimersByTime(120_000);
      expect(calls[0].end).not.toHaveBeenCalled();
      expect(calls[1].end).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a new call\'s ticket never opens the old call', async () => {
    const { d } = deps();
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    await m.start({ owner: PHONE });
    expect(m.claimAudio('call-1', 'ticket-2')).toBeNull();
    expect(m.claimAudio('call-1', 'ticket-1')).not.toBeNull();
  });

  // Dec 24 2026: a phone or a Client keeps several calls, as this Mac does.
  it('a phone\'s new call pauses that phone\'s previous one, and the phone can go back to it', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    await m.start({ owner: PHONE });
    expect(calls[0].end).not.toHaveBeenCalled();
    expect(m.calls().map((c) => [c.callId, c.live])).toEqual([['call-1', false], ['call-2', true]]);
    await m.setPaused('call-1', PHONE, false);
    expect(m.calls().map((c) => [c.callId, c.live])).toEqual([['call-1', true], ['call-2', false]]);
  });

  it('forgets a call once it ends by itself', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: MAC });
    calls[0].fireEnded('remote_hangup');
    expect(m.calls()).toEqual([]);
  });

  // Dec 15 2026: every finished call goes to review (callRecords.ts); a failing save never touches the call.
  it('hands each ended call over for saving, and a failing save is only logged', async () => {
    const onCallEnded = vi.fn();
    const { d, calls } = deps({ onCallEnded });
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    calls[0].fireEnded('idle');
    expect(onCallEnded).toHaveBeenCalledWith(expect.objectContaining({ callId: 'call-1', startedAt: 42, endedAt: 42, owner: PHONE, target: null, reason: 'idle' }));
    const broken = deps({ onCallEnded: () => { throw new Error('disk full'); } });
    const m2 = createCallManager(broken.d);
    await m2.start({ owner: MAC });
    expect(() => broken.calls[0].fireEnded('idle')).not.toThrow();
    expect(m2.calls()).toEqual([]);
  });

  it('end(id) ends only the current call', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: MAC });
    expect(m.end('nope', MAC)).toBe(false);
    expect(m.end('call-1', MAC)).toBe(true);
    expect(calls[0].end).toHaveBeenCalled();
  });

  it("a phone may end only its own call; this Mac may end any", async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: PHONE });
    expect(m.end('call-1', OTHER_PHONE)).toBe(false);
    expect(m.end('call-1', { isLocal: false, key: '' })).toBe(false);
    expect(calls[0].end).not.toHaveBeenCalled();
    expect(m.end('call-1', PHONE)).toBe(true);
    await m.start({ owner: PHONE });
    expect(m.end('call-2', MAC)).toBe(true);
  });

  it('a call to one session is told about that session, not the Voice central (Dec 2 2026)', async () => {
    const { d } = deps();
    const m = createCallManager(d);
    const target = { sessionId: 's-kts', title: 'KTS' };
    await m.start({ owner: MAC, target });
    expect(d.openLine).toHaveBeenCalledWith(expect.objectContaining({ instructions: expect.stringContaining('"KTS"') }));
    expect(d.startCall).toHaveBeenCalledWith(expect.objectContaining({ target }));
    expect(m.calls()[0]).toMatchObject({ target });
  });

  it('adds this caller\'s vocabulary to the instructions, and a failing vocabulary costs only the vocabulary (Dec 8 2026)', async () => {
    const vocabulary = vi.fn(() => 'Words and names the user often says: AASC.');
    const { d } = deps({ vocabulary });
    const m = createCallManager(d);
    const target = { sessionId: 's-kts', title: 'KTS' };
    await m.start({ owner: PHONE, target });
    expect(vocabulary).toHaveBeenCalledWith(PHONE, target);
    expect(d.openLine).toHaveBeenCalledWith(expect.objectContaining({ instructions: expect.stringMatching(/"KTS"[\s\S]*often says: AASC\.$/) }));

    const broken = deps({ vocabulary: () => { throw new Error('db gone'); } });
    await expect(createCallManager(broken.d).start({ owner: MAC })).resolves.toMatchObject({ ticket: 'ticket-1' });
  });

  it('callFor gives the call and its start only to whoever may control it (Nov 22 2026)', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    expect(m.callFor('call-1', PHONE)).toBeNull();
    await m.start({ owner: PHONE });
    expect(m.callFor('call-1', PHONE)).toEqual({ call: calls[0], startedAt: 42, target: null });
    expect(m.callFor('call-1', MAC)).toEqual({ call: calls[0], startedAt: 42, target: null });
    expect(m.callFor('call-1', OTHER_PHONE)).toBeNull();
    expect(m.callFor('call-9', PHONE)).toBeNull();
    calls[0].fireEnded('remote_hangup');
    expect(m.callFor('call-1', PHONE)).toBeNull();
  });

  it('refuses a second start while one is still being set up, so no call is left unowned', async () => {
    const held = heldLine();
    const release = held.release;
    const { d, calls } = deps({ openLine: vi.fn(() => held.line) });
    const m = createCallManager(d);
    const first = m.start({ owner: PHONE });
    await expect(m.start({ owner: MAC })).rejects.toBeInstanceOf(CallBusyError);
    release();
    await first;
    expect(calls).toHaveLength(1);
    expect(m.calls().map((c) => c.callId)).toEqual(['call-1']);
  });

  it('a refused setup leaves the call in progress alone', async () => {
    const { d, calls } = deps();
    const m = createCallManager(d);
    await m.start({ owner: MAC });
    const refused = fakeLine(Promise.reject(new LiveApiError('bad_request', 1007, 'bad voice')));
    (d.openLine as ReturnType<typeof vi.fn>).mockReturnValueOnce(refused);
    await expect(m.start({ owner: PHONE })).rejects.toBeInstanceOf(LiveApiError);
    expect(refused.close).toHaveBeenCalled();
    expect(calls[0].end).not.toHaveBeenCalled();
    expect(m.calls().map((c) => c.callId)).toEqual(['call-1']);
  });

  it('a call whose setup finishes after close() is ended at once', async () => {
    const held = heldLine();
    const { d, calls } = deps({ openLine: vi.fn(() => held.line) });
    const m = createCallManager(d);
    const first = m.start({ owner: MAC });
    m.close();
    held.release();
    await expect(first).rejects.toThrow(/shutting down/);
    expect(calls[0].end).toHaveBeenCalled();
    expect(m.calls()).toEqual([]);
  });

  it('passes a Gemini failure through and starts nothing', async () => {
    const { d } = deps({ openLine: vi.fn(() => fakeLine(Promise.reject(new LiveApiError('access', 1008, 'x')))) });
    const m = createCallManager(d);
    await expect(m.start({ owner: MAC })).rejects.toBeInstanceOf(LiveApiError);
    expect(d.startCall).not.toHaveBeenCalled();
    expect(m.calls()).toEqual([]);
  });

  describe('several calls (Dec 24 2026)', () => {
    it('a new call from this Mac pauses its live call instead of ending it', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.start({ owner: MAC, target: { sessionId: 's1', title: 'build-fix' } });
      expect(calls[0].end).not.toHaveBeenCalled();
      expect(calls[0].setPaused).toHaveBeenCalledWith(true);
      expect(m.calls().map((c) => [c.callId, c.live])).toEqual([['call-1', false], ['call-2', true]]);
    });

    // Dec 24 2026 (user decision): no cap on calls. Exactly one is live; any number wait paused.
    it('keeps any number of calls on this Mac: six started, all kept, one live, five paused', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      for (let i = 0; i < 6; i += 1) await m.start({ owner: MAC });
      expect(d.openLine).toHaveBeenCalledTimes(6);
      expect(m.calls().map((c) => [c.callId, c.live, c.paused])).toEqual([
        ['call-1', false, true], ['call-2', false, true], ['call-3', false, true],
        ['call-4', false, true], ['call-5', false, true], ['call-6', true, false],
      ]);
      expect(calls.every((c, i) => c.ended === false && c.paused === (i < 5))).toBe(true);
    });

    it('has no call limit left: no MAX_CALLS, no TooManyCallsError, no 409 too_many_calls', () => {
      expect('MAX_CALLS' in callManagerModule).toBe(false);
      expect('TooManyCallsError' in callManagerModule).toBe(false);
      for (const f of ['server/voice/callManager.ts', 'server/voice/voiceRouter.ts']) {
        expect(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')).not.toMatch(/too_many_calls|TooManyCalls|MAX_CALLS/);
      }
    });

    it('keeps at most one call live on this computer: resuming one pauses the other', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.start({ owner: MAC });
      await expect(m.setPaused('call-1', MAC, false)).resolves.toEqual({ paused: false, active: true });
      expect(calls[1].setPaused).toHaveBeenCalledWith(true);
      expect(m.calls().filter((c) => c.live).map((c) => c.callId)).toEqual(['call-1']);
      await expect(m.setPaused('call-1', MAC, true)).resolves.toEqual({ paused: true, active: true });
      expect(m.calls().filter((c) => c.live)).toEqual([]);
    });

    it('a phone\'s call pauses this Mac\'s live call, and the other way round', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.start({ owner: PHONE });
      expect(calls[0].setPaused).toHaveBeenCalledWith(true);
      expect(calls[0].end).not.toHaveBeenCalled();
      await m.setPaused('call-1', MAC, false);
      expect(calls[1].setPaused).toHaveBeenCalledWith(true);
    });

    it('two resumes at once still leave one call live (a reopening call is not live yet)', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.start({ owner: MAC });
      await m.setPaused('call-2', MAC, true);
      // Reopening a line takes a while: the call stays paused until it is back.
      for (const c of calls) {
        c.setPaused.mockImplementation(async (p: boolean) => {
          if (!p) await new Promise((r) => setTimeout(r, 5));
          c.paused = p;
        });
      }
      await Promise.all([m.setPaused('call-1', MAC, false), m.setPaused('call-2', MAC, false)]);
      expect(m.calls().filter((c) => c.live).map((c) => c.callId)).toEqual(['call-2']);
    });

    it('a switch that never settles times out and never locks later switches or starts', async () => {
      vi.useFakeTimers();
      try {
        const { d, calls } = deps();
        const m = createCallManager(d);
        await m.start({ owner: MAC });
        await m.start({ owner: MAC });
        calls[0].setPaused.mockImplementation((p: boolean) => (p ? Promise.resolve() : new Promise<void>(() => {})));
        const stuck = m.setPaused('call-1', MAC, false);
        const caught = stuck.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(SWITCH_TIMEOUT_MS + 1);
        expect(await caught).toBeInstanceOf(SwitchTimeoutError);
        await expect(m.setPaused('call-2', MAC, true)).resolves.toEqual({ paused: true, active: true });
        await expect(m.start({ owner: MAC })).resolves.toMatchObject({ callId: 'call-3' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('pause is only for whoever may control the call', async () => {
      const { d } = deps();
      const m = createCallManager(d);
      await m.start({ owner: PHONE });
      await expect(m.setPaused('call-1', OTHER_PHONE, true)).resolves.toBeNull();
      await expect(m.setPaused('call-9', MAC, true)).resolves.toBeNull();
      await expect(m.setPaused('call-1', PHONE, true)).resolves.toEqual({ paused: true, active: true });
    });

    it('a resume that fails reports the call ended and forgets it', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.setPaused('call-1', MAC, true);
      calls[0].failResume = true;
      await expect(m.setPaused('call-1', MAC, false)).resolves.toEqual({ paused: false, active: false });
      expect(m.calls()).toEqual([]);
    });

    it('each call keeps its own ticket and its own unused-ticket timer', async () => {
      vi.useFakeTimers();
      try {
        const { d, calls } = deps();
        const m = createCallManager(d);
        await m.start({ owner: MAC });
        await m.start({ owner: MAC });
        expect(m.claimAudio('call-1', 'ticket-2')).toBeNull();
        expect(m.claimAudio('call-2', 'ticket-2')?.call).toBe(calls[1]);
        vi.advanceTimersByTime(62_000);
        expect(calls[0].end).toHaveBeenCalled(); // call-1's ticket was never used
        expect(calls[1].end).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('end and close act per call', async () => {
      const { d, calls } = deps();
      const m = createCallManager(d);
      await m.start({ owner: MAC });
      await m.start({ owner: MAC });
      expect(m.end('call-1', MAC)).toBe(true);
      expect(calls[1].end).not.toHaveBeenCalled();
      expect(m.calls().map((c) => c.callId)).toEqual(['call-2']);
      m.close();
      expect(calls[1].end).toHaveBeenCalled();
    });
  });

  it('refuses to start without a key', async () => {
    const { d } = deps({ apiKey: () => null });
    await expect(createCallManager(d).start({ owner: MAC })).rejects.toThrow(/key/);
  });
});
