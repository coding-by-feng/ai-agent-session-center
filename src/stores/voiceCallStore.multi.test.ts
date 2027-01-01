// voiceCallStore.multi.test.ts — several calls on the desktop (Dec 24 2026, voice-ui-spec Part 3). One is live; the
// rest are paused with their audio socket open and nothing sent. The microphone, sockets and server are fakes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useSessionStore } from './sessionStore';
import type { Session } from '@/types';
import { AASC_CALL_TARGET, useVoiceCallStore, setVoiceCallEnv, resetVoiceCallsForTests, callOfSession, DESKTOP_PROGRESS_POLL_MS } from './voiceCallStore';
import type { AudioEnv, MediaStreamLike } from '../../mobile/shell/src/voiceAudio';
import type { HttpRequest } from '../../mobile/shell/src/http';

interface FakeLine { track: { enabled: boolean; stop: ReturnType<typeof vi.fn> }; silent: boolean; socketClosed: boolean; emit(e: unknown): void }

function fakeAudio() {
  const lines: FakeLine[] = [];
  const env = (): AudioEnv => {
    let onMessage: ((text: string) => void) | null = null;
    const track = { enabled: true, stop: vi.fn() };
    const stream: MediaStreamLike = { getAudioTracks: () => [track], getTracks: () => [track] };
    const line: FakeLine = { track, silent: false, socketClosed: false, emit: (e) => onMessage?.(JSON.stringify(e)) };
    lines.push(line);
    return {
      getMicrophone: async () => stream,
      capture: () => ({ stop: () => {} }),
      createPlayer: () => ({ play: () => {}, clear: () => {}, setSilent: (s: boolean) => { line.silent = s; }, stop: () => {} }),
      openSocket: () => ({
        send: () => {},
        close: () => { line.socketClosed = true; },
        onOpen: (l: () => void) => { queueMicrotask(l); },
        onMessage: (l: (text: string) => void) => { onMessage = l; },
        onClose: () => {},
      }),
    };
  };
  return { lines, env };
}

type Answer = (req: HttpRequest) => { status: number; data: unknown };

function server(extra: Answer = () => ({ status: 200, data: { success: true } })) {
  let n = 0;
  const sent: HttpRequest[] = [];
  const http = {
    request: vi.fn(async (req: HttpRequest) => {
      sent.push(req);
      if (req.url.endsWith('/api/voice/call') && req.method === 'POST') {
        n += 1;
        return { status: 201, data: { success: true, data: { callId: `call_${n}`, ticket: 'tk', audioPath: `/api/voice/call/call_${n}/audio` } } };
      }
      return extra(req);
    }),
  };
  return { http, sent };
}

const A = { sessionId: 's-a', title: 'API tests' };
const B = { sessionId: 's-b', title: 'Build fix' };

let audio = fakeAudio();
let clock = 1_000;

beforeEach(() => {
  resetVoiceCallsForTests();
  audio = fakeAudio();
  clock = 1_000;
});
afterEach(() => {
  resetVoiceCallsForTests();
  vi.useRealTimers();
});

function use(answer?: Answer) {
  const srv = server(answer);
  setVoiceCallEnv({ rtcEnv: () => audio.env(), http: srv.http, origin: () => 'http://localhost:3333', now: () => clock });
  return srv;
}

const keyOf = (sessionId: string) => callOfSession(useVoiceCallStore.getState().calls, sessionId)!.key;

