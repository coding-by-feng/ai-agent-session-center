import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createCallWiring, PROGRESS_POLL_MS, type CallHost, type LineResult } from './callWiring.js';
import type { HttpRequest } from './http.js';
import type { CallAudio, CallBubble, CallLayer, NativeAudioSocket, NativeCallAudio } from './native.js';
import type { SavedMac } from './savedMacs.js';
import type { Screen } from './ui/screen.js';
import type { AudioEnv } from './voiceAudio.js';
import type { CallSocket } from './native.js';
import type { CallAddHandlers } from './ui/callAddSheet.js';
import { CALL_FILE_MAX_BYTES } from './callAdd.js';
import { candidates, pinFor } from './connectionPlan.js';

const mac = { id: 'm1', name: 'Mac mini' } as SavedMac;

/** The call's socket to the Mac (Dec 20 2026, Gemini via the Mac), as the native CallSocket behaves. */
class FakePeer implements CallSocket {
  url: string | null = null;
  pin: string | null | undefined = undefined;
  closed = false;
  sent: unknown[] = [];
  private openListener: (() => void) | null = null;
  private messageListener: ((text: string) => void) | null = null;
  private closeListener: ((code: number) => void) | null = null;
  send(text: string): void { this.sent.push(JSON.parse(text)); }
  close(): void { this.closed = true; }
  onOpen(l: () => void): void { this.openListener = l; queueMicrotask(() => this.openListener?.()); }
  onMessage(l: (text: string) => void): void { this.messageListener = l; }
  onClose(l: (code: number) => void): void { this.closeListener = l; }
  /** A frame from the Mac. */
  event(e: unknown): void { this.messageListener?.(JSON.stringify(e)); }
  drop(): void { this.closeListener?.(1006); }
}

/** The app's call layer, as the native plugins behave: one page, shown or hidden, its URL kept. */
class FakeLayer implements CallLayer {
  url: string | null = null;
  visible = false;
  canShow = true;
  shown: string[] = [];
  bubbles: CallBubble[] = [];
  private listener: ((url: string | null, asked: string | null) => void) | null = null;
  async show(url: string, bubble: CallBubble): Promise<boolean> {
    if (!this.canShow) return false;
    this.shown.push(url);
    if (!this.url || new URL(this.url).origin !== new URL(url).origin) this.url = url;
    this.visible = true;
    this.bubbles.push(bubble);
    return true;
  }
  async hide(): Promise<string | null> { this.visible = false; return this.url; }
  async close(): Promise<string | null> { const was = this.url; this.visible = false; this.url = null; return was; }
  bubble(b: CallBubble): void { this.bubbles.push(b); }
  onExpand(l: (url: string | null, asked: string | null) => void): void { this.listener = l; }
  /** The person browses the Mac's page. */
  go(path: string): void { this.url = new URL(path, this.url ?? 'http://mac:3334').toString(); }
  /** The bubble is tapped (the native side hides itself first). */
  tap(): void { this.visible = false; this.listener?.(this.url, null); }
  /** The page tries to open the app's own page (Call this session). */
  ask(url: string): void { this.visible = false; this.listener?.(this.url, url); }
}

/** The app's background audio (Dec 15 2026), as the native plugins behave. */
class FakeAudio implements CallAudio {
  starts = 0;
  stops = 0;
  allow = true;
  private interruption: ((began: boolean) => void) | null = null;
  private end: (() => void) | null = null;
  async start(): Promise<boolean> { this.starts += 1; return this.allow; }
  stop(): void { this.stops += 1; }
  onInterruption(l: (began: boolean) => void): void { this.interruption = l; }
  onEnd(l: () => void): void { this.end = l; }
  interrupt(began: boolean): void { this.interruption?.(began); }
  tapEnd(): void { this.end?.(); }
}

/** The app's own call sound (iOS, Dec 27 2026). */
class FakeNative implements NativeCallAudio {
  answer: 'on' | 'denied' | 'failed' = 'on';
  retried = 0;
  retryWorks = true;
  closes = 0;
  sound: Array<{ mic: boolean; voice: boolean }> = [];
  peer = new FakePeer();
  private heard: ((heard: boolean) => void) | null = null;
  async open(): Promise<'on' | 'denied' | 'failed'> { return this.answer; }
  async retry(): Promise<boolean> { this.retried += 1; return this.retryWorks; }
  close(): void { this.closes += 1; }
  openSocket(url: string, pin: string | null): NativeAudioSocket {
    this.peer.url = url;
    this.peer.pin = pin;
    return Object.assign(this.peer, { setAudio: (on: { mic: boolean; voice: boolean }) => { this.sound.push(on); } });
  }
  onMicrophone(l: (heard: boolean) => void): void { this.heard = l; }
  hears(heard: boolean): void { this.heard?.(heard); }
}

