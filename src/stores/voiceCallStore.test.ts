// voiceCallStore.test.ts — the desktop's voice call (Dec 2 2026). The microphone, peer and server are fakes:
// nothing here opens a real device or reaches a server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useVoiceCallStore, setVoiceCallEnv, stampLines, DESKTOP_PROGRESS_POLL_MS, DESKTOP_TRANSCRIPT_LINES } from './voiceCallStore';
import type { RtcEnv, PeerLike, ChannelLike, MediaStreamLike } from '../../mobile/shell/src/voiceRtc';
import type { HttpRequest } from '../../mobile/shell/src/http';

function fakeRtc(opts: { micRefused?: boolean } = {}) {
  let onMessage: ((e: { data?: unknown }) => void) | null = null;
  const track = { enabled: true, stop: vi.fn() };
  const stream: MediaStreamLike = { getAudioTracks: () => [track], getTracks: () => [track] };
  const peer: PeerLike = {
    localDescription: { sdp: 'v=0 offer' },
    iceGatheringState: 'complete',
    connectionState: 'new',
    addTrack: vi.fn(),
    createDataChannel: (): ChannelLike => ({ addEventListener: (_t, l) => { onMessage = l; }, close: vi.fn() }),
    createOffer: async () => ({ type: 'offer', sdp: 'v=0 offer' }),
    setLocalDescription: async () => {},
    setRemoteDescription: vi.fn(async () => {}),
    addEventListener: vi.fn(),
    close: vi.fn(),
  };
  const env: RtcEnv = {
    getMicrophone: async () => { if (opts.micRefused) throw new Error('denied'); return stream; },
    createPeer: () => peer,
    playRemote: () => Object.assign(() => {}, {}),
  };
  return { env, track, peer, emit: (event: unknown) => onMessage?.({ data: JSON.stringify(event) }) };
}

function fakeHttp(answer: (req: HttpRequest) => { status: number; data: unknown }) {
  const sent: HttpRequest[] = [];
  return { sent, http: { request: vi.fn(async (req: HttpRequest) => { sent.push(req); return answer(req); }) } };
}

const TARGET = { sessionId: 's-kts', title: 'KTS review' };
const ok = (req: HttpRequest) => {
  if (req.url.endsWith('/api/voice/call')) return { status: 201, data: { success: true, data: { callId: 'call_1', sdp: 'v=0 answer' } } };
  if (req.url.endsWith('/progress')) {
    return { status: 200, data: { success: true, data: { central: { title: 'KTS review', state: 'working', step: null, elapsedMs: 0 }, tasks: [], replies: [{ at: 5, text: 'All tests pass.' }] } } };
  }
  return { status: 200, data: { success: true } };
};

beforeEach(() => {
  useVoiceCallStore.getState().end();
  useVoiceCallStore.getState().dismiss();
});
afterEach(() => vi.useRealTimers());

describe('useVoiceCallStore', () => {
  it('starts a call to the session: the offer and session id go to this server, the answer to the peer', async () => {
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp(ok);
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http, origin: () => 'http://localhost:3333', now: () => 1000 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'http://localhost:3333/api/voice/call', body: { sdp: 'v=0 offer', sessionId: 's-kts' } });
    expect(rtc.peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0 answer' });
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'live', callId: 'call_1', target: TARGET, startedAt: 1000 });
  });

  it('shows the transcript, then the session’s own replies and state from the progress poll', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => '', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    rtc.emit({ type: 'session.input_transcript.delta', delta: 'run the tests' });
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    const s = useVoiceCallStore.getState();
    expect(s.lines.map((l) => [l.role, l.text])).toEqual([['you', 'run the tests'], ['central', 'All tests pass.']]);
    expect(s.sessionState).toBe('working');
  });

  it('says what the server refused with, and tells the microphone refusal apart', async () => {
    const { http } = fakeHttp(() => ({ status: 409, data: { success: false, error: 'Only Claude Code and Codex sessions can be called.' } }));
    setVoiceCallEnv({ rtcEnv: () => fakeRtc().env, http, origin: () => '', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'failed', message: 'Only Claude Code and Codex sessions can be called.' });

    setVoiceCallEnv({ rtcEnv: () => fakeRtc({ micRefused: true }).env, http, origin: () => '', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState().message).toMatch(/can’t use the microphone/);
  });

  it('End tells the server, lets go of the microphone and stops polling; Mute turns the mic track off', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp(ok);
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http, origin: () => '', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    useVoiceCallStore.getState().toggleMute();
    expect(rtc.track.enabled).toBe(false);
    useVoiceCallStore.getState().end();
    expect(sent.some((r) => r.url.endsWith('/api/voice/call/call_1/end'))).toBe(true);
    expect(rtc.track.stop).toHaveBeenCalled();
    const before = sent.length;
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS * 2);
    expect(sent.length).toBe(before);
    expect(useVoiceCallStore.getState().phase).toBe('ended');
  });

  it('stamps each line with when it began, and a line that grows keeps its first time (Dec 3 2026)', async () => {
    let clock = 100;
    const rtc = fakeRtc();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => '', now: () => clock });
    await useVoiceCallStore.getState().start(TARGET);
    rtc.emit({ type: 'session.input_transcript.delta', delta: 'run ' });
    clock = 200;
    rtc.emit({ type: 'session.input_transcript.delta', delta: 'the tests' });
    clock = 300;
    rtc.emit({ type: 'session.output_transcript.delta', delta: 'Asking.' });
    expect(useVoiceCallStore.getState().lines.map((l) => [l.text, l.at])).toEqual([['run the tests', 100], ['Asking.', 300]]);
  });
});

describe('stampLines', () => {
  it('keeps the time of unchanged lines and gives new ones now; the desktop keeps far more than the phone’s 40', () => {
    const prev = [{ role: 'you' as const, text: 'a', at: 1 }];
    expect(stampLines(prev, [prev[0], { role: 'central', text: 'b' }], 9)).toEqual([prev[0], { role: 'central', text: 'b', at: 9 }]);
    expect(DESKTOP_TRANSCRIPT_LINES).toBeGreaterThan(40);
  });
});

describe('minimized (Dec 3 2026)', () => {
  it('End opens a folded panel again, and a new call starts open', async () => {
    const rtc = fakeRtc();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => '', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    useVoiceCallStore.getState().setMinimized(true);
    useVoiceCallStore.getState().end();
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'ended', minimized: false });
    useVoiceCallStore.getState().setMinimized(true);
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState().minimized).toBe(false);
  });
});