describe('several calls', () => {
  it('a second call pauses the first here (mic off, voice silent), keeps it, and becomes the current one', async () => {
    use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    const { calls, currentKey } = useVoiceCallStore.getState();
    const a = callOfSession(calls, 's-a')!;
    const b = callOfSession(calls, 's-b')!;
    expect(a).toMatchObject({ phase: 'live', paused: true, callId: 'call_1', pausedAt: 1_000 });
    expect(b).toMatchObject({ phase: 'live', paused: false, callId: 'call_2' });
    expect(currentKey).toBe(b.key);
    expect(audio.lines[0].track.enabled).toBe(false);
    expect(audio.lines[0].silent).toBe(true);
    expect(audio.lines[0].socketClosed).toBe(false);
    // Paused on the desktop: its mic is let go (no open mic per paused call; voiceAudio releaseMicWhenPaused).
    expect(audio.lines[0].track.stop).toHaveBeenCalled();
    expect(audio.lines[1].track.enabled).toBe(true);
    expect(audio.lines[1].track.stop).not.toHaveBeenCalled();
    // The flat fields mirror the current call.
    expect(useVoiceCallStore.getState()).toMatchObject({ target: B, callId: 'call_2', paused: false });
  });

  it('keeps each call’s lines and mute to itself', async () => {
    use();
    await useVoiceCallStore.getState().start(A);
    audio.lines[0].emit({ t: 'tr', role: 'you', delta: 'run the api tests' });
    useVoiceCallStore.getState().toggleMute();
    await useVoiceCallStore.getState().start(B);
    audio.lines[1].emit({ t: 'tr', role: 'you', delta: 'fix the build' });
    const { calls } = useVoiceCallStore.getState();
    expect(callOfSession(calls, 's-a')!.lines.map((l) => l.text)).toEqual(['run the api tests']);
    expect(callOfSession(calls, 's-b')!.lines.map((l) => l.text)).toEqual(['fix the build']);
    expect(callOfSession(calls, 's-a')!.muted).toBe(true);
    expect(callOfSession(calls, 's-b')!.muted).toBe(false);
  });

  it('switching resumes that call on the server; the mic moves to it and the other is paused here', async () => {
    const { sent } = use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    clock = 5_000;
    await useVoiceCallStore.getState().switchTo(keyOf('s-a'));
    expect(sent.some((r) => r.url.endsWith('/api/voice/call/call_1/pause') && (r.body as { paused: boolean }).paused === false)).toBe(true);
    const { calls, currentKey } = useVoiceCallStore.getState();
    expect(currentKey).toBe(keyOf('s-a'));
    expect(callOfSession(calls, 's-a')).toMatchObject({ paused: false, pausedAt: null });
    expect(callOfSession(calls, 's-b')).toMatchObject({ paused: true, pausedAt: 5_000 });
    expect(audio.lines[0].track.enabled).toBe(true);
    expect(audio.lines[1].track.enabled).toBe(false);
  });

  it('Pause tells the server; a resume the server could not make ends that call and lets go of its line', async () => {
    const { sent } = use((req) => (req.url.endsWith('/pause') && (req.body as { paused: boolean }).paused === false
      ? { status: 502, data: { success: false, code: 'resume_failed', error: 'x' } }
      : { status: 200, data: { success: true } }));
    await useVoiceCallStore.getState().start(A);
    useVoiceCallStore.getState().togglePause();
    expect(sent.at(-1)).toMatchObject({ url: 'http://localhost:3333/api/voice/call/call_1/pause', body: { paused: true } });
    await useVoiceCallStore.getState().switchTo(keyOf('s-a'));
    const a = callOfSession(useVoiceCallStore.getState().calls, 's-a')!;
    expect(a.phase).toBe('ended');
    expect(a.message).toMatch(/couldn’t resume/);
    expect(audio.lines[0].socketClosed).toBe(true);
  });

  it('starting a session that already has a paused call switches to it instead of a second call', async () => {
    const { sent } = use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    await useVoiceCallStore.getState().start(A);
    expect(sent.filter((r) => r.url.endsWith('/api/voice/call')).length).toBe(2);
    expect(useVoiceCallStore.getState().currentKey).toBe(keyOf('s-a'));
  });

  it('a refused start gives the mic back to the call that was live', async () => {
    let refuse = false;
    const srv = server();
    const http = {
      request: vi.fn(async (req: HttpRequest) => {
        if (refuse && req.url.endsWith('/api/voice/call')) return { status: 429, data: { success: false, error: 'Too many calls started just now. Try again in a minute.' } };
        return srv.http.request(req);
      }),
    };
    setVoiceCallEnv({ rtcEnv: () => audio.env(), http, origin: () => 'http://localhost:3333', now: () => clock });
    await useVoiceCallStore.getState().start(A);
    refuse = true;
    await useVoiceCallStore.getState().start(B);
    const { calls } = useVoiceCallStore.getState();
    expect(callOfSession(calls, 's-a')).toMatchObject({ phase: 'live', paused: false });
    expect(callOfSession(calls, 's-b')).toMatchObject({ phase: 'failed', message: 'Too many calls started just now. Try again in a minute.' });
    expect(audio.lines[0].track.enabled).toBe(true);
  });

  it('follows the server’s live-call list: what a call waits on, a pause made elsewhere, a call that ended', async () => {
    vi.useFakeTimers();
    let list: unknown[] = [];
    use((req) => (req.url.endsWith('/api/voice/active-calls')
      ? { status: 200, data: { success: true, data: { calls: list } } }
      : { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [] } } }));
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    const base = { startedAt: 1, centralId: undefined, pausedForMs: null, pausedAt: null };
    list = [
      { ...base, callId: 'call_1', target: { sessionId: 's-a', title: 'API tests' }, paused: true, pausedAt: 1, pausedForMs: 10, live: false, waiting: 'approval' },
      { ...base, callId: 'call_2', target: { sessionId: 's-b', title: 'Build fix' }, paused: true, pausedAt: 1, pausedForMs: 10, live: false, waiting: null },
    ];
    clock = 9_000;
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    let calls = useVoiceCallStore.getState().calls;
    expect(callOfSession(calls, 's-a')!.waiting).toBe('approval');
    expect(callOfSession(calls, 's-b')).toMatchObject({ paused: true });
    expect(audio.lines[1].track.enabled).toBe(false);
    list = [list[0]];
    clock = 12_000;
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    calls = useVoiceCallStore.getState().calls;
    expect(callOfSession(calls, 's-b')!.phase).toBe('ended');
    expect(audio.lines[1].socketClosed).toBe(true);
  });

  // Contract (Dec 24 2026): a switch over 35 s answers 504 timeout and may still finish; re-read the live-call list.
  describe('a switch the server could not finish in time (504)', () => {
    const summary = (callId: string, sessionId: string, paused: boolean) => ({
      callId, target: { sessionId, title: sessionId }, paused, pausedAt: paused ? 1 : null, pausedForMs: paused ? 10 : null,
      live: !paused, waiting: null, startedAt: 1,
    });

    function switchServer() {
      let release: (() => void) | null = null;
      let list: unknown[] = [];
      const lists: number[] = [];
      const srv = server();
      const http = {
        request: vi.fn(async (req: HttpRequest) => {
          if (req.url.endsWith('/api/voice/active-calls')) {
            lists.push(clock);
            return { status: 200, data: { success: true, data: { calls: list } } };
          }
          if (req.url.endsWith('/call_1/pause') && (req.body as { paused: boolean }).paused === false) {
            await new Promise<void>((r) => { release = r; });
            return { status: 504, data: { success: false, code: 'timeout', error: 'x' } };
          }
          if (req.url.includes('/progress')) return { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [] } } };
          return srv.http.request(req);
        }),
      };
      setVoiceCallEnv({ rtcEnv: () => audio.env(), http, origin: () => 'http://localhost:3333', now: () => clock });
      return { setList: (l: unknown[]) => { list = l; }, answer: () => release?.(), lists, waiting: () => release !== null };
    }

    it('re-reads the live-call list at once and follows it: the switch finished', async () => {
      const srv = switchServer();
      await useVoiceCallStore.getState().start(A);
      await useVoiceCallStore.getState().start(B);
      clock = 5_000;
      const done = useVoiceCallStore.getState().switchTo(keyOf('s-a'));
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      srv.setList([summary('call_1', 's-a', false), summary('call_2', 's-b', true)]);
      clock = 40_000;
      const before = srv.lists.length;
      srv.answer();
      await done;
      expect(srv.lists.length).toBe(before + 1);
      const { calls } = useVoiceCallStore.getState();
      expect(callOfSession(calls, 's-a')).toMatchObject({ phase: 'live', paused: false });
      expect(audio.lines[0].track.enabled).toBe(true);
    });

    it('re-reads the live-call list at once and follows it: the call stayed paused', async () => {
      const srv = switchServer();
      await useVoiceCallStore.getState().start(A);
      await useVoiceCallStore.getState().start(B);
      clock = 5_000;
      const done = useVoiceCallStore.getState().switchTo(keyOf('s-a'));
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      srv.setList([summary('call_1', 's-a', true), summary('call_2', 's-b', false)]);
      clock = 40_000;
      srv.answer();
      await done;
      const { calls } = useVoiceCallStore.getState();
      expect(callOfSession(calls, 's-a')).toMatchObject({ phase: 'live', paused: true });
      expect(audio.lines[0].track.enabled).toBe(false);
    });

    it('a list read while the switch is still waiting does not undo it', async () => {
      vi.useFakeTimers();
      const srv = switchServer();
      await useVoiceCallStore.getState().start(A);
      await useVoiceCallStore.getState().start(B);
      clock = 5_000;
      void useVoiceCallStore.getState().switchTo(keyOf('s-a'));
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      // Mid-switch the server still reports the old state.
      srv.setList([summary('call_1', 's-a', true), summary('call_2', 's-b', false)]);
      clock = 9_000;
      await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
      expect(srv.lists.length).toBeGreaterThan(0); // the poll did read the list
      const calls = useVoiceCallStore.getState().calls;
      expect(callOfSession(calls, 's-a')).toMatchObject({ paused: false });
      expect(callOfSession(calls, 's-b')).toMatchObject({ paused: true });
      expect(audio.lines[0].track.enabled).toBe(true);
      srv.answer();
    });
  });

  // Code review (Dec 24 2026): races between this window's own changes and the poll of the live-call list.
  describe('review: the poll never undoes what this window just did', () => {
    const row = (callId: string, sessionId: string, paused: boolean) => ({
      callId, target: { sessionId, title: sessionId }, paused, pausedAt: paused ? 1 : null, pausedForMs: paused ? 10 : null,
      live: !paused, waiting: null, startedAt: 1,
    });

    it('a spoken "pause the call" holds through the Mac’s grace (the list still says live for a few seconds)', async () => {
      vi.useFakeTimers();
      let control: string | undefined = 'pause';
      let list: unknown[] = [];
      use((req) => {
        if (req.url.endsWith('/api/voice/active-calls')) return { status: 200, data: { success: true, data: { calls: list } } };
        if (req.url.includes('/progress')) {
          const data = { central: null, tasks: [], replies: [], ...(control ? { control } : {}) };
          control = undefined;
          return { status: 200, data: { success: true, data } };
        }
        return { status: 200, data: { success: true } };
      });
      await useVoiceCallStore.getState().start(A);
      list = [row('call_1', 's-a', false)]; // the Mac pauses its side only after the voice says "Paused…"
      // Polls through the grace (5.5 s): the list still says live, the call stays paused here.
      for (let i = 0; i < 3; i += 1) {
        clock += DESKTOP_PROGRESS_POLL_MS;
        await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
        expect(callOfSession(useVoiceCallStore.getState().calls, 's-a')).toMatchObject({ paused: true });
        expect(audio.lines[0].track.enabled).toBe(false);
      }
    });

    it('a list asked at the same moment as a change here does not undo it (changedAt >= askedAt)', async () => {
      vi.useFakeTimers();
      let list: unknown[] = [];
      use((req) => (req.url.endsWith('/api/voice/active-calls')
        ? { status: 200, data: { success: true, data: { calls: list } } }
        : { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [] } } }));
      await useVoiceCallStore.getState().start(A);
      clock = 7_000;
      list = [row('call_1', 's-a', false)];
      useVoiceCallStore.getState().togglePause();
      await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS); // asked at 7 000, the same ms as the pause
      expect(callOfSession(useVoiceCallStore.getState().calls, 's-a')).toMatchObject({ paused: true });
    });

    function slowStartServer() {
      let release: (() => void) | null = null;
      let list: unknown[] = [];
      let n = 0;
      const http = {
        request: vi.fn(async (req: HttpRequest) => {
          if (req.url.endsWith('/api/voice/active-calls')) return { status: 200, data: { success: true, data: { calls: list } } };
          if (req.url.includes('/progress')) return { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [] } } };
          if (req.url.endsWith('/api/voice/call') && req.method === 'POST') {
            n += 1;
            if (n === 2) await new Promise<void>((r) => { release = r; });
            return { status: 201, data: { success: true, data: { callId: `call_${n}`, ticket: 'tk', audioPath: `/api/voice/call/call_${n}/audio` } } };
          }
          return { status: 200, data: { success: true } };
        }),
      };
      setVoiceCallEnv({ rtcEnv: () => audio.env(), http, origin: () => 'http://localhost:3333', now: () => clock });
      return { setList: (l: unknown[]) => { list = l; }, answer: () => release?.(), waiting: () => release !== null };
    }

    it('a poll while a new call is still being set up does not bring the old one back', async () => {
      vi.useFakeTimers();
      const srv = slowStartServer();
      await useVoiceCallStore.getState().start(A);
      srv.setList([row('call_1', 's-a', false)]); // the Mac pauses A only once POST /call answers
      const starting = useVoiceCallStore.getState().start(B);
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      clock = 5_000;
      await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
      expect(callOfSession(useVoiceCallStore.getState().calls, 's-a')).toMatchObject({ paused: true });
      expect(audio.lines[0].track.enabled).toBe(false);
      srv.setList([row('call_1', 's-a', true), row('call_2', 's-b', false)]);
      srv.answer();
      await starting;
      const { calls, currentKey } = useVoiceCallStore.getState();
      expect(currentKey).toBe(keyOf('s-b'));
      expect(callOfSession(calls, 's-b')).toMatchObject({ phase: 'live', paused: false });
    });

    it('a switch made while a new call is being set up wins: the new call starts paused', async () => {
      const srv = slowStartServer();
      await useVoiceCallStore.getState().start(A);
      const starting = useVoiceCallStore.getState().start(B);
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      clock = 5_000;
      await useVoiceCallStore.getState().switchTo(keyOf('s-a'));
      srv.answer();
      await starting;
      const { calls, currentKey } = useVoiceCallStore.getState();
      expect(currentKey).toBe(keyOf('s-a'));
      expect(callOfSession(calls, 's-a')).toMatchObject({ phase: 'live', paused: false });
      expect(callOfSession(calls, 's-b')).toMatchObject({ phase: 'live', paused: true });
    });

    it('a call that comes up after the current one moved for another reason still goes live', async () => {
      const srv = slowStartServer();
      await useVoiceCallStore.getState().start(A);
      useVoiceCallStore.getState().end(keyOf('s-a'));
      useVoiceCallStore.getState().clearCall(keyOf('s-a'));
      const starting = useVoiceCallStore.getState().start(B);
      await vi.waitFor(() => expect(srv.waiting()).toBe(true));
      useVoiceCallStore.setState({ currentKey: null }); // the panel let go of it (not a switch)
      srv.answer();
      await starting;
      expect(callOfSession(useVoiceCallStore.getState().calls, 's-b')).toMatchObject({ phase: 'live', paused: false });
    });
  });

  describe('review: the live call keeps its panel after a failed start', () => {
    it('a refused start (no reason given) hands current back to the live call', async () => {
      let refuse = false;
      const srv = server();
      const http = {
        request: vi.fn(async (req: HttpRequest) => {
          if (refuse && req.url.endsWith('/api/voice/call')) return { status: 500, data: { success: false } };
          return srv.http.request(req);
        }),
      };
      setVoiceCallEnv({ rtcEnv: () => audio.env(), http, origin: () => 'http://localhost:3333', now: () => clock });
      await useVoiceCallStore.getState().start(A);
      refuse = true;
      await useVoiceCallStore.getState().start(B);
      const st = useVoiceCallStore.getState();
      expect(st.currentKey).toBe(keyOf('s-a'));
      expect(st.phase).toBe('live');
      expect(st.target).toEqual(A);
      // The failure stays on its own session's CALL tab, in generic words (the server said nothing).
      expect(callOfSession(st.calls, 's-b')).toMatchObject({ phase: 'failed', message: expect.stringMatching(/call/i) });
    });

    it('dismissing a failed current call moves current to the live one', async () => {
      use();
      await useVoiceCallStore.getState().start(A);
      const a = keyOf('s-a');
      const failed = { ...useVoiceCallStore.getState().calls[a], key: 'f1', callId: null, target: B, phase: 'failed' as const, message: 'x', endedAt: clock };
      useVoiceCallStore.setState({ calls: { ...useVoiceCallStore.getState().calls, f1: failed }, currentKey: 'f1' });
      useVoiceCallStore.getState().dismiss('f1');
      expect(useVoiceCallStore.getState().currentKey).toBe(a);
    });
  });

  it('ending one call leaves the others; the current call moves to one still open', async () => {
    use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    useVoiceCallStore.getState().end();
    useVoiceCallStore.getState().clearCall();
    const { calls, currentKey } = useVoiceCallStore.getState();
    expect(callOfSession(calls, 's-b')).toBeUndefined();
    expect(currentKey).toBe(keyOf('s-a'));
    expect(callOfSession(calls, 's-a')).toMatchObject({ phase: 'live', paused: true });
  });
});