function setup(over: {
  native?: FakeNative;
  openLine?: () => Promise<LineResult>; callStatus?: number; callData?: unknown; mic?: boolean; progress?: () => { status: number; data: unknown } | Promise<{ status: number; data: unknown }>; layer?: FakeLayer; audio?: FakeAudio;
  respond?: (req: HttpRequest) => { status: number; data: unknown } | undefined;
} = {}) {
  let screen: Screen = { name: 'macs', notice: null };
  const peer = new FakePeer();
  const requests: HttpRequest[] = [];
  const track = { enabled: true, stop: vi.fn() };
  const env: AudioEnv = {
    getMicrophone: vi.fn(async () => {
      if (over.mic === false) throw new Error('denied');
      return { getAudioTracks: () => [track], getTracks: () => [track] };
    }),
    capture: () => ({ stop: () => {} }),
    createPlayer: () => ({ play: () => {}, clear: () => {}, setSilent: () => {}, stop: () => {} }),
    openSocket: (url, pin) => { peer.url = url; peer.pin = pin; return peer; },
  };
  const host: CallHost = {
    requester: {
      request: vi.fn(async (req: HttpRequest) => {
        requests.push(req);
        if (req.url.endsWith('/api/voice/call')) {
          return { status: over.callStatus ?? 201, data: over.callData ?? { success: true, data: { callId: 'call_1', ticket: 'tk', audioPath: '/api/voice/call/call_1/audio' } } };
        }
        if (req.url.endsWith('/progress')) return over.progress?.() ?? { status: 404, data: {} };
        return over.respond?.(req) ?? { status: 200, data: {} };
      }),
    },
    macs: () => [mac],
    setMacs: vi.fn(),
    openLine: over.openLine ?? (async () => ({ ok: true, line: { origin: 'http://mac:3334', token: 't' } })),
    screen: () => screen,
    show: (next) => { screen = next; },
    update: (patch) => { screen = { ...screen, ...patch } as Screen; },
    backToMac: vi.fn(),
    rtcEnv: () => env,
    now: () => 1_000,
    layer: over.layer ?? null,
    audio: over.audio ?? null,
    nativeAudio: over.native ?? null,
    setCookie: vi.fn(async () => undefined),
    openAddSheet: vi.fn((handlers: CallAddHandlers) => { sheets.push(handlers); return { close: () => sheetClosed.push(handlers) }; }),
    openRowSheet: vi.fn((_text: string, handlers: { save(text: string): void; onClosed(): void }) => { rowSheets.push(handlers); return { close: () => handlers.onClosed() }; }),
    readFile: vi.fn(async (f: Blob) => `b64:${(f as File).name}`),
  };
  const rowSheets: Array<{ save(text: string): void; onClosed(): void }> = [];
  const sheets: CallAddHandlers[] = [];
  const sheetClosed: CallAddHandlers[] = [];
  const wiring = createCallWiring(host);
  return { rowSheets, wiring, host, peer, requests, track, sheets, sheetClosed, screen: () => screen as Extract<Screen, { name: 'call' }> };
}

