// callControl.ts — several calls on one computer (Dec 24 2026): pause / resume one call, and the list of live calls.
//
//   POST /api/voice/call/:id/pause { paused }   200 done · 404 not_found · 502 resume_failed (the call has ended) ·
//                                               504 timeout (35 s server cap: it may still settle either way)
//   GET  /api/voice/active-calls                { calls: VoiceCallSummary[] }  (not the saved-call list /voice/calls)
//
// Pure, with the requester passed in. The desktop's calls use it too (src/lib/voice/callControl.ts re-exports it).
import { bearer, field, jsonHeaders, type HttpRequester } from './http.js';
import type { CallLine } from './voiceCall.js';

export type CallWaiting = 'approval' | 'input';

export interface VoiceCallSummary {
  callId: string;
  startedAt: number;
  /** The called session; null for a call to the Voice central. */
  target: { sessionId: string; title: string } | null;
  centralId?: string;
  paused: boolean;
  pausedAt: number | null;
  pausedForMs: number | null;
  live: boolean;
  /** What the called session waits on; always null for a Voice-central call. */
  waiting: CallWaiting | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const numOrNull = (v: unknown): v is number | null => v === null || isNum(v);

/** One listed call, or null when any part of it is not what the Mac sends. */
function parseCall(c: unknown): VoiceCallSummary | null {
  if (!isObj(c) || !isText(c.callId, 128) || c.callId === '' || !isNum(c.startedAt)) return null;
  if (typeof c.paused !== 'boolean' || typeof c.live !== 'boolean' || !numOrNull(c.pausedAt) || !numOrNull(c.pausedForMs)) return null;
  if (c.waiting !== null && c.waiting !== 'approval' && c.waiting !== 'input') return null;
  if (c.centralId !== undefined && !isText(c.centralId, 128)) return null;
  const t = c.target;
  if (t !== null && !(isObj(t) && isText(t.sessionId, 256) && isText(t.title, 512))) return null;
  return {
    callId: c.callId, startedAt: c.startedAt,
    target: t === null ? null : { sessionId: t.sessionId as string, title: t.title as string },
    ...(c.centralId === undefined ? {} : { centralId: c.centralId }),
    paused: c.paused, pausedAt: c.pausedAt, pausedForMs: c.pausedForMs, live: c.live, waiting: c.waiting,
  };
}

/** The server's list, keeping the well-formed calls; null when the answer is not a list at all. */
export function parseActiveCalls(data: unknown): VoiceCallSummary[] | null {
  const calls = field(data, ['calls']);
  if (!Array.isArray(calls)) return null;
  return calls.flatMap((c) => parseCall(c) ?? []);
}

/** The calls this caller may control, oldest first; null on a refusal, no network or a server too old to say. */
export async function requestActiveCalls(http: HttpRequester, line: CallLine): Promise<VoiceCallSummary[] | null> {
  try {
    const res = await http.request({ method: 'GET', url: `${line.origin}/api/voice/active-calls`, headers: bearer(line.token), timeoutMs: 5_000 });
    return res.status === 200 ? parseActiveCalls(field(res.data, ['data'])) : null;
  } catch {
    return null;
  }
}

/**
 * `ended`: the server no longer holds the call (404), or could not bring it back (502 resume_failed). A Mac from
 * before Dec 24 2026 has no such route and also answers 404: a phone trusts `ended` only from a Mac that lists calls.
 * `unsure`: no answer in time (504, or none at all): the live-call list says how it settled.
 */
export type PauseResult = { ok: true } | { ok: false; ended: boolean; unsure: boolean };

/** Over the server's own switch cap (SWITCH_TIMEOUT_MS = 35 s), so its 504 arrives first. */
const PAUSE_TIMEOUT_MS = 40_000;

export async function requestPause(http: HttpRequester, line: CallLine, callId: string, paused: boolean): Promise<PauseResult> {
  try {
    const res = await http.request({
      method: 'POST', url: `${line.origin}/api/voice/call/${encodeURIComponent(callId)}/pause`, headers: jsonHeaders(line.token),
      body: { paused }, timeoutMs: PAUSE_TIMEOUT_MS,
    });
    if (res.status === 200) return { ok: true };
    return { ok: false, ended: res.status === 404 || res.status === 502, unsure: res.status === 504 };
  } catch {
    return { ok: false, ended: false, unsure: true };
  }
}
