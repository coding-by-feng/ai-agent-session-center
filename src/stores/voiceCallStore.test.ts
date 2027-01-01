// voiceCallStore.test.ts — the desktop's voice call (Dec 2 2026). The microphone, peer and server are fakes:
// nothing here opens a real device or reaches a server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AASC_CALL_TARGET, useVoiceCallStore, setVoiceCallEnv, stampLines, reconcileAdded, DESKTOP_PROGRESS_POLL_MS, DESKTOP_TRANSCRIPT_LINES, type CallAddedChip } from './voiceCallStore';
import type { AudioEnv, MediaStreamLike } from '../../mobile/shell/src/voiceAudio';
import type { HttpRequest } from '../../mobile/shell/src/http';

function fakeRtc(opts: { micRefused?: boolean } = {}) {
  let onMessage: ((text: string) => void) | null = null;
  const track = { enabled: true, stop: vi.fn() };
  const stream: MediaStreamLike = { getAudioTracks: () => [track], getTracks: () => [track] };
  // The call's socket to this server (Dec 20 2026, Gemini via the server): opens at once, frames come through emit().
  const socket = { url: null as string | null, sent: [] as unknown[], close: vi.fn() };
  const env: AudioEnv = {
    getMicrophone: async () => { if (opts.micRefused) throw new Error('denied'); return stream; },
    capture: () => ({ stop: () => {} }),
    createPlayer: () => ({ play: () => {}, clear: () => {}, setSilent: () => {}, stop: () => {} }),
    openSocket: (url) => {
      socket.url = url;
      return {
        send: (text: string) => { socket.sent.push(JSON.parse(text)); },
        close: socket.close,
        onOpen: (l: () => void) => { queueMicrotask(l); },
        onMessage: (l: (text: string) => void) => { onMessage = l; },
        onClose: () => {},
      };
    },
  };
  return { env, track, socket, emit: (event: unknown) => onMessage?.(JSON.stringify(event)) };
}

function fakeHttp(answer: (req: HttpRequest) => { status: number; data: unknown }) {
  const sent: HttpRequest[] = [];
  return { sent, http: { request: vi.fn(async (req: HttpRequest) => { sent.push(req); return answer(req); }) } };
}

const TARGET = { sessionId: 's-kts', title: 'KTS review' };
const ok = (req: HttpRequest) => {
  if (req.url.endsWith('/api/voice/call')) return { status: 201, data: { success: true, data: { callId: 'call_1', ticket: 'tk', audioPath: '/api/voice/call/call_1/audio' } } };
  if (req.url.endsWith('/progress')) {
    return { status: 200, data: { success: true, data: { central: { title: 'KTS review', state: 'working', step: null, elapsedMs: 0 }, tasks: [], replies: [{ at: 5, text: 'All tests pass.' }] } } };
  }
  return { status: 200, data: { success: true } };
};

beforeEach(() => {
  useVoiceCallStore.getState().end();
  useVoiceCallStore.getState().clearCall();
});
afterEach(() => vi.useRealTimers());

describe('useVoiceCallStore', () => {
  it('starts a call to the session: the session id goes to this server, then the audio socket opens with the ticket', async () => {
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp(ok);
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http, origin: () => 'http://localhost:3333', now: () => 1000 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'http://localhost:3333/api/voice/call', body: { audio: 'pcm16', sessionId: 's-kts' } });
    expect(rtc.socket.url).toBe('ws://localhost:3333/api/voice/call/call_1/audio?ticket=tk');
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'live', callId: 'call_1', target: TARGET, startedAt: 1000 });
  });

  it('shows the transcript, then the session’s own replies and state from the progress poll', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    rtc.emit({ t: 'tr', role: 'you', delta: 'run the tests' });
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    const s = useVoiceCallStore.getState();
    expect(s.lines.map((l) => [l.role, l.text])).toEqual([['you', 'run the tests'], ['central', 'All tests pass.']]);
    expect(s.sessionState).toBe('working');
  });

  // Dec 15 2026: a spoken "pause the call" comes back in the progress answer, once.
  it('pauses when the Mac heard "pause the call", and only then', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    let control = true;
    const answer = (req: HttpRequest) => {
      if (!req.url.endsWith('/progress')) return ok(req);
      const data = { central: null, tasks: [], replies: [], ...(control ? { control: 'pause' } : {}) };
      control = false;
      return { status: 200, data: { success: true, data } };
    };
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(answer).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    expect(useVoiceCallStore.getState().paused).toBe(true);
    expect(rtc.track.enabled).toBe(false);
    useVoiceCallStore.getState().togglePause();
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS * 2);
    expect(useVoiceCallStore.getState().paused).toBe(false);
  });

  it('says what the server refused with, and tells the microphone refusal apart', async () => {
    const { http } = fakeHttp(() => ({ status: 409, data: { success: false, error: 'Only Claude Code and Codex sessions can be called.' } }));
    setVoiceCallEnv({ rtcEnv: () => fakeRtc().env, http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'failed', message: 'Only Claude Code and Codex sessions can be called.' });

    setVoiceCallEnv({ rtcEnv: () => fakeRtc({ micRefused: true }).env, http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState().message).toMatch(/can’t use the microphone/);
  });

  it('End tells the server, lets go of the microphone and stops polling; Mute turns the mic track off', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp(ok);
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http, origin: () => 'http://localhost:3333', now: () => 0 });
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
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => clock });
    await useVoiceCallStore.getState().start(TARGET);
    rtc.emit({ t: 'tr', role: 'you', delta: 'run ' });
    clock = 200;
    rtc.emit({ t: 'tr', role: 'you', delta: 'the tests' });
    clock = 300;
    rtc.emit({ t: 'tr', role: 'aasc', delta: 'Asking.' });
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
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    useVoiceCallStore.getState().setMinimized(true);
    useVoiceCallStore.getState().end();
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'ended', minimized: false });
    useVoiceCallStore.getState().setMinimized(true);
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState().minimized).toBe(false);
  });
});