describe('createCallWiring', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('signs in, asks the Mac for a call, opens its audio socket with the ticket and goes live', async () => {
    const t = setup();
    await t.wiring.start(mac, '/?session=a');
    expect(t.requests[0]).toMatchObject({ url: 'http://mac:3334/api/voice/call', body: { audio: 'pcm16' } });
    expect(t.peer.url).toBe('ws://mac:3334/api/voice/call/call_1/audio?ticket=tk');
    expect(t.peer.pin).toBeNull();
    expect(t.screen()).toMatchObject({ name: 'call', macId: 'm1', back: '/?session=a', phase: 'live', startedAt: 1_000 });
  });

  // Dec 27 2026: on iOS the sound runs in the app, so it goes on when the web page is asleep.
  describe('with the app\'s own sound', () => {
    it('never opens the page\'s microphone, and lets the phone\'s go when the call ends', async () => {
      const native = new FakeNative();
      const audio = new FakeAudio();
      const t = setup({ native, audio });
      await t.wiring.start(mac, '/');
      expect(t.host.nativeAudio).toBe(native);
      expect(t.track.enabled).toBe(true);
      expect(native.peer.url).toBe('ws://mac:3334/api/voice/call/call_1/audio?ticket=tk');
      expect(native.sound).toEqual([{ mic: true, voice: true }]);
      expect(t.peer.url).toBeNull();
      expect(audio.starts).toBe(0);
      expect(t.screen().phase).toBe('live');
      t.wiring.actions.endCall();
      expect(native.closes).toBe(1);
    });

    it('a refused microphone fails the call before the Mac is asked', async () => {
      const native = new FakeNative();
      native.answer = 'denied';
      const t = setup({ native });
      await t.wiring.start(mac, '/');
      expect(t.screen()).toMatchObject({ phase: 'failed', message: expect.stringMatching(/microphone/) });
      expect(t.requests).toEqual([]);
    });

    it('a phone call pauses it; Resume turns the sound back on', async () => {
      const native = new FakeNative();
      const audio = new FakeAudio();
      const t = setup({ native, audio });
      await t.wiring.start(mac, '/');
      audio.interrupt(true);
      expect(t.screen().paused).toBe(true);
      t.wiring.actions.togglePause();
      expect(native.sound).toEqual([{ mic: true, voice: true }, { mic: false, voice: false }, { mic: true, voice: true }]);
    });

    it('an alarm while the call connects leaves it paused, never live with no sound', async () => {
      const native = new FakeNative();
      const audio = new FakeAudio();
      const t = setup({ native, audio });
      const openSocket = native.openSocket.bind(native);
      native.openSocket = (url, pin) => {
        const s = openSocket(url, pin);
        audio.interrupt(true);
        audio.interrupt(false);
        return s;
      };
      await t.wiring.start(mac, '/');
      expect(t.screen()).toMatchObject({ phase: 'live', paused: true });
      expect(t.requests.some((r) => r.url.endsWith('/pause'))).toBe(true);
      t.wiring.actions.togglePause();
      expect(t.screen().paused).toBe(false);
      expect(native.sound.at(-1)).toEqual({ mic: true, voice: true });
    });

    it('says when AASC can\'t hear, and Try again restarts the microphone', async () => {
      const native = new FakeNative();
      const t = setup({ native });
      await t.wiring.start(mac, '/');
      native.hears(false);
      expect(t.screen().micSilent).toBe(true);
      t.wiring.actions.toggleMute();
      expect(t.screen().micSilent).toBe(false);
      t.wiring.actions.toggleMute();
      expect(t.screen().micSilent).toBe(true);
      t.wiring.actions.retryMic();
      expect(native.retried).toBe(1);
      expect(t.screen().micSilent).toBe(false);
      native.retryWorks = false;
      t.wiring.actions.retryMic();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.screen().micSilent).toBe(true);
      native.hears(true);
      expect(t.screen().micSilent).toBe(false);
    });
  });

  // Dec 15 2026: background calls.
  describe('in the background', () => {
    it('keeps the audio going from the open mic to the end, once each', async () => {
      const audio = new FakeAudio();
      const t = setup({ audio });
      await t.wiring.start(mac, '/');
      expect(audio.starts).toBe(1);
      expect(audio.stops).toBe(0);
      t.wiring.actions.endCall();
      expect(audio.stops).toBe(1);
      t.wiring.dispose();
      expect(audio.stops).toBe(1);
    });

    it('never starts it when the mic is refused, and stops it when the call fails', async () => {
      const refused = new FakeAudio();
      await setup({ mic: false, audio: refused }).wiring.start(mac, '/');
      expect(refused.starts).toBe(0);
      const failed = new FakeAudio();
      await setup({ callStatus: 409, callData: { success: false, error: 'No key' }, audio: failed }).wiring.start(mac, '/');
      expect([failed.starts, failed.stops]).toEqual([1, 1]);
    });

    it('a refused background start leaves the call live', async () => {
      const audio = new FakeAudio();
      audio.allow = false;
      const t = setup({ audio });
      await t.wiring.start(mac, '/');
      expect(t.screen().phase).toBe('live');
    });

    it('a phone call pauses the call; its end leaves Resume to the person', async () => {
      const audio = new FakeAudio();
      const t = setup({ audio });
      await t.wiring.start(mac, '/');
      audio.interrupt(true);
      expect(t.screen().paused).toBe(true);
      expect(t.track.enabled).toBe(false);
      audio.interrupt(false);
      expect(t.screen().paused).toBe(true);
    });

    it("the notification's End ends the call and tells the Mac", async () => {
      const audio = new FakeAudio();
      const t = setup({ audio });
      await t.wiring.start(mac, '/back');
      audio.tapEnd();
      expect(t.requests.at(-1)?.url).toBe('http://mac:3334/api/voice/call/call_1/end');
      expect(t.host.backToMac).toHaveBeenCalledWith(mac, '/back');
      expect(audio.stops).toBe(1);
    });
  });

  it('shows the transcript as it arrives', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.peer.event({ t: 'tr', role: 'you', delta: 'What is running?' });
    t.peer.event({ t: 'tr', role: 'aasc', delta: 'Two sessions.' });
    expect(t.screen().lines).toEqual([{ role: 'you', text: 'What is running?' }, { role: 'aasc', text: 'Two sessions.' }]);
  });

  it('fails with the sign-in reason, and drops a forgotten Mac from the list', async () => {
    const t = setup({ openLine: async () => ({ ok: false, message: 'This phone is no longer paired with the Mac.', macs: [] }) });
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ phase: 'failed', message: 'This phone is no longer paired with the Mac.' });
    expect(t.host.setMacs).toHaveBeenCalledWith([]);
  });

  it('fails with a microphone message when the mic is refused', async () => {
    const t = setup({ mic: false });
    await t.wiring.start(mac, '/');
    expect(t.screen().phase).toBe('failed');
    expect(t.screen().message).toMatch(/microphone/);
    expect(t.requests).toHaveLength(0);
  });

  it("fails with the Mac's refusal, never opens the audio socket and lets go of the mic", async () => {
    const t = setup({ callStatus: 409, callData: { success: false, error: 'Add a Gemini API key in Settings → Voice on this Mac.' } });
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ phase: 'failed', message: 'Add a Gemini API key in Settings → Voice on this Mac.' });
    expect(t.peer.url).toBeNull();
    expect(t.track.stop).toHaveBeenCalled();
  });

  // Dec 20 2026: an app from before Gemini meets a newer Mac (426), or this app meets an older Mac (an SDP answer).
  it('says what to update when the app and the Mac disagree about calls', async () => {
    const t = setup({ callData: { success: true, data: { callId: 'call_1', sdp: 'v=0 answer' } } });
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ phase: 'failed', message: expect.stringMatching(/Update AASC on the Mac/) });
  });

  it('opens a pinned wss socket to a pinned home-network Mac', async () => {
    const pin = 'a'.repeat(64);
    // The pin table fills from a paired Mac's candidates (connectionPlan.ts), as on a real connect.
    candidates({ lanAllowed: true, lan: '192.168.1.5', port: 3443, tlsFingerprint: pin } as unknown as Parameters<typeof candidates>[0]);
    expect(pinFor('https://192.168.1.5:3443')).toBe(pin);
    const t = setup({ openLine: async () => ({ ok: true, line: { origin: 'https://192.168.1.5:3443', token: 't' } }) });
    await t.wiring.start(mac, '/');
    expect(t.peer.url).toBe('wss://192.168.1.5:3443/api/voice/call/call_1/audio?ticket=tk');
    expect(t.peer.pin).toBe(pin);
  });

  it('End call tells the Mac, stops the audio and returns to the Mac page', async () => {
    const t = setup();
    await t.wiring.start(mac, '/back');
    t.wiring.actions.endCall();
    expect(t.track.stop).toHaveBeenCalled();
    expect(t.peer.closed).toBe(true);
    expect(t.requests.some((r) => r.url === 'http://mac:3334/api/voice/call/call_1/end')).toBe(true);
    expect(t.host.backToMac).toHaveBeenCalledWith(mac, '/back');
  });

  it('mutes the mic track while live', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.toggleMute();
    expect(t.track.enabled).toBe(false);
    expect(t.screen().muted).toBe(true);
  });

  it('Pause silences the mic and AASC, and Resume puts Mute back as it was', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.toggleMute();
    t.wiring.actions.togglePause();
    expect(t.screen().paused).toBe(true);
    expect(t.track.enabled).toBe(false);
    t.wiring.actions.togglePause();
    await vi.advanceTimersByTimeAsync(0); // the mic comes back
    expect(t.screen().paused).toBe(false);
    expect(t.track.enabled).toBe(false); // still muted
    t.wiring.actions.toggleMute();
    expect(t.track.enabled).toBe(true);
  });

  it('Pause and Resume tell the Mac, so a paused call stops costing (Dec 24 2026)', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.togglePause();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.at(-1)).toMatchObject({ method: 'POST', url: 'http://mac:3334/api/voice/call/call_1/pause', body: { paused: true } });
    t.wiring.actions.togglePause();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.at(-1)).toMatchObject({ url: 'http://mac:3334/api/voice/call/call_1/pause', body: { paused: false } });
  });

  it('a phone call taking the audio pauses the call on the Mac too', async () => {
    const audio = new FakeAudio();
    const t = setup({ audio });
    await t.wiring.start(mac, '/');
    audio.interrupt(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.screen().paused).toBe(true);
    expect(t.requests.some((r) => r.url.endsWith('/call_1/pause') && (r.body as { paused?: boolean }).paused === true)).toBe(true);
  });

  it('Minimize collapses and expands without touching the call', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.toggleMinimize();
    expect(t.screen()).toMatchObject({ minimized: true, phase: 'live' });
    expect(t.peer.closed).toBe(false);
    t.wiring.actions.toggleMinimize();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.screen().minimized).toBe(false);
  });

  it('asking for the call that is already open goes back to it, expanded and not paused', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.togglePause();
    t.wiring.actions.toggleMinimize();
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ paused: false, minimized: false });
    expect(t.requests.filter((r) => r.url.endsWith('/api/voice/call'))).toHaveLength(1);
  });

  it('a dropped connection fails the call and tells the Mac', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.peer.drop();
    expect(t.screen()).toMatchObject({ phase: 'failed', message: 'The call dropped.' });
    expect(t.requests.some((r) => r.url.endsWith('/call_1/end'))).toBe(true);
  });

  it('OpenAI closing the session ends the call', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.peer.event({ t: 'closed', reason: 'expired' });
    expect(t.screen()).toMatchObject({ phase: 'ended', message: 'The call reached its time limit.' });
  });

  it('the page says Reconnecting while the Mac has lost Google, and why when the call ended for it (Dec 27 2026)', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.peer.event({ t: 'line', up: false });
    expect(t.screen().lineDown).toBe(true);
    t.peer.event({ t: 'line', up: true });
    expect(t.screen().lineDown).toBe(false);
    t.peer.event({ t: 'closed', reason: 'connection_lost' });
    expect(t.screen()).toMatchObject({ phase: 'ended', message: 'The line to Google was lost and did not come back.' });
  });

  it('the clock ticks while live and stops after the call', async () => {
    const t = setup();
    let clock = 1_000;
    t.host.now = () => clock;
    await t.wiring.start(mac, '/');
    clock = 5_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.screen().now).toBe(5_000);
    t.wiring.dispose();
    clock = 9_000;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.screen().now).toBe(5_000);
  });

  // Dec 15 2026: a spoken "pause the call" comes back in the progress answer, once.
  it('pauses when the Mac heard "pause the call"', async () => {
    let control: unknown = 'pause';
    const t = setup({ progress: () => {
      const data = { central: null, tasks: [], replies: [], control };
      control = undefined;
      return { status: 200, data: { success: true, data } };
    } });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(t.screen().paused).toBe(true);
    expect(t.track.enabled).toBe(false);
    // The Mac pauses the call itself after the voice says "Paused…": a POST now would cut it off.
    expect(t.requests.some((r) => r.url.endsWith('/pause'))).toBe(false);
    t.wiring.actions.togglePause();
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS * 2);
    expect(t.screen().paused).toBe(false);
  });

  it('reads the Voice central’s progress while live, adds each reply once, and stops after the call (Nov 22 2026)', async () => {
    let answer: { status: number; data: unknown } = {
      status: 200,
      data: { success: true, data: { central: { title: 'Voice', state: 'working', step: 'Checking your sessions', elapsedMs: 900 }, tasks: [{ title: 'AASC docs', state: 'working' }], replies: [] } },
    };
    const t = setup({ progress: () => answer });
    await t.wiring.start(mac, '/');
    expect(t.screen().central).toBeNull();
    t.peer.event({ t: 'tr', role: 'aasc', delta: 'Let me check.' });
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(t.screen().central).toEqual({ title: 'Voice', state: 'working', step: 'Checking your sessions', since: 100 });
    expect(t.screen().tasks).toEqual([{ title: 'AASC docs', state: 'working' }]);
    answer = {
      status: 200,
      data: { success: true, data: { central: { title: 'Voice', state: 'idle', step: null, elapsedMs: null }, tasks: [], replies: [{ at: 1_500, text: 'v2.10.80 adds dictation.' }] } },
    };
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS * 2);
    expect(t.screen().lines).toEqual([{ role: 'aasc', text: 'Let me check.' }, { role: 'central', text: 'v2.10.80 adds dictation.' }]);
    const polls = t.requests.filter((r) => r.url === 'http://mac:3334/api/voice/call/call_1/progress').length;
    t.wiring.dispose();
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS * 3);
    expect(t.requests.filter((r) => r.url.endsWith('/progress'))).toHaveLength(polls);
  });

  it('keeps the last progress when a read fails', async () => {
    let ok = true;
    const t = setup({
      progress: () => (ok
        ? { status: 200, data: { success: true, data: { central: { title: 'Voice', state: 'working', step: 'Thinking', elapsedMs: 1 }, tasks: [], replies: [] } } }
        : { status: 503, data: {} }),
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    ok = false;
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(t.screen().central?.step).toBe('Thinking');
  });

  it('a new call starts with no progress and shows the same reply again', async () => {
    const reply = { status: 200, data: { success: true, data: { central: null, tasks: [], replies: [{ at: 7, text: 'Hello.' }] } } };
    const t = setup({ progress: () => reply });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    t.wiring.actions.endCall();
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ central: null, tasks: [], lines: [] });
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(t.screen().lines).toEqual([{ role: 'central', text: 'Hello.' }]);
  });

  it('fails at once when this build has no WebRTC', async () => {
    const t = setup();
    t.host.rtcEnv = () => null;
    await t.wiring.start(mac, '/');
    expect(t.screen().phase).toBe('failed');
  });
  describe('floating call (Nov 22 2026)', () => {
    it('Minimize signs the Mac page in and shows it over the call, which keeps running', async () => {
      const layer = new FakeLayer();
      const t = setup({ layer });
      await t.wiring.start(mac, '/more');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.host.setCookie).toHaveBeenCalledWith('http://mac:3334', 't');
      expect(layer.shown).toEqual(['http://mac:3334/more']);
      expect(layer.visible).toBe(true);
      expect(t.screen()).toMatchObject({ minimized: true, phase: 'live' });
      expect(t.peer.closed).toBe(false);
      expect(t.track.stop).not.toHaveBeenCalled();
    });

    it('the bubble follows the clock, Pause and a central that needs the person', async () => {
      let clock = 1_000;
      const layer = new FakeLayer();
      const t = setup({
        layer,
        progress: () => ({ status: 200, data: { success: true, data: { central: { title: 'Voice', state: 'needs_you', step: null, elapsedMs: null }, tasks: [], replies: [] } } }),
      });
      t.host.now = () => clock;
      await t.wiring.start(mac, '/');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      clock = 66_000;
      await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
      expect(layer.bubbles.at(-1)).toEqual({ label: '1:05', state: 'live', alert: true });
      t.wiring.actions.togglePause();
      expect(layer.bubbles.at(-1)).toMatchObject({ label: 'Paused', state: 'paused' });
    });

    it('tapping the bubble brings the call back; Minimize again shows the page where the person left it', async () => {
      const layer = new FakeLayer();
      const t = setup({ layer });
      await t.wiring.start(mac, '/more');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      layer.go('/?session=abc');
      layer.tap();
      expect(t.screen().minimized).toBe(false);
      const before = layer.bubbles.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(layer.bubbles.length).toBe(before); // no bubble updates while the call is on screen
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.shown.at(-1)).toBe('http://mac:3334/?session=abc');
    });

    it('End call drops the page and returns to where the person was on the Mac', async () => {
      const layer = new FakeLayer();
      const t = setup({ layer });
      await t.wiring.start(mac, '/more');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      layer.go('/queue');
      layer.tap();
      t.wiring.actions.endCall();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.host.backToMac).toHaveBeenCalledWith(mac, '/queue');
      expect(t.requests.some((r) => r.url.endsWith('/end'))).toBe(true);
    });

    it('a call that drops while floating comes back on screen with Back to the page the person was on', async () => {
      const layer = new FakeLayer();
      const t = setup({ layer });
      await t.wiring.start(mac, '/more');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      layer.go('/?session=x');
      t.peer.drop();
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.visible).toBe(false);
      expect(layer.url).toBeNull();
      expect(t.screen()).toMatchObject({ phase: 'failed', minimized: false, back: '/?session=x' });
    });

    it('keeps the compact bar when the page can’t be shown, or the call isn’t live yet', async () => {
      const layer = new FakeLayer();
      layer.canShow = false;
      const t = setup({ layer });
      await t.wiring.start(mac, '/');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.screen().minimized).toBe(true);
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.screen().minimized).toBe(false);
    });

    it('never returns to a page off the Mac', async () => {
      const layer = new FakeLayer();
      const t = setup({ layer });
      await t.wiring.start(mac, '/more');
      t.wiring.actions.toggleMinimize();
      await vi.advanceTimersByTimeAsync(0);
      layer.url = 'http://elsewhere:80/x';
      layer.tap();
      t.wiring.actions.endCall();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.host.backToMac).toHaveBeenCalledWith(mac, '/more');
    });
  });
});