// Jan 2 2027: the Calls list still said "Global 2" after that session was renamed "Magic Village".
describe('a called session that is renamed', () => {
  const named = (sessionId: string, title: string) => ({ sessionId, title, status: 'idle' }) as unknown as Session;
  afterEach(() => useSessionStore.setState({ sessions: new Map() }));

  it('shows its new name on its open and ended calls, and leaves the other calls and their state alone', async () => {
    use();
    useSessionStore.setState({ sessions: new Map([['s-a', named('s-a', A.title)], ['s-b', named('s-b', B.title)]]) });
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    const before = callOfSession(useVoiceCallStore.getState().calls, 's-a');
    useSessionStore.setState({ sessions: new Map([['s-a', named('s-a', A.title)], ['s-b', named('s-b', 'Magic Village')]]) });
    const { calls, target } = useVoiceCallStore.getState();
    expect(target).toEqual({ sessionId: 's-b', title: 'Magic Village' });
    expect(callOfSession(calls, 's-b')).toMatchObject({ phase: 'live', callId: 'call_2', paused: false });
    expect(callOfSession(calls, 's-a')).toBe(before);
    useVoiceCallStore.getState().end();
    useSessionStore.setState({ sessions: new Map([['s-b', named('s-b', 'Village site')]]) });
    expect(callOfSession(useVoiceCallStore.getState().calls, 's-b')).toMatchObject({ phase: 'ended', target: { title: 'Village site' } });
  });

  it('keeps the last name once its session left the list, and a Call AASC call keeps its own', async () => {
    use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(AASC_CALL_TARGET);
    useSessionStore.setState({ sessions: new Map([['other', named('other', 'Other')]]) });
    expect(Object.values(useVoiceCallStore.getState().calls).map((c) => c.target.title)).toEqual([A.title, 'AASC']);
  });
});

