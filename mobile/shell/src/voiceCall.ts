// voiceCall.ts — the shell's side of a voice call to the Mac (Nov 15 2026).
//
// The Mac's phone page sends the WebView here with `?call=1&back=/path` (src/lib/platform.ts nativeShellCallUrl):
// the shell page (capacitor://localhost, https://localhost) is a secure context, so it can use the microphone; the
// Mac's own page, served over plain http, cannot. The shell signs in with the pairing key like a share does, asks the
// Mac for a call (POST /api/voice/call), then opens the call's audio socket to the Mac with the one-time ticket it got
// back (voiceAudio.ts; since Dec 20 2026, when calls moved to Gemini Live). The Mac holds the Gemini key and the
// Gemini line and drives the call; this side only carries the audio and shows the transcript.
import { bearer, field, jsonHeaders, type HttpRequester } from './http.js';
import { parseReauthRequest } from './reauth.js';
import type { CallBubble } from './native.js';
import { parsePending, type AddedItem } from './callAdd.js';
import { audioSocketUrl } from './voiceAudio.js';
import { parseSaidRows, type SaidRow } from './saidRows.js';

export const CALL_MESSAGES = {
  offline: 'Can’t reach the Mac right now.',
  unpaired: 'This phone is no longer paired with the Mac.',
  pending: 'The Mac hasn’t allowed this phone yet.',
  oldMac: 'This Mac’s AASC is too old for this app’s calls. Update AASC on the Mac.',
  failed: 'The call couldn’t start.',
  microphone: 'AASC can’t use the microphone. Allow it in Settings, then try again.',
  dropped: 'The call dropped.',
} as const;

/** A call to one session (Dec 2 2026): its id for the Mac, its title for the call screen. */
export interface CallSession {
  id: string;
  title: string;
}

const SESSION_ID_MAX = 256;
const SESSION_TITLE_MAX = 120;

/**
 * The Mac's page asking for a call: `?call=1&back=/path`, plus `&session=<id>&title=<name>` for a call to one session;
 * `back` goes through the re-auth rule (a path, nothing else). A session id with control characters is ignored (the
 * call goes to the Voice central); the Mac checks the id itself.
 */
export function parseCallRequest(search: string): { back: string; session?: CallSession } | null {
  const p = new URLSearchParams(search);
  if (p.get('call') !== '1') return null;
  const ok = parseReauthRequest(`?reauth=1&back=${encodeURIComponent(p.get('back') ?? '/')}`);
  if (!ok) return null;
  const id = p.get('session') ?? '';
  if (!id || id.length > SESSION_ID_MAX || /[\u0000-\u001f\u007f]/.test(id)) return ok;
  const title = (p.get('title') ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, SESSION_TITLE_MAX) || 'this session';
  return { ...ok, session: { id, title } };
}

/** Where the call's requests go, signed in. */
export interface CallLine {
  origin: string;
  token: string;
}

/** A started call: its id, and the ws(s) URL (with the one-time ticket) for its audio socket to the Mac. */
export type CallStart = { ok: true; callId: string; audioUrl: string } | { ok: false; message: string };

export async function requestCall(http: HttpRequester, line: CallLine, sessionId?: string): Promise<CallStart> {
  let res;
  try {
    res = await http.request({
      method: 'POST', url: `${line.origin}/api/voice/call`, headers: jsonHeaders(line.token),
      body: sessionId ? { audio: 'pcm16', sessionId } : { audio: 'pcm16' }, timeoutMs: 20_000,
    });
  } catch {
    return { ok: false, message: CALL_MESSAGES.offline };
  }
  if (res.status === 404) return { ok: false, message: CALL_MESSAGES.oldMac };
  if (res.status !== 201) {
    const reason = field(res.data, ['error']);
    return { ok: false, message: typeof reason === 'string' && reason ? reason.slice(0, 200) : CALL_MESSAGES.failed };
  }
  const callId = field(res.data, ['data', 'callId']);
  const ticket = field(res.data, ['data', 'ticket']);
  const audioPath = field(res.data, ['data', 'audioPath']);
  if (typeof callId !== 'string' || typeof ticket !== 'string' || !ticket || typeof audioPath !== 'string') {
    // A Mac from before Gemini answers an SDP: it can't take this app's calls.
    return { ok: false, message: field(res.data, ['data', 'sdp']) !== undefined ? CALL_MESSAGES.oldMac : CALL_MESSAGES.failed };
  }
  const audioUrl = audioSocketUrl(line.origin, audioPath, ticket);
  if (!audioUrl) return { ok: false, message: CALL_MESSAGES.failed };
  return { ok: true, callId, audioUrl };
}