describe('＋ Add on a live call (Nov 24 2026)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const held = (id: string, kind: string, name: string) => ({ status: 201, data: { success: true, data: { item: { id, kind, name } } } });

  it('starts a call with nothing added', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    expect(t.screen()).toMatchObject({ pending: [], adding: 0, addNotice: null });
  });

  it('✎ on a line opens the sheet on Fix misheard words, and saves through this call\'s line (Dec 8 2026)', async () => {
    const t = setup({ respond: (req) => (req.url.endsWith('/voice/memory/correction') ? { status: 200, data: { success: true, data: { item: { id: 'm1' } } } } : undefined) });
    t.wiring.actions.fixCallLine('open agent manger');
    expect(t.sheets).toHaveLength(0);
    await t.wiring.start(mac, '/');
    t.wiring.actions.fixCallLine('open agent manger');
    const open = t.host.openAddSheet as unknown as { mock: { calls: unknown[][] } };
    expect(open.mock.calls[0][1]).toEqual({ fix: 'open agent manger' });
    await expect(t.sheets[0].saveCorrection?.('agent manger', 'agent-manager')).resolves.toBe(true);
    expect(t.requests.find((r) => r.url === 'http://mac:3334/api/voice/memory/correction')).toMatchObject({ body: { heard: 'agent manger', meant: 'agent-manager' } });
  });

  it('opens the sheet only while live', async () => {
    const t = setup();
    t.wiring.actions.openCallAdd();
    expect(t.sheets).toHaveLength(0);
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    expect(t.sheets).toHaveLength(1);
  });

  it('sends picked files to the call one after another, raw, and lists what the Mac holds', async () => {
    let n = 0;
    const t = setup({ respond: (req) => (req.url.endsWith('/attach') ? held(`att${(n += 1)}`, 'photo', `p${n}.jpg`) : undefined) });
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    t.sheets[0].addFiles([new File(['a'], 'p1.jpg', { type: 'image/jpeg' }), new File(['b'], 'p2.jpg', { type: 'image/jpeg' })]);
    expect(t.screen().adding).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    const uploads = t.requests.filter((r) => r.url === 'http://mac:3334/api/voice/call/call_1/attach');
    expect(uploads.map((r) => r.bytes)).toEqual(['b64:p1.jpg', 'b64:p2.jpg']);
    expect(uploads[0].headers).toMatchObject({ 'X-File-Name': 'p1.jpg', 'X-File-Type': 'image/jpeg' });
    expect(t.screen()).toMatchObject({ adding: 0, addNotice: null, pending: [{ id: 'att1', kind: 'photo', name: 'p1.jpg' }, { id: 'att2', kind: 'photo', name: 'p2.jpg' }] });
  });

  it('says why a file did not make it', async () => {
    const t = setup({ respond: (req) => (req.url.endsWith('/attach') ? { status: 409, data: { code: 'full', error: 'Your next question already carries 10 things' } } : undefined) });
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    t.sheets[0].addFiles([new File(['a'], 'a.txt')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.screen()).toMatchObject({ adding: 0, pending: [], addNotice: 'Your next question already carries 10 things' });
  });

  it('refuses a file over the Mac\'s cap before reading it (a huge video would crash the call)', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    const big = new File(['x'], 'big.mov', { type: 'video/quicktime' });
    Object.defineProperty(big, 'size', { value: CALL_FILE_MAX_BYTES + 1 });
    t.sheets[0].addFiles([big]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.host.readFile).not.toHaveBeenCalled();
    expect(t.requests.some((r) => r.url.endsWith('/attach'))).toBe(false);
    expect(t.screen()).toMatchObject({ adding: 0, addNotice: 'big.mov is over 100 MB.' });
  });

  it('keeps a just-added item when a read that started before it answers with the older list', async () => {
    let answerRead: (pending: unknown[]) => void = () => undefined;
    const t = setup({
      progress: () => new Promise((r) => { answerRead = (pending) => r({ status: 200, data: { success: true, data: { central: null, tasks: [], replies: [], pending } } }); }),
      respond: (req) => (req.url.endsWith('/attach') ? held('att1', 'photo', 'p.jpg') : undefined),
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000); // a read is out
    t.wiring.actions.openCallAdd();
    t.sheets[0].addFiles([new File(['a'], 'p.jpg', { type: 'image/jpeg' })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.screen().pending.map((p) => p.id)).toEqual(['att1']);
    answerRead([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.screen().pending.map((p) => p.id)).toEqual(['att1']);
  });

  it('adds a picked command, reading the Voice central\'s own CLI for the list', async () => {
    const t = setup({
      progress: () => ({ status: 200, data: { success: true, data: { central: { title: 'Voice', state: 'idle', step: null, elapsedMs: null, cli: 'codex' }, tasks: [], replies: [], pending: [] } } }),
      respond: (req) => (req.url.endsWith('/skill') ? held('att1', 'skill', '$review')
        : req.url.includes('/api/commands') ? { status: 200, data: { entries: [{ name: 'review', cli: 'codex', kind: 'skill', source: 'user', description: '' }], usage: {} } }
          : undefined),
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000);
    t.wiring.actions.openCallAdd();
    expect(await t.sheets[0].loadCommands()).toEqual([{ token: '$review', description: '' }]);
    expect(t.requests.some((r) => r.url === 'http://mac:3334/api/commands?cli=codex')).toBe(true);
    t.sheets[0].pickCommand('$review');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.find((r) => r.url.endsWith('/skill'))?.body).toEqual({ name: '$review' });
    expect(t.screen().pending).toEqual([{ id: 'att1', kind: 'skill', name: '$review' }]);
  });

  it('an OpenCode Voice central is offered no Claude commands', async () => {
    const t = setup({
      progress: () => ({ status: 200, data: { success: true, data: { central: { title: 'Voice', state: 'idle', step: null, elapsedMs: null, cli: 'opencode' }, tasks: [], replies: [], pending: [] } } }),
      respond: (req) => (req.url.includes('/api/commands') ? { status: 200, data: { entries: [{ name: 'effort', cli: 'claude', kind: 'command', source: 'builtin', description: '' }], usage: {} } } : undefined),
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000);
    t.wiring.actions.openCallAdd();
    expect(await t.sheets[0].loadCommands()).toEqual([]);
  });

  it('takes one back at once, and follows the Mac\'s list on each read (the next question took them)', async () => {
    let pending: unknown[] = [{ id: 'att1', kind: 'photo', name: 'a.jpg' }, { id: 'att2', kind: 'file', name: 'b.pdf' }];
    const t = setup({ progress: () => ({ status: 200, data: { success: true, data: { central: null, tasks: [], replies: [], pending } } }) });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.screen().pending.map((p) => p.id)).toEqual(['att1', 'att2']);
    t.wiring.actions.removeCallItem('att1');
    expect(t.screen().pending.map((p) => p.id)).toEqual(['att2']);
    expect(t.requests.find((r) => r.method === 'DELETE')?.url).toBe('http://mac:3334/api/voice/call/call_1/attach/att1');
    pending = [];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.screen().pending).toEqual([]);
  });

  it('reads and decides the call memory through the call\'s sign-in', async () => {
    const t = setup({ respond: (req) => (req.url.endsWith('/api/voice/memory')
      ? { status: 200, data: { success: true, data: { items: [{ id: 'm1', kind: 'correction', meant: 'AASC', heard: 'ASC', status: 'proposed' }] } } }
      : undefined) });
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    expect((await t.sheets[0].loadMemory())?.map((r) => r.id)).toEqual(['m1']);
    expect(await t.sheets[0].decideMemory('m1', 'keep')).toBe(true);
    expect(t.requests.find((r) => r.url.endsWith('/api/voice/memory/m1'))?.body).toEqual({ action: 'keep' });
  });

  it('closes the sheet when the call ends', async () => {
    const t = setup();
    await t.wiring.start(mac, '/');
    t.wiring.actions.openCallAdd();
    t.wiring.actions.endCall();
    expect(t.sheetClosed).toHaveLength(1);
  });
});

