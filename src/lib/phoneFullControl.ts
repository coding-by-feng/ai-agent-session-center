/**
 * phoneFullControl — Full control from the phone app (Dec 24 2026): run commands, change files and change the Mac's
 * settings, once the Mac switched it on for this phone and the person unlocked it.
 *
 * The page can't unlock by itself. The Mac hands it a one-time number; the app's own half asks for Face ID, a
 * fingerprint or the passcode and answers the number with this phone's key, which the page never sees:
 *   iOS      `window.webkit.messageHandlers.aascFullControl` + an `aasc-full-control` event (FullControlBridge.swift)
 *   Android  `window.aascFullControl`, a WebMessageListener (FullControlBridge.kt)
 * The Mac checks the answer and opens Full control for ten minutes (server/mobile/fullControl.ts).
 */
import { readJson } from '@/lib/requestJson';

export const FULL_CONTROL_HANDLER = 'aascFullControl';
export const FULL_CONTROL_EVENT = 'aasc-full-control';

export type FullControlAnswer =
  | { id: string; state: 'proof'; proof: string }
  | { id: string; state: 'cancelled' }
  | { id: string; state: 'failed'; message: string };

export function readFullControlAnswer(detail: unknown): FullControlAnswer | null {
  if (!detail || typeof detail !== 'object') return null;
  const { id, state, proof, message } = detail as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  if (state === 'proof') return typeof proof === 'string' && /^[0-9a-f]{64}$/.test(proof) ? { id, state, proof } : null;
  if (state === 'cancelled') return { id, state };
  if (state === 'failed') return { id, state, message: typeof message === 'string' && message ? message.slice(0, 200) : 'That didn’t unlock. Try again.' };
  return null;
}

interface Port {
  postMessage(message: unknown): void;
  addEventListener?(type: 'message', listener: (event: Event) => void): void;
  removeEventListener?(type: 'message', listener: (event: Event) => void): void;
}
type AppWindow = Window & {
  webkit?: { messageHandlers?: Record<string, Port | undefined> };
  aascFullControl?: Port;
};

const portOf = (win: AppWindow): { ios: boolean; port: Port } | null => {
  const ios = win.webkit?.messageHandlers?.[FULL_CONTROL_HANDLER];
  if (typeof ios?.postMessage === 'function') return { ios: true, port: ios };
  const android = win.aascFullControl;
  return typeof android?.postMessage === 'function' && typeof android.addEventListener === 'function' ? { ios: false, port: android } : null;
};

/** Can this app ask for Face ID and the like for the page? An app from before this build can't. */
export function appCanUnlock(win: Window = window): boolean {
  return portOf(win as AppWindow) !== null;
}

/** Longer than anyone looks at the question: an app that never answers must not leave the button waiting. */
const ANSWER_TIMEOUT_MS = 60_000;

/** Ask the app, right after a tap: it takes the question only then. */
export function askApp(nonce: string, device: string, win: Window = window): Promise<FullControlAnswer> {
  const found = portOf(win as AppWindow);
  const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  if (!found) return Promise.resolve({ id, state: 'failed', message: 'Update the AASC app on this phone first.' });
  const { ios, port } = found;
  return new Promise((resolve) => {
    const hear = (event: Event) => {
      let detail: unknown = ios ? (event as CustomEvent<unknown>).detail : null;
      if (!ios) {
        try { detail = JSON.parse(String((event as MessageEvent<unknown>).data)); } catch { return; }
      }
      const answer = readFullControlAnswer(detail);
      if (answer?.id === id) done(answer);
    };
    const done = (answer: FullControlAnswer) => {
      clearTimeout(timer);
      if (ios) win.removeEventListener(FULL_CONTROL_EVENT, hear);
      else port.removeEventListener?.('message', hear);
      resolve(answer);
    };
    const timer = setTimeout(() => done({ id, state: 'cancelled' }), ANSWER_TIMEOUT_MS);
    if (ios) win.addEventListener(FULL_CONTROL_EVENT, hear);
    else port.addEventListener?.('message', hear);
    const request = { id, action: 'unlock', nonce, device };
    port.postMessage(ios ? request : JSON.stringify(request));
  });
}

// ── The Mac ──────────────────────────────────────────────────────────────────

export type FullControlState = 'off' | 'locked' | 'open';
export interface FullControlStatus {
  state: FullControlState;
  /** While open: how long is left. */
  openForMs: number;
  encrypted: boolean;
}

/** This phone's Full control on the Mac; null where nothing limits the page (a browser signed in with the password). */
export async function loadFullControlStatus(): Promise<FullControlStatus | null> {
  const res = await fetch('/api/phone-control');
  if (res.status === 404) return null;
  const { data } = await readJson<{ data: FullControlStatus }>(res, 'Could not ask the Mac');
  return { state: data.state, openForMs: Number(data.openForMs) || 0, encrypted: data.encrypted === true };
}

const post = (path: string, body: object = {}) =>
  fetch(`/api/phone-control/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export interface Challenge { nonce: string; device: string }

export async function fetchChallenge(): Promise<Challenge> {
  return (await readJson<{ data: Challenge }>(await post('challenge'), 'Could not ask the Mac')).data;
}

/** How long it is open for now, in ms. */
export async function sendProof(nonce: string, proof: string): Promise<number> {
  return (await readJson<{ data: { openForMs: number } }>(await post('unlock', { nonce, proof }), 'That didn’t unlock')).data.openForMs;
}

/** The server's three refusals (server/mobile/phoneFullGate.ts): the screen says what to do instead of an error. */
export function isFullControlCode(code: unknown): boolean {
  return code === 'FULL_CONTROL_OFF' || code === 'FULL_CONTROL_LOCKED' || code === 'FULL_CONTROL_PLAIN';
}
