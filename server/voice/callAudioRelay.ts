// callAudioRelay.ts — a device's audio socket for one call (Dec 20 2026, Gemini Live).
//
//   device ──ws /api/voice/call/:id/audio?ticket=…──▶ this relay ──▶ geminiLive.ts ──wss──▶ Gemini
//
// The ticket comes back from POST /api/voice/call to the signed-in caller who started the call; it is good once, for
// TICKET_TTL_MS, and only for that call (callManager.ts claimAudio). Frames are JSON text both ways, audio as base64:
//
//   device → Mac   { t: 'a', d: <16 kHz PCM> }     { t: 'end' }  (hang up)
//   Mac → device   { t: 'a', d: <24 kHz PCM> }     { t: 'tr', role: 'you' | 'aasc', delta }
//                  { t: 'int' }  (the person spoke over the voice: drop queued audio)
//                  { t: 'line', up }  (the line to Google is down or back, Dec 27 2026; older apps ignore it)
//                  { t: 'closed', reason }   { t: 'k' }  (keepalive, ignored)
//
// The device's socket closing ends the call: there is no other path for its audio. A phone that lost its network closes
// nothing, so each keepalive also pings, and a device silent for DEVICE_SILENT_MS is taken as gone (Dec 24 2026).

import { AUDIO_CHUNK_MAX, type GeminiCall } from './geminiLive.js';
import type { LiveEvent } from './liveApi.js';

/** How long a call's audio ticket may wait to be used. */
export const TICKET_TTL_MS = 60_000;

/**
 * A `{ t: 'k' }` frame goes to the device this often: iOS may drop a URLSessionWebSocketTask that hears nothing for its
 * 60 s request timeout (a muted call, a long silence), and a text frame is data, where a ping may not count.
 */
export const DEVICE_PING_MS = 20_000;

/** No pong and no frame from the device for this long: it is gone (three keepalives missed). */
export const DEVICE_SILENT_MS = 65_000;

/** The device is too far behind to keep up: audio for it is dropped rather than queued without end. */
export const SEND_BUFFER_MAX = 1024 * 1024;

const AUDIO_PATH_RE = /^\/api\/voice\/call\/([A-Za-z0-9_-]{1,64})\/audio$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** The call id when `url` is a call's audio socket path; null otherwise. */
export function audioPathCall(url: string | undefined): { callId: string; ticket: string } | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url, 'http://localhost');
  } catch {
    return null;
  }
  const m = AUDIO_PATH_RE.exec(u.pathname);
  if (!m) return null;
  return { callId: m[1], ticket: u.searchParams.get('ticket') ?? '' };
}

/** The part of a `ws` WebSocket the relay uses (tests pass a fake). */
export interface DeviceSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  /** A WebSocket ping (ws); the device's own socket answers it with a pong. */
  ping?(): void;
  /** Drops the socket without waiting for the other side (ws). */
  terminate?(): void;
  on(event: 'pong', listener: () => void): unknown;
  on(event: 'message', listener: (data: Buffer | string) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

export interface RelayedCall {
  end(): void;
  onEnded(listener: (reason: string) => void): () => void;
}

const OPEN = 1;

export function relayCallAudio(device: DeviceSocketLike, line: GeminiCall, call: RelayedCall, pingMs = DEVICE_PING_MS): void {
  // Gone before the relay listens (its 'close' already fired, e.g. during a slow hosted check): nobody will hang up.
  if (device.readyState !== OPEN) {
    call.end();
    return;
  }
  let done = false;
  /** Pings sent since the device last answered. Counted, not timed: a Mac that slept sent none meanwhile. */
  let unanswered = 0;
  const givenUpAt = Math.max(1, Math.floor(DEVICE_SILENT_MS / pingMs));
  const pinger = setInterval(() => {
    if (device.ping && unanswered >= givenUpAt) {
      stop();
      call.end();
      device.terminate?.();
      return;
    }
    out({ t: 'k' });
    unanswered += 1;
    if (device.readyState === OPEN) device.ping?.();
  }, pingMs);
  (pinger as { unref?: () => void }).unref?.();
  const out = (frame: Record<string, unknown>, droppable = false): void => {
    if (done || device.readyState !== OPEN) return;
    if (droppable && device.bufferedAmount > SEND_BUFFER_MAX) return;
    device.send(JSON.stringify(frame));
  };

  const unsubs = [
    line.onAudio((d) => out({ t: 'a', d }, true)),
    line.onInterrupted(() => out({ t: 'int' })),
    line.onLineState((up) => out({ t: 'line', up })),
    line.onEvent((e: LiveEvent) => {
      if (typeof e.delta !== 'string') return;
      if (e.type === 'session.input_transcript.delta') out({ t: 'tr', role: 'you', delta: e.delta });
      else if (e.type === 'session.output_transcript.delta') out({ t: 'tr', role: 'aasc', delta: e.delta });
    }),
    call.onEnded((reason) => {
      out({ t: 'closed', reason });
      stop();
      try { device.close(1000, 'call ended'); } catch { /* already gone */ }
    }),
  ];

  function stop(): void {
    if (done) return;
    done = true;
    clearInterval(pinger);
    for (const u of unsubs) u();
  }

  device.on('pong', () => { unanswered = 0; });

  device.on('message', (data) => {
    if (done) return;
    unanswered = 0;
    let frame: unknown;
    try {
      frame = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    const f = frame as { t?: unknown; d?: unknown };
    if (f.t === 'a' && typeof f.d === 'string' && f.d.length > 0 && f.d.length <= AUDIO_CHUNK_MAX && BASE64_RE.test(f.d)) {
      line.sendAudio(f.d);
    } else if (f.t === 'end') {
      call.end();
    }
  });

  device.on('close', () => {
    if (done) return;
    stop();
    call.end();
  });
}