describe('＋ Add: what goes with the next question (Dec 8 2026)', () => {
  const file = (name: string, type = 'image/png') => new File(['bytes'], name, { type });

  async function liveCall(opts: { pending?: () => { id: string; kind: string; name: string }[]; upload?: (f: File, signal?: AbortSignal) => Promise<unknown> } = {}) {
    let clock = 1_000;
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp((req) => {
      if (req.url.endsWith('/progress')) {
        return { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [], pending: opts.pending?.() ?? [] } } };
      }
      return ok(req);
    });
    const uploads: File[] = [];
    let n = 0;
    const revoked: string[] = [];
    setVoiceCallEnv({
      rtcEnv: () => rtc.env, http, origin: () => 'http://localhost:3333', now: () => clock,
      upload: async (_callId, f, signal) => {
        uploads.push(f);
        if (opts.upload) return opts.upload(f, signal) as never;
        n += 1;
        return { ok: true, item: { id: `att${n}`, kind: 'photo', name: f.name } };
      },
      previewOf: (f) => (f.type.startsWith('image/') ? `blob:${f.name}` : null),
      revokePreview: (url) => revoked.push(url),
    });
    await useVoiceCallStore.getState().start(TARGET);
    return { sent, uploads, revoked, tick: (ms: number) => { clock += ms; } };
  }

  it('shows a chip at once, ready with the server’s id once uploaded', async () => {
    const { uploads } = await liveCall();
    await useVoiceCallStore.getState().addFiles([file('screenshot-14-05-09.png'), file('spec.pdf', 'application/pdf')]);
    expect(uploads.map((f) => f.name)).toEqual(['screenshot-14-05-09.png', 'spec.pdf']);
    expect(useVoiceCallStore.getState().added.map((c) => [c.name, c.state, c.id, c.preview])).toEqual([
      ['screenshot-14-05-09.png', 'ready', 'att1', 'blob:screenshot-14-05-09.png'],
      ['spec.pdf', 'ready', 'att2', null],
    ]);
  });

  it('refuses past ten, and keeps a failure with its reason until ✕', async () => {
    const { uploads } = await liveCall();
    await useVoiceCallStore.getState().addFiles(Array.from({ length: 11 }, (_v, i) => file(`p${i}.png`)));
    const chips = useVoiceCallStore.getState().added;
    expect(uploads).toHaveLength(10);
    expect(chips[10]).toMatchObject({ state: 'failed', message: 'Your next question already carries 10 things.' });
    useVoiceCallStore.getState().removeAdded(chips[10].key);
    expect(useVoiceCallStore.getState().added).toHaveLength(10);
  });

  it('✕ on a ready chip takes it back from the server and frees its thumbnail', async () => {
    const { sent, revoked } = await liveCall();
    await useVoiceCallStore.getState().addFiles([file('a.png')]);
    const [chip] = useVoiceCallStore.getState().added;
    useVoiceCallStore.getState().removeAdded(chip.key);
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', url: 'http://localhost:3333/api/voice/call/call_1/attach/att1' });
    expect(revoked).toEqual(['blob:a.png']);
  });

  it('✕ while still uploading cancels it, and takes it back if it landed anyway', async () => {
    let land: (v: unknown) => void = () => {};
    let cancel: AbortSignal | undefined;
    const { sent } = await liveCall({ upload: (_f, signal) => { cancel = signal; return new Promise((r) => { land = r; }); } });
    const adding = useVoiceCallStore.getState().addFiles([file('slow.mov', 'video/quicktime')]);
    useVoiceCallStore.getState().removeAdded(useVoiceCallStore.getState().added[0].key);
    expect(cancel?.aborted).toBe(true);
    land({ ok: true, item: { id: 'att9', kind: 'video', name: 'slow.mov' } });
    await adding;
    expect(useVoiceCallStore.getState().added).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', url: 'http://localhost:3333/api/voice/call/call_1/attach/att9' });
  });

  it('clears a chip once the server no longer holds it (a question took it), but not one newer than the answer', async () => {
    vi.useFakeTimers();
    let pending: { id: string; kind: string; name: string }[] = [{ id: 'att1', kind: 'photo', name: 'a.png' }];
    const call = await liveCall({ pending: () => pending });
    await useVoiceCallStore.getState().addFiles([file('a.png')]);
    call.tick(10);
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    expect(useVoiceCallStore.getState().added).toHaveLength(1);
    pending = [];
    call.tick(10);
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    expect(useVoiceCallStore.getState().added).toEqual([]);
  });

  it('drops every chip when the call ends, and adds nothing to a call that is not live', async () => {
    const { revoked } = await liveCall();
    await useVoiceCallStore.getState().addFiles([file('a.png')]);
    useVoiceCallStore.getState().end();
    expect(useVoiceCallStore.getState().added).toEqual([]);
    expect(revoked).toEqual(['blob:a.png']);
    await useVoiceCallStore.getState().addFiles([file('b.png')]);
    expect(useVoiceCallStore.getState().added).toEqual([]);
  });
});

