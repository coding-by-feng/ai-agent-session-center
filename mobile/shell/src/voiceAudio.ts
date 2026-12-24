// voiceAudio.ts — the audio side of a voice call (Dec 20 2026; replaced voiceRtc.ts when calls moved from OpenAI's
// WebRTC to Gemini Live): the microphone as 16 kHz PCM, AASC's voice as 24 kHz PCM, and one socket to the Mac that
// carries both plus the transcript (server/voice/callAudioRelay.ts). The Mac holds the Gemini line and the key.
//
//   device → Mac   { t: 'a', d: <base64 16 kHz PCM> }   { t: 'end' }
//   Mac → device   { t: 'a', d: <base64 24 kHz PCM> }   { t: 'tr', role, delta }   { t: 'int' }   { t: 'closed', reason }
//
// The browser parts come in through AudioEnv, so the logic is tested without a browser. On the phone the socket is
// the app's native one (native.ts CallSocket): the call page is a secure origin and may not open ws:// to a LAN Mac.

import type { CallSocket, OpenCallSocket } from './native.js';

/** What the Mac takes: raw 16-bit little-endian mono PCM at this rate. */
export const INPUT_RATE = 16_000;
/** What Gemini speaks. */
export const OUTPUT_RATE = 24_000;

export interface TrackLike {
  enabled: boolean;
  /** 'ended' once the system took the microphone away (MediaStreamTrack). */
  readyState?: string;
  stop(): void;
}

export interface MediaStreamLike {
  getAudioTracks(): TrackLike[];
  getTracks(): TrackLike[];
}

/** The microphone turned into PCM chunks: base64 16 kHz PCM, about every 100 ms. */
export interface CaptureLike {
  stop(): void;
}

/** AASC's voice: chunks queued back to back. */
export interface PlayerLike {
  play(base64: string): void;
  /** The person spoke over the voice: drop what is queued. */
  clear(): void;
  /** Pause: silent without dropping the call. */
  setSilent(silent: boolean): void;
  /** Optional (the desktop's paused calls): stop or restart the audio clock behind it, to cost nothing while paused. */
  suspend?(suspended: boolean): void;
  stop(): void;
}

export interface AudioEnv {
  getMicrophone(): Promise<MediaStreamLike>;
  capture(stream: MediaStreamLike, onChunk: (base64: string) => void): CaptureLike;
  createPlayer(): PlayerLike;
  openSocket: OpenCallSocket;
}

export class CallAudioError extends Error {
  constructor(readonly code: 'microphone' | 'setup') {
    super(code);
    this.name = 'CallAudioError';
  }
}

export interface CallAudioLine {
  /** Turns the mic on. Throws CallAudioError('microphone') when it is refused. */
  open(): Promise<void>;
  /** Opens the socket to the Mac; resolves once it is open. Throws CallAudioError('setup') when it can't. */
  connect(url: string, pin: string | null): Promise<void>;
  setMuted(muted: boolean): void;
  /** Pause: the mic is off and AASC's voice is silent, whatever Mute says. Resume puts Mute back as it was. */
  setPaused(paused: boolean): void;
  /** The Mac's transcript and end frames ({ t: 'tr' }, { t: 'closed' }): voiceCall.ts callEventEffect reads them. */
  onEvent(listener: (event: unknown) => void): void;
  /** Told once, when the socket to the Mac closes from the other side or fails. */
  onDropped(listener: () => void): void;
  /** Hangs up: tells the Mac (best effort) and lets go of the mic, the player and the socket. */
  close(): void;
}

export interface CallAudioOptions {
  /**
   * A paused call lets go of its microphone and capture graph and suspends its player, and takes the mic again on
   * resume (Dec 24 2026), so calls kept paused cost nothing. The desktop's mic really closes; the phone's calls share
   * one that stays open (openCalls.ts shareMicrophone), as its background audio session needs it across a pause.
   */
  releaseMicWhenPaused?: boolean;
}

