// callControl.ts — several calls on one computer (Dec 24 2026): pause / resume one call, and the list of live calls.
//
//   POST /api/voice/call/:id/pause { paused }   200 done · 404 not_found · 502 resume_failed (the call has ended) ·
//                                               504 timeout (35 s server cap: it may still settle either way)
//   GET  /api/voice/active-calls                { calls: VoiceCallSummary[] }  (not the saved-call list /voice/calls)
//
// Pure, with the requester passed in (as mobile/shell/src/voiceCall.ts), so the store's tests use a fake server.
import { z } from 'zod';
import { field, jsonHeaders, bearer, type HttpRequester } from '../../../mobile/shell/src/http';
import type { CallLine } from '../../../mobile/shell/src/voiceCall';

export type CallWaiting = 'approval' | 'input';

const SummarySchema = z.object({
  callId: z.string().min(1).max(128),
  startedAt: z.number(),
  target: z.object({ sessionId: z.string().max(256), title: z.string().max(512) }).nullable(),
  centralId: z.string().max(128).optional(),
  paused: z.boolean(),
  pausedAt: z.number().nullable(),
  pausedForMs: z.number().nullable(),
  live: z.boolean(),
  waiting: z.enum(['approval', 'input']).nullable(),
});
export type VoiceCallSummary = z.infer<typeof SummarySchema>;

/** The server's list, keeping the well-formed calls; null when the answer is not a list at all. */
export function parseActiveCalls(data: unknown): VoiceCallSummary[] | null {
  const calls = field(data, ['calls']);
  if (!Array.isArray(calls)) return null;
  return calls.flatMap((c) => {
    const parsed = SummarySchema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The calls this page may control, oldest first; null on a refusal, no network or a server too old to say. */
export async function requestActiveCalls(http: HttpRequester, line: CallLine): Promise<VoiceCallSummary[] | null> {
  try {
    const res = await http.request({ method: 'GET', url: `${line.origin}/api/voice/active-calls`, headers: bearer(line.token), timeoutMs: 5_000 });
    return res.status === 200 ? parseActiveCalls(field(res.data, ['data'])) : null;
  } catch {
    return null;
  }
}

/**
 * `ended`: the server no longer holds the call (404), or could not bring it back (502 resume_failed).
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