describe('reconcileAdded: the server’s pending list is the truth (Dec 8 2026)', () => {
  const ready = (id: string, readyAt = 1, name = `${id}.png`): CallAddedChip => ({ key: `k-${id}`, name, kind: 'photo', state: 'ready', id, message: null, preview: null, readyAt });
  let n = 0;
  const nextKey = () => `sync-${(n += 1)}`;

  it('a question took it: the chip goes; one ready after the read was asked for stays', () => {
    const r = reconcileAdded([ready('att1', 1), ready('att2', 50)], [], 10, new Set(), nextKey);
    expect(r.added.map((c) => c.id)).toEqual(['att2']);
    expect(r.dropped.map((c) => c.id)).toEqual(['att1']);
  });

  it('the session never answered and the server put them back: the chips come back, ready', () => {
    const r = reconcileAdded([], [{ id: 'att1', kind: 'file', name: 'spec.pdf' }], 10, new Set(), nextKey);
    expect(r.added).toMatchObject([{ id: 'att1', name: 'spec.pdf', state: 'ready', preview: null }]);
  });

  it('an upload that timed out here but landed there replaces its failed chip; a ✕’d id never comes back', () => {
    const failed: CallAddedChip = { key: 'f', name: 'big.mov', kind: null, state: 'failed', id: null, message: 'Can’t reach AASC right now.', preview: null, readyAt: null };
    const r = reconcileAdded([failed], [{ id: 'att3', kind: 'video', name: 'big.mov' }, { id: 'att4', kind: 'photo', name: 'gone.png' }], 10, new Set(['att4']), nextKey);
    expect(r.added.map((c) => [c.name, c.state])).toEqual([['big.mov', 'ready']]);
  });
});

describe('Pause, and a finished call\'s transcript (Dec 8 2026)', () => {
  function pausable() {
    const rtc = fakeRtc();
    const pause = vi.fn();
    rtc.env.createPlayer = () => ({ play: () => {}, clear: () => {}, setSilent: pause, stop: () => {} });
    return { rtc, pause };
  }

  it('Pause turns the mic off (CallAudioLine.setPaused also silences playback: voiceAudio.test.ts); Resume brings back what Mute said', async () => {
    const { rtc } = pausable();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    useVoiceCallStore.getState().toggleMute();
    useVoiceCallStore.getState().togglePause();
    expect(useVoiceCallStore.getState().paused).toBe(true);
    expect(rtc.track.enabled).toBe(false);
    useVoiceCallStore.getState().togglePause();
    // The desktop retakes the mic on resume (it let go of it while paused: releaseMicWhenPaused), a tick later.
    await new Promise((r) => setTimeout(r, 0));
    expect(useVoiceCallStore.getState()).toMatchObject({ paused: false, muted: true });
    expect(rtc.track.enabled).toBe(false); // still muted
    useVoiceCallStore.getState().toggleMute();
    expect(rtc.track.enabled).toBe(true);
  });

  it('does nothing unless live, and a new call or an end starts unpaused', async () => {
    useVoiceCallStore.getState().togglePause();
    expect(useVoiceCallStore.getState().paused).toBe(false);
    const { rtc } = pausable();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    useVoiceCallStore.getState().togglePause();
    useVoiceCallStore.getState().end();
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'ended', paused: false });
  });

  it('✕ on a finished call hides the panel only; the transcript stays until Close, and a new call opens the panel', async () => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fakeHttp(ok).http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    rtc.emit({ t: 'tr', role: 'you', delta: 'run the tests' });
    useVoiceCallStore.getState().dismiss(); // refused while live
    expect(useVoiceCallStore.getState().panelClosed).toBe(false);
    useVoiceCallStore.getState().end();
    useVoiceCallStore.getState().dismiss();
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'ended', panelClosed: true, target: TARGET });
    expect(useVoiceCallStore.getState().lines.map((l) => l.text)).toEqual(['run the tests']);
    useVoiceCallStore.getState().clearCall();
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'idle', target: null, lines: [], panelClosed: false });
  });
});