/** Tells the Mac the call is over. Best effort: the Mac also ends a call whose audio stopped. */
export async function requestEnd(http: HttpRequester, line: CallLine, callId: string): Promise<void> {
  await http.request({
    method: 'POST', url: `${line.origin}/api/voice/call/${encodeURIComponent(callId)}/end`, headers: jsonHeaders(line.token), body: {}, timeoutMs: 5_000,
  }).catch(() => undefined);
}

/** `central`: the Voice central's own reply, word for word (Nov 22 2026); the voice says it in its own words. */
export type CallRole = 'you' | 'aasc' | 'central';

export type CallEffect =
  | { kind: 'transcript'; role: CallRole; delta: string }
  | { kind: 'line'; up: boolean }
  | { kind: 'closed'; reason: string };

/** Shown while the Mac's line to Google is down (Dec 27 2026): it is coming back on its own. */
export const LINE_DOWN_NOTICE = 'AASC can’t hear you right now. Your last 30 seconds are kept and sent when the line is back.';

/** What an ended call says, by the Mac's reason; null when there is nothing to explain. */
export function endedMessage(reason: string): string | null {
  if (reason === 'expired') return 'The call reached its time limit.';
  if (reason === 'connection_lost') return 'The line to Google was lost and did not come back.';
  return null;
}

/** What a frame from the Mac's call socket (server/voice/callAudioRelay.ts) means for the screen, or null. */
export function callEventEffect(event: unknown): CallEffect | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { t?: unknown; role?: unknown; delta?: unknown; reason?: unknown; up?: unknown };
  switch (e.t) {
    case 'tr':
      return typeof e.delta === 'string' && (e.role === 'you' || e.role === 'aasc') ? { kind: 'transcript', role: e.role, delta: e.delta } : null;
    case 'line':
      return typeof e.up === 'boolean' ? { kind: 'line', up: e.up } : null;
    case 'closed':
      return { kind: 'closed', reason: typeof e.reason === 'string' ? e.reason : 'closed' };
    default:
      return null;
  }
}

export interface CallTranscriptLine {
  role: CallRole;
  text: string;
  /** A Central line's on-screen part: Markdown the voice never says (server voiceText.ts `splitScreen`, Nov 23 2026). */
  screen?: string;
}

/** The screen keeps this many lines. */
export const TRANSCRIPT_LINES = 40;

export function addTranscript(lines: readonly CallTranscriptLine[], role: CallRole, delta: string, max = TRANSCRIPT_LINES): CallTranscriptLine[] {
  const last = lines[lines.length - 1];
  if (last && last.role === role) return [...lines.slice(0, -1), { role, text: last.text + delta }];
  return [...lines, { role, text: delta }].slice(-max);
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** What the floating call bubble shows for a call screen (Nov 22 2026). */
export function callBubble(s: {
  paused: boolean; muted: boolean; startedAt: number | null; now: number;
  central: { state: CentralState } | null; tasks: ReadonlyArray<{ state: TaskState }>;
  calls?: ReadonlyArray<{ state: string }>;
}): CallBubble {
  return {
    label: s.paused ? 'Paused' : formatDuration(s.now - (s.startedAt ?? s.now)),
    state: s.paused ? 'paused' : s.muted ? 'muted' : 'live',
    alert: s.central?.state === 'needs_you' || s.tasks.some((t) => t.state === 'needs_you')
      // Dec 24 2026: another call's session waits for the person too.
      || (s.calls ?? []).some((c) => c.state === 'approval' || c.state === 'input'),
  };
}

/** The path (with query and hash) of `url` when it is on `origin` and a path the shell may return to; else null. */
export function pageOn(url: string | null, origin: string): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== new URL(origin).origin) return null;
  const path = `${u.pathname}${u.search}${u.hash}`;
  return parseReauthRequest(`?reauth=1&back=${encodeURIComponent(path)}`)?.back === path ? path : null;
}

// ── The Voice central's progress (Nov 22 2026) ──────────────────────────────────────────────────────────────────
// The phone hears only OpenAI's transcript, so it asks the Mac what the Voice central is doing
// (GET /api/voice/call/:id/progress, server/voice/callProgress.ts) every few seconds while the call is live.

export type CentralState = 'working' | 'needs_you' | 'idle' | 'offline';
export type TaskState = 'working' | 'needs_you' | 'stalled' | 'finished' | 'failed' | 'cancelled';

/** The CLI that answers a call; `other` is an agent the Mac lists no commands for (OpenCode). */
export type CentralCli = 'claude' | 'codex' | 'other';

export interface CentralProgress {
  title: string;
  state: CentralState;
  /** The step it is on, in plain words; null when it is not working on this call's question. */
  step: string | null;
  /** How long it has been on this call's question; null when it is not on one. A duration, not the Mac's clock. */
  elapsedMs: number | null;
  /** The CLI it runs (Nov 24 2026): the ＋ Add command list asks for that one's commands. */
  cli?: CentralCli;
}

