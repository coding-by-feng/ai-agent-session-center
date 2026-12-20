// desktopCall.ts — the desktop's side of a voice call (Dec 2 2026, phase 2 of session calls).
//
// The phone app's call logic is pure TypeScript with its HTTP and audio parts passed in (mobile/shell/src/voiceCall.ts,
// voiceAudio.ts), so the desktop reuses it as is: this file only supplies a fetch-based requester for this page's own
// server and decides where a call may start. The server does the real checks (server/voice/wiring.ts).
import type { HttpRequester } from '../../../mobile/shell/src/http';
import type { CallLine } from '../../../mobile/shell/src/voiceCall';

/** Requests to this page's own server: same origin, the session cookie, no bearer. */
export function pageRequester(fetchImpl: typeof fetch = (...args) => fetch(...args)): HttpRequester {
  return {
    async request(req) {
      const headers = Object.fromEntries(
        Object.entries(req.headers ?? {}).filter(([k, v]) => !(k.toLowerCase() === 'authorization' && v.trim() === 'Bearer')),
      );
      const aborter = new AbortController();
      const timer = req.timeoutMs ? setTimeout(() => aborter.abort(), req.timeoutMs) : null;
      try {
        const res = await fetchImpl(req.url, {
          method: req.method,
          headers,
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          credentials: 'same-origin',
          signal: aborter.signal,
        });
        const text = await res.text();
        let data: unknown = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        return { status: res.status, data };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

/** This page's server as a call line (no token: the page is signed in by cookie, or is this computer). */
export function pageLine(origin: string = window.location.origin): CallLine {
  return { origin, token: '' };
}

/**
 * Can this page use the microphone, Web Audio and a WebSocket (Gemini calls, Dec 20 2026)? Plain http to another
 * computer is not a secure context, so it has no microphone.
 */
export function pageCanCall(w: { isSecureContext?: boolean; AudioContext?: unknown; WebSocket?: unknown; navigator?: { mediaDevices?: { getUserMedia?: unknown } } } = window): boolean {
  return !!w.isSecureContext && typeof w.AudioContext !== 'undefined' && typeof w.WebSocket !== 'undefined'
    && typeof w.navigator?.mediaDevices?.getUserMedia === 'function';
}