describe('Call AASC (Dec 9 2026)', () => {
  it('sends no session: the server hands the call to the Voice central', async () => {
    const rtc = fakeRtc();
    const { http, sent } = fakeHttp(ok);
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http, origin: () => 'http://localhost:3333', now: () => 1000 });
    await useVoiceCallStore.getState().start(AASC_CALL_TARGET);
    expect(sent[0]).toMatchObject({ url: 'http://localhost:3333/api/voice/call', body: { audio: 'pcm16' } });
    expect(sent[0].body).not.toHaveProperty('sessionId');
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'live', target: { sessionId: null, title: 'AASC' } });
  });
});


describe('the "Not sent yet" rows (Jan 2 2027)', () => {
  const held = (id: string, text = id) => ({ id, text, sending: false, files: [] });
  const live = async (answer: (req: HttpRequest) => { status: number; data: unknown } | undefined, rows: () => unknown[]) => {
    vi.useFakeTimers();
    const rtc = fakeRtc();
    const fake = fakeHttp((req) => answer(req) ?? (req.url.endsWith('/progress')
      ? { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [], rows: rows() } } } : ok(req)));
    setVoiceCallEnv({ rtcEnv: () => rtc.env, http: fake.http, origin: () => 'http://localhost:3333', now: () => 0 });
    await useVoiceCallStore.getState().start(TARGET);
    await vi.advanceTimersByTimeAsync(DESKTOP_PROGRESS_POLL_MS);
    return fake;
  };
  const shown = () => useVoiceCallStore.getState().rows.map((r) => r.text);

  it('edits, reorders and deletes at once, and asks the server', async () => {
    const { sent } = await live(() => undefined, () => [held('row1'), held('row2')]);
    expect(shown()).toEqual(['row1', 'row2']);
    const s = useVoiceCallStore.getState();
    s.editRow('row1', 'in blue');
    s.reorderRows(['row2', 'row1']);
    s.removeRow('row2');
    expect(shown()).toEqual(['in blue']);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.filter((r) => r.url.includes('/rows')).map((r) => [r.method, r.body])).toEqual([
      ['PUT', { text: 'in blue' }], ['PUT', { ids: ['row2', 'row1'] }], ['DELETE', undefined],
    ]);
  });

  it('Queue all: once, then gone; a refusal keeps them and says why', async () => {
    let rows: unknown[] = [held('row1')];
    let refuse = true;
    const { sent } = await live((req) => {
      if (!req.url.endsWith('/rows/send')) return undefined;
      if (refuse) return { status: 409, data: { success: false, error: 'The queue is full.' } };
      rows = [];
      return { status: 200, data: { success: true, data: {} } };
    }, () => rows);
    const first = useVoiceCallStore.getState().sendRows('queue');
    void useVoiceCallStore.getState().sendRows('queue');
    expect(useVoiceCallStore.getState().rowsSending).toBe('queue');
    await first;
    expect(sent.filter((r) => r.url.endsWith('/rows/send'))).toHaveLength(1);
    expect(useVoiceCallStore.getState()).toMatchObject({ rowsSending: null, rowsNotice: 'The queue is full.' });
    expect(shown()).toEqual(['row1']);
    refuse = false;
    await useVoiceCallStore.getState().sendRows('session');
    expect(sent.find((r) => r.url.endsWith('/rows/send') && (r.body as { to: string }).to === 'session')).toBeTruthy();
    expect(shown()).toEqual([]);
  });

  it('they go with the call', async () => {
    await live(() => undefined, () => [held('row1')]);
    useVoiceCallStore.getState().end();
    expect(shown()).toEqual([]);
  });
});