/** The central as the screen keeps it: `since` on this phone's clock (read time − elapsedMs). */
export interface CentralOnScreen {
  title: string;
  state: CentralState;
  step: string | null;
  since: number | null;
}

/** Puts a read's `elapsedMs` on this phone's clock, so the screen's ticking clock can count on from it. */
export function centralOnScreen(c: CentralProgress | null, readAt: number): CentralOnScreen | null {
  if (!c) return null;
  return { title: c.title, state: c.state, step: c.step, since: c.elapsedMs === null ? null : readAt - c.elapsedMs };
}

export interface CallProgress {
  central: CentralProgress | null;
  tasks: Array<{ title: string; state: TaskState }>;
  replies: Array<{ at: number; text: string; screen?: string }>;
  /** What the person added on the call screen, waiting for their next question (Nov 24 2026). */
  pending: AddedItem[];
  /** What the person said that the called session has not got yet (Dec 27 2026); '' when nothing waits. */
  unsent: string;
  /** The same, one row for each thing said (Jan 2 2027, saidRows.ts); empty from a Mac from before them. */
  rows: SaidRow[];
  /** The person said "pause the call" (Dec 15 2026): pause as the Pause button does. Given once by the Mac. */
  pause?: true;
}

const CENTRAL_STATES: readonly string[] = ['working', 'needs_you', 'idle', 'offline'];
const TASK_STATES: readonly string[] = ['working', 'needs_you', 'stalled', 'finished', 'failed', 'cancelled'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The Mac's progress answer, keeping only well-formed parts; null when it isn't one. */
export function parseProgress(data: unknown): CallProgress | null {
  if (!isObj(data)) return null;
  const c = data.central;
  const central: CentralProgress | null = isObj(c) && typeof c.title === 'string'
    ? {
        title: c.title,
        state: CENTRAL_STATES.includes(String(c.state)) ? (c.state as CentralState) : 'working',
        step: typeof c.step === 'string' ? c.step : null,
        elapsedMs: isFiniteNum(c.elapsedMs) && c.elapsedMs >= 0 ? c.elapsedMs : null,
        ...(typeof c.cli === 'string' && c.cli !== '' ? { cli: c.cli === 'claude' || c.cli === 'codex' ? c.cli : 'other' as const } : {}),
      }
    : null;
  const tasks = Array.isArray(data.tasks)
    ? data.tasks.filter((t): t is { title: string; state: TaskState } => isObj(t) && typeof t.title === 'string' && TASK_STATES.includes(String(t.state)))
      .map((t) => ({ title: t.title, state: t.state }))
    : [];
  const replies = Array.isArray(data.replies)
    ? data.replies.filter((r): r is { at: number; text: string; screen?: unknown } => isObj(r) && isFiniteNum(r.at) && typeof r.text === 'string')
      .map((r) => ({ at: r.at, text: r.text, ...(typeof r.screen === 'string' && r.screen.trim() !== '' ? { screen: r.screen } : {}) }))
    : [];
  return { central, tasks, replies, pending: parsePending(data.pending), unsent: typeof data.unsent === 'string' ? data.unsent : '', rows: parseSaidRows(data.rows), ...(data.control === 'pause' ? { pause: true as const } : {}) };
}

/** What the Voice central is doing for this call, or null (an older Mac, a refusal, no network). Never throws. */
export async function requestProgress(http: HttpRequester, line: CallLine, callId: string): Promise<CallProgress | null> {
  try {
    const res = await http.request({
      method: 'GET', url: `${line.origin}/api/voice/call/${encodeURIComponent(callId)}/progress`, headers: bearer(line.token), timeoutMs: 5_000,
    });
    return res.status === 200 ? parseProgress(field(res.data, ['data'])) : null;
  } catch {
    return null;
  }
}

/** Adds each reply not yet shown as a Central line (by its `at`); the same lines back when there is nothing new. */
export function addCentralReplies(
  lines: readonly CallTranscriptLine[], seen: readonly number[], replies: CallProgress['replies'], max = TRANSCRIPT_LINES,
): { lines: readonly CallTranscriptLine[]; seen: readonly number[] } {
  const fresh = replies.filter((r) => !seen.includes(r.at) && r.text.trim() !== '');
  if (fresh.length === 0) return { lines, seen };
  return {
    lines: [...lines, ...fresh.map((r) => ({ role: 'central' as const, text: r.text, ...(r.screen ? { screen: r.screen } : {}) }))].slice(-max),
    seen: [...seen, ...fresh.map((r) => r.at)],
  };
}