export function createCallAudio(env: AudioEnv, options: CallAudioOptions = {}): CallAudioLine {
  let mic: MediaStreamLike | null = null;
  let capture: CaptureLike | null = null;
  let player: PlayerLike | null = null;
  let socket: CallSocket | null = null;
  let socketOpen = false;
  let muted = false;
  let paused = false;
  let closed = false;
  let dropped = false;
  let endedByMac = false;
  const events: Array<(e: unknown) => void> = [];
  const drops: Array<() => void> = [];
  /** Bumped by every pause and resume: a mic that comes back after a later pause (or a hang-up) is let go at once. */
  let pauseGen = 0;

  function dropLine(): void {
    if (closed || dropped) return;
    dropped = true;
    for (const l of drops) l();
  }

  /** The mic, as PCM chunks to the Mac while live and unmuted. */
  function startCapture(stream: MediaStreamLike): void {
    capture = env.capture(stream, (chunk) => {
      // Muted or paused: nothing is sent (the Mac keeps the Gemini line alive on its own).
      if (socketOpen && !muted && !paused && !closed) socket?.send(JSON.stringify({ t: 'a', d: chunk }));
    });
  }

  function releaseMic(): void {
    capture?.stop();
    capture = null;
    for (const track of mic?.getTracks() ?? []) track.stop();
    mic = null;
  }

  async function retakeMic(gen: number): Promise<void> {
    let stream: MediaStreamLike;
    try {
      stream = await env.getMicrophone();
    } catch {
      // The mic was taken away while paused: the call can't go on.
      if (gen === pauseGen) dropLine();
      return;
    }
    if (closed || paused || gen !== pauseGen) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    mic = stream;
    applyMic();
    startCapture(stream);
  }

  function applyMic(): void {
    for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted && !paused;
  }

  function onFrame(text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    const f = frame as { t?: unknown; d?: unknown };
    if (f.t === 'a') {
      // Paused: what still arrives is not kept, or it would be spoken on resume.
      if (typeof f.d === 'string' && f.d && !paused) player?.play(f.d);
      return;
    }
    if (f.t === 'int') {
      player?.clear();
      return;
    }
    if (f.t === 'closed') endedByMac = true;
    for (const l of events) l(frame);
  }

  return {
    async open() {
      let stream: MediaStreamLike;
      try {
        stream = await env.getMicrophone();
      } catch {
        throw new CallAudioError('microphone');
      }
      // Hung up while the microphone prompt was open: close() found nothing to stop, so let go of it here.
      if (closed) {
        for (const track of stream.getTracks()) track.stop();
        throw new CallAudioError('setup');
      }
      mic = stream;
      applyMic();
      player = env.createPlayer();
      if (paused) player.setSilent(true);
      startCapture(stream);
    },

    connect(url, pin) {
      if (closed) return Promise.reject(new CallAudioError('setup'));
      return new Promise<void>((resolve, reject) => {
        let s: CallSocket;
        try {
          s = env.openSocket(url, pin);
        } catch {
          reject(new CallAudioError('setup'));
          return;
        }
        socket = s;
        s.onOpen(() => {
          socketOpen = true;
          resolve();
        });
        s.onMessage(onFrame);
        s.onClose(() => {
          const wasOpen = socketOpen;
          socketOpen = false;
          if (!wasOpen) {
            reject(new CallAudioError('setup'));
            return;
          }
          // The Mac said the call ended ({ t: 'closed' }): that is an end, not a drop.
          if (!endedByMac) dropLine();
        });
      });
    },

    setMuted(next) {
      muted = next;
      applyMic();
    },

    setPaused(next) {
      const was = paused;
      paused = next;
      pauseGen += 1;
      applyMic();
      player?.setSilent(paused);
      if (paused) player?.clear();
      if (!options.releaseMicWhenPaused || closed || was === next || !player) return;
      player.suspend?.(paused);
      if (paused) releaseMic();
      else void retakeMic(pauseGen);
    },

    onEvent: (l) => { events.push(l); },
    onDropped: (l) => { drops.push(l); },

    close() {
      if (closed) return;
      closed = true;
      if (socketOpen) socket?.send(JSON.stringify({ t: 'end' }));
      capture?.stop();
      for (const track of mic?.getTracks() ?? []) track.stop();
      player?.stop();
      socket?.close();
    },
  };
}

// ── PCM helpers (pure) ──────────────────────────────────────────────────────────────────────────────────────────

/** Bytes to base64, in slices so a long chunk can't overflow the argument list. */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Float samples (-1..1) to 16-bit little-endian PCM bytes. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return out;
}

/** 16-bit little-endian PCM bytes to float samples (-1..1). An odd last byte is dropped. */
export function pcm16ToFloat(bytes: Uint8Array): Float32Array {
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i += 1) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}

/**
 * Downsamples a stream of float chunks to INPUT_RATE by averaging each output sample's span; what a chunk leaves over
 * is carried into the next, so the stream keeps its timing across chunks.
 */
export function createDownsampler(inRate: number, outRate = INPUT_RATE): (chunk: Float32Array) => Float32Array {
  const ratio = inRate / outRate;
  let carry = new Float32Array(0);
  return (chunk) => {
    if (ratio <= 1) return chunk.slice();
    const input = new Float32Array(carry.length + chunk.length);
    input.set(carry);
    input.set(chunk, carry.length);
    const n = Math.floor(input.length / ratio);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const from = Math.floor(i * ratio);
      const to = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = from; j < to; j += 1) sum += input[j];
      out[i] = to > from ? sum / (to - from) : 0;
    }
    carry = input.slice(Math.floor(n * ratio));
    return out;
  };
}