describe('the "Not sent yet" rows (Jan 2 2027)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const progressOf = (rows: () => unknown[]) => () => ({ status: 200, data: { success: true, data: { central: null, tasks: [], replies: [], rows: rows() } } });
  const held = (id: string, text = id) => ({ id, text, sending: false, files: [] });
  const ids = (t: ReturnType<typeof setup>) => (t.screen().rows ?? []).map((r) => r.id);

  it('edits, moves and deletes at once, and asks the Mac', async () => {
    const t = setup({ progress: progressOf(() => [held('row1'), held('row2')]) });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ids(t)).toEqual(['row1', 'row2']);
    t.wiring.actions.editCallRow('row1');
    expect(t.host.openRowSheet).toHaveBeenCalledWith('row1', expect.anything());
    t.rowSheets[0].save('in blue');
    t.rowSheets[0].onClosed();
    expect(t.screen().rows?.[0].text).toBe('in blue');
    t.wiring.actions.moveCallRow('row1', 1);
    expect(ids(t)).toEqual(['row2', 'row1']);
    t.wiring.actions.removeCallRow('row2');
    expect(ids(t)).toEqual(['row1']);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.filter((r) => r.url.includes('/rows')).map((r) => [r.method, r.url.split('/rows')[1], r.body])).toEqual([
      ['PUT', '/row1', { text: 'in blue' }], ['PUT', '', { ids: ['row2', 'row1'] }], ['DELETE', '/row2', undefined],
    ]);
  });

  it('a read asked for before a change does not undo it', async () => {
    let answer: (rows: unknown[]) => void = () => undefined;
    let first = true;
    const t = setup({
      progress: () => {
        if (first) { first = false; return progressOf(() => [held('row1'), held('row2')])(); }
        return new Promise((r) => { answer = (rows) => r(progressOf(() => rows)()); });
      },
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(4_000); // the second read is out
    t.wiring.actions.removeCallRow('row1');
    await vi.advanceTimersByTimeAsync(0);
    answer([held('row1'), held('row2')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(t)).toEqual(['row2']);
  });

  it('Queue all sends them once, and they leave the screen at once; a refusal keeps them and says why', async () => {
    let rows: unknown[] = [held('row1')];
    let refuse = true;
    const t = setup({
      progress: progressOf(() => rows),
      respond: (req) => {
        if (!req.url.endsWith('/rows/send')) return undefined;
        if (refuse) return { status: 409, data: { success: false, error: 'The queue is full.' } };
        rows = [];
        return { status: 200, data: { success: true, data: { said: 'ok' } } };
      },
    });
    await t.wiring.start(mac, '/');
    await vi.advanceTimersByTimeAsync(2_000);
    t.wiring.actions.sendCallRows('queue');
    t.wiring.actions.sendCallRows('queue');
    expect(t.screen().rowsSending).toBe('queue');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.filter((r) => r.url.endsWith('/rows/send'))).toHaveLength(1);
    expect(t.screen()).toMatchObject({ rowsSending: null, rowsNotice: 'The queue is full.' });
    expect(ids(t)).toEqual(['row1']);
    refuse = false;
    t.wiring.actions.sendCallRows('session');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.requests.at(-2)).toMatchObject({ method: 'POST', body: { to: 'session' } });
    expect(ids(t)).toEqual([]);
  });
});