// Dec 29 2026: a Codex session gets its real id at its first prompt, often the first thing said on the call.
describe('a called session that gets a new id', () => {
  it('moves its open and ended calls to the new id, the corner panel included, and leaves the others', async () => {
    use();
    await useVoiceCallStore.getState().start(A);
    await useVoiceCallStore.getState().start(B);
    useVoiceCallStore.getState().migrateSession('s-b', 's-b2');
    const { calls, target } = useVoiceCallStore.getState();
    expect(target).toEqual({ sessionId: 's-b2', title: 'Build fix' });
    expect(callOfSession(calls, 's-b')).toBeUndefined();
    expect(callOfSession(calls, 's-b2')).toMatchObject({ phase: 'live', callId: 'call_2' });
    expect(callOfSession(calls, 's-a')).toMatchObject({ callId: 'call_1' });
    useVoiceCallStore.getState().end();
    useVoiceCallStore.getState().migrateSession('s-b2', 's-b3');
    expect(callOfSession(useVoiceCallStore.getState().calls, 's-b3')).toMatchObject({ phase: 'ended' });
  });

  it('calling it again after that goes to the same call, not to a second one', async () => {
    const srv = use();
    await useVoiceCallStore.getState().start(A);
    useVoiceCallStore.getState().migrateSession('s-a', 's-a2');
    await useVoiceCallStore.getState().start({ ...A, sessionId: 's-a2' });
    expect(srv.sent.filter((r) => r.method === 'POST' && r.url.endsWith('/api/voice/call'))).toHaveLength(1);
  });

  it('takes the new id from the live-call list when the update that announced it was missed', async () => {
    vi.useFakeTimers();
    use((req) => (req.url.endsWith('/api/voice/active-calls')
      ? { status: 200, data: { success: true, data: { calls: [{ callId: 'call_1', startedAt: 0, target: { sessionId: 's-a2', title: 'API tests' }, paused: false, pausedAt: null, pausedForMs: null, live: true, waiting: null }] } } }
      : { status: 200, data: { success: true } }));
    await useVoiceCallStore.getState().start(A);
    clock += 1;
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    expect(useVoiceCallStore.getState().target?.sessionId).toBe('s-a2');
  });

  it('keeps the new id when a list asked for before the move answers after it', async () => {
    vi.useFakeTimers();
    let answer: (v: { status: number; data: unknown }) => void = () => {};
    const srv = server();
    const http = { request: vi.fn((req: HttpRequest) => (req.url.endsWith('/api/voice/active-calls')
      ? new Promise<{ status: number; data: unknown }>((r) => { answer = r; })
      : srv.http.request(req))) };
    setVoiceCallEnv({ rtcEnv: () => audio.env(), http, origin: () => 'http://localhost:3333', now: () => clock });
    await useVoiceCallStore.getState().start(A);
    clock += 1;
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    clock += 1;
    useVoiceCallStore.getState().migrateSession('s-a', 's-a2');
    answer({ status: 200, data: { success: true, data: { calls: [{ callId: 'call_1', startedAt: 0, target: { sessionId: 's-a', title: 'API tests' }, paused: false, pausedAt: null, pausedForMs: null, live: true, waiting: null }] } } });
    await vi.advanceTimersByTimeAsync(1);
    expect(useVoiceCallStore.getState().target?.sessionId).toBe('s-a2');
  });
});