// ── The browser parts ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * The call's microphone (Dec 8 2026): echo cancellation keeps AASC's own voice from the speaker out of "You", noise
 * suppression and gain control keep speech level in a noisy room, and one channel is all speech needs. Asked for
 * explicitly, since a WebView's defaults for `audio: true` differ by platform.
 */
export const MIC_CONSTRAINTS = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
} as const;

/** Mic frames per capture callback: ~85 ms at 48 kHz. */
const CAPTURE_FRAMES = 4096;

/** The page's own WebSocket as a CallSocket (desktop, and the browser build of the phone app). */
export function browserSocket(url: string): CallSocket {
  const ws = new WebSocket(url);
  let closedOnce = false;
  const closes: Array<(code: number) => void> = [];
  ws.addEventListener('close', (e) => {
    if (closedOnce) return;
    closedOnce = true;
    for (const l of closes) l(e.code);
  });
  return {
    send: (text) => { if (ws.readyState === WebSocket.OPEN) ws.send(text); },
    close: () => ws.close(1000),
    onOpen: (l) => ws.addEventListener('open', () => l()),
    onMessage: (l) => ws.addEventListener('message', (e) => { if (typeof e.data === 'string') l(e.data); }),
    onClose: (l) => { closes.push(l); },
  };
}

/**
 * The real browser parts, or null where the microphone or Web Audio is missing. AASC's voice plays through a hidden
 * <audio> fed from Web Audio (a MediaStream destination), outside the redrawn app root: the path the browser's echo
 * cancellation covers, as the WebRTC stream's <audio> did. `openSocket` is the app's native socket on the phone.
 */
export function browserAudioEnv(openSocket: OpenCallSocket = (url) => browserSocket(url)): AudioEnv | null {
  const Ctx = typeof window === 'undefined'
    ? undefined
    : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctx || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;
  return {
    getMicrophone: () => navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS) as Promise<MediaStreamLike>,
    capture(stream, onChunk) {
      const ctx = new Ctx();
      void ctx.resume().catch(() => undefined);
      const source = ctx.createMediaStreamSource(stream as unknown as MediaStream);
      // ScriptProcessor: deprecated but in every WebView, and no module URL for a CSP to refuse (AudioWorklet needs one).
      const proc = ctx.createScriptProcessor(CAPTURE_FRAMES, 1, 1);
      const down = createDownsampler(ctx.sampleRate);
      proc.onaudioprocess = (e) => {
        const pcm = floatToPcm16(down(e.inputBuffer.getChannelData(0)));
        if (pcm.length > 0) onChunk(bytesToBase64(pcm));
      };
      // A processor only runs when connected onwards: through a silent gain, so the mic is never heard.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);
      return {
        stop() {
          proc.onaudioprocess = null;
          try { source.disconnect(); proc.disconnect(); mute.disconnect(); } catch { /* already */ }
          void ctx.close().catch(() => undefined);
        },
      };
    },
    createPlayer() {
      const ctx = new Ctx();
      void ctx.resume().catch(() => undefined);
      const dest = ctx.createMediaStreamDestination();
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      audio.hidden = true;
      audio.srcObject = dest.stream;
      document.body.append(audio);
      let next = 0;
      let playing: AudioBufferSourceNode[] = [];
      return {
        play(b64) {
          const samples = pcm16ToFloat(base64ToBytes(b64));
          if (samples.length === 0) return;
          const buf = ctx.createBuffer(1, samples.length, OUTPUT_RATE);
          buf.getChannelData(0).set(samples);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(dest);
          const at = Math.max(ctx.currentTime + 0.02, next);
          src.start(at);
          next = at + buf.duration;
          playing = [...playing, src];
          src.onended = () => { playing = playing.filter((p) => p !== src); };
        },
        clear() {
          for (const p of playing) {
            try { p.stop(); } catch { /* not started */ }
          }
          playing = [];
          next = 0;
        },
        setSilent(silent) {
          audio.muted = silent;
        },
        suspend(suspended) {
          void (suspended ? ctx.suspend() : ctx.resume()).catch(() => undefined);
        },
        stop() {
          this.clear();
          audio.srcObject = null;
          audio.remove();
          void ctx.close().catch(() => undefined);
        },
      };
    },
    openSocket,
  };
}

/** The Mac's ws(s) URL for a call's audio, from the call line's http(s) origin; null for anything else. */
export function audioSocketUrl(origin: string, audioPath: string, ticket: string): string | null {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!/^\/api\/voice\/call\/[A-Za-z0-9_%-]{1,96}\/audio$/.test(audioPath)) return null;
  const scheme = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${u.host}${audioPath}?ticket=${encodeURIComponent(ticket)}`;
}
