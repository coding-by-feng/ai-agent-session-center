// voiceRouter.ts — the voice call's routes (mounted under /api, after authMiddleware and the phone allow-list).
//
//   GET  /voice/status            can a call start: Gemini key set, Voice central ready (and shared), a call in progress
//   POST /voice/call  { audio: 'pcm16', sessionId? }  start a call on Gemini Live (Dec 20 2026) → { callId, ticket,
//                                 audioPath }: the device then opens ws audioPath?ticket=… for the audio
//                                 (callAudioRelay.ts). With sessionId, a call to that one session (sessionBrain.ts,
//                                 Dec 2 2026), no central. A body with `sdp` is an app from before Gemini: 426.
//   POST /voice/call/:id/end      end that call (this Mac: any call; a remote device: only its own)
//   POST /voice/call/:id/pause { paused }  pause (no Gemini socket, updates held) or resume that call (Dec 24 2026);
//                                 resuming pauses the call live now; same owner rule
//   GET  /voice/active-calls      the caller's own calls, live and paused (Dec 24 2026; GET /voice/calls is the saved
//                                 calls for review, callRecordsRouter.ts)
//   GET  /voice/call/:id/progress what the Voice central is doing for that call (callProgress.ts), same owner rule
//   POST /voice/call/:id/attach   a photo, video or file from the call screen's ＋ Add (raw bytes, Nov 24 2026),
//                                 held for the person's next question (callAttach.ts); same owner rule
//   POST /voice/call/:id/skill { name }  a /command or $skill for the next question
//   DELETE /voice/call/:id/attach/:attachId  take one back before the question
//   PUT  /voice/call/:id/rows/:rowId { text }   new words for a "Not sent yet" row (callRows.ts); same owner rule
//   DELETE /voice/call/:id/rows/:rowId           delete it, with its files
//   PUT  /voice/call/:id/rows { ids }            their order
//   POST /voice/call/:id/rows/send { to: 'queue' | 'session' }   Queue all / Send now
//   GET  /voice/settings          this Mac only: the settings, never the key
//   PUT  /voice/settings          this Mac only: { apiKey? (OpenAI, dictation), geminiApiKey? (calls), voice?, brainCentralId?, language?, vocabularyFromPrompts? }
//   GET  /voice/centrals          the Global centrals this caller may choose to answer calls, and which one does
//   PUT  /voice/brain { centralId }  choose one of those (Dec 19 2026, plan D15: a phone picks who answers "Call AASC")
//   POST /voice/dictate { audio, mime }  a held-🎙 clip from the phone app → { text } (dictation.ts). It needs the
//                                 key but no Voice central: the text goes back to the page's own input box, and
//                                 the routes that send a prompt check the session as they always do.
//
// A paired phone may start a call only when the Voice central is shared with remote devices: what the central says
// can name any session, and a phone can already read a shared central's chat, so sharing it is the consent.

import express, { Router } from 'express';
import { rmSync } from 'fs';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import log from '../logger.js';
import { CallBusyError, SwitchTimeoutError, mayControl, type CallInfo, type CallOwner } from './callManager.js';
import type { SessionTarget } from './sessionBrain.js';
import type { CallProgressView } from './callProgress.js';
import {
  CALL_ATTACH_MAX_BYTES, attachmentKind, cleanFileName, extensionFor, saveCallUpload, skillPick, MAX_CALL_ATTACHMENTS,
  type CallAttachment,
} from './callAttach.js';
import { ROW_TEXT_MAX } from './callRows.js';
import type { VoiceCall } from './voiceCall.js';
import { LiveApiError, type LiveFailure } from './liveApi.js';
import { LANGUAGES, type Language } from './contextPack.js';
import { DICTATION_MIME_TYPES, type TranscribeInput } from './dictation.js';
import {
  publicVoiceSettings, VOICE_NAME_RE, type VoiceSettings, type VoiceSettingsPatch,
} from './voiceSettings.js';

/** An SDP offer is a few kilobytes; OpenAI's own example caps the request at 64 KB. */

/** Calls that may be started per minute, from all devices together: each one opens a paid OpenAI session. */
export const CALL_STARTS_PER_MINUTE = 6;

/** A dictation clip: two minutes of 32 kbit/s AAC is under 0.5 MB. */
export const DICTATION_AUDIO_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The dictate route's whole JSON body: the clip as base64 (4/3 of its bytes) and a few fields. The route gets its
 * own parser with this limit, mounted ahead of the global 50 MB one (server/index.ts), so an oversized body is
 * refused while it is read, not after it has been held in memory and parsed.
 */
export const DICTATE_BODY_LIMIT = Math.ceil(DICTATION_AUDIO_MAX_BYTES / 3) * 4 + 1_024;

/** Less than this is a tap, not speech (a container header alone is a few hundred bytes). */
export const DICTATION_AUDIO_MIN_BYTES = 1_000;

/** Clips a device may send per minute: each one is a paid OpenAI request. */
export const DICTATIONS_PER_MINUTE = 20;

/** Remote callers counted apart; past this many, the oldest count is dropped. */
const DICTATION_CALLERS_MAX = 64;

export type BrainState = 'ready' | 'no_central' | 'no_choice' | 'not_running' | 'centrals_off';

export interface BrainStatus {
  state: BrainState;
  centralId: string | null;
  title: string | null;
  /** Shared with remote devices (`remoteVisible`): a phone may call only then. */
  shared: boolean;
}

/** A Global central a caller may pick to answer calls (plan D15). */
export interface VoiceCentralChoice {
  centralId: string;
  title: string;
  /** Running in a terminal now. */
  running: boolean;
}

export interface VoiceRouterDeps {
  isLocal(req: Request): boolean;
  /** May this caller read and change the call settings: this Mac, or a phone with Full control? Omitted: `isLocal`. */
  mayManage?(req: Request): boolean;
  /**
   * The Global centrals this caller may pick (plan D15): every one for this Mac, only those shared with remote
   * devices for anyone else. Absent: the two routes answer 404, as an older Mac would.
   */
  centralChoices?(isLocal: boolean): VoiceCentralChoice[];
  /** A stable key for a remote caller's sign-in (its token lineage), or '' when there is none. */
  callerKey(req: Request): string;
  settings(): VoiceSettings;
  saveSettings(patch: VoiceSettingsPatch): VoiceSettings;
  brain(): BrainStatus;
  startCall(input: { owner: CallOwner; target?: SessionTarget | null }): Promise<{ callId: string; ticket: string }>;
  /** May this caller call that session (Dec 2 2026)? Its target, or why not. */
  sessionTarget?(sessionId: string, owner: CallOwner): SessionCallCheck;
  endCall(callId: string, caller: CallOwner): boolean;
  /** Every call on this computer (callManager.calls); the routes show a caller only what mayControl allows. */
  calls(): CallInfo[];
  /** Pauses or resumes a call for a caller who may control it (callManager.setPaused); null: no such call for them. */
  setPaused?(callId: string, caller: CallOwner, paused: boolean): Promise<{ paused: boolean; active: boolean } | null>;
  /** The caller's own calls as the call screens list them (wiring.ts); absent: GET /voice/active-calls is 404. */
  listCalls?(caller: CallOwner): VoiceCallSummary[];
  /** The progress of that call for this caller (callProgress.ts), or null when there is none they may see. */
  callProgress?(callId: string, caller: CallOwner): CallProgressView | null;
  /** A clip's words, through OpenAI (dictation.ts), with this caller's vocabulary; throws LiveApiError. */
  transcribe(input: TranscribeInput, owner: CallOwner): Promise<string>;
  /** What that call holds for its next question, for this caller (callAttach.ts), or null for another call or device. */
  callAttachments?(callId: string, caller: CallOwner): CallAttachments | null;
  /** That call's rows, for this caller, or null for another call or device. */
  callRows?(callId: string, caller: CallOwner): CallRowActions | null;
  /** Where attached files are saved; the prompt-media folder by default. */
  attachDir?: string;
  now?(): number;
}

/** One call as GET /voice/active-calls lists it (Dec 24 2026). */
export interface VoiceCallSummary {
  callId: string;
  startedAt: number;
  /** The called session; null for a call to the Voice central. */
  target: { sessionId: string; title: string } | null;
  /** The Voice central answering a Voice-central call, when one is ready. */
  centralId?: string;
  paused: boolean;
  /** When it was paused, on this Mac's clock; null while live. */
  pausedAt: number | null;
  /** How long it has been paused (no clock to compare); null while live. */
  pausedForMs: number | null;
  /** The live one of this computer (at most one). */
  live: boolean;
  /** The called session waits on an approval or a question; always null for a Voice-central call. */
  waiting: 'approval' | 'input' | null;
}

export type SessionCallCheck =
  | { ok: true; target: SessionTarget }
  | { ok: false; status: number; code: string; error: string };

/** The part of a live call the ＋ Add routes use (voiceCall.ts). */
export interface CallAttachments {
  attach(item: Omit<CallAttachment, 'id'>, since?: number): CallAttachment | null;
  saidSoFar?(): number;
  detach(id: string): boolean;
  pending(): readonly CallAttachment[];
}

/** The part of a live call the rows' routes use (voiceCall.ts). */
export type CallRowActions = Pick<VoiceCall, 'editRow' | 'removeRow' | 'reorderRows' | 'sendRows'>;

const rowBody = z.object({ text: z.string().max(ROW_TEXT_MAX).refine((t) => t.trim() !== '') }).strict();
const rowOrderBody = z.object({ ids: z.array(z.string().min(1).max(40)).max(200) }).strict();
const rowSendBody = z.object({ to: z.enum(['queue', 'session']) }).strict();

const skillBody = z.object({ name: z.string().min(2).max(81) }).strict();

const shown = ({ id, kind, name }: CallAttachment) => ({ id, kind, name });

/** A header's value, URL-decoded when it can be. */
function headerText(req: Request, name: string): string {
  const raw = req.headers[name];
  const v = Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
  try { return decodeURIComponent(v); } catch { return v; }
}

const callBody = z.object({
  /** The audio the device sends and plays: 16 kHz PCM up, 24 kHz PCM down (callAudioRelay.ts). */
  audio: z.literal('pcm16'),
  sessionId: z.string().min(1).max(256).optional(),
}).strict();

/** A phone app from before Dec 20 2026 sends its WebRTC offer; it can't carry a Gemini call. */
export const OLD_APP_MESSAGE = 'Update the AASC app to call: calls now use Gemini and need the newer app.';

const settingsBody = z.object({
  apiKey: z.string().trim().min(20).max(300).regex(/^\S+$/).nullable().optional(),
  geminiApiKey: z.string().trim().min(20).max(300).regex(/^\S+$/).nullable().optional(),
  voice: z.string().regex(VOICE_NAME_RE).optional(),
  brainCentralId: z.string().min(1).max(128).nullable().optional(),
  language: z.enum(LANGUAGES as [Language, ...Language[]]).optional(),
  vocabularyFromPrompts: z.boolean().optional(),
}).strict();

const brainBody = z.object({ centralId: z.string().min(1).max(128) }).strict();

const pauseBody = z.object({ paused: z.boolean() }).strict();

/** The call /voice/status names for a caller: its live one, else its newest, else (no id) the live call of another. */
function statusCall(all: readonly CallInfo[], caller: CallOwner): { callId: string | null; startedAt: number; mine: boolean; paused: boolean } | null {
  const mine = all.filter((c) => mayControl(c, caller));
  const pick = mine.find((c) => c.live) ?? mine[mine.length - 1] ?? all.find((c) => c.live) ?? null;
  if (!pick) return null;
  const controls = mayControl(pick, caller);
  return { callId: controls ? pick.callId : null, startedAt: pick.startedAt, mine: !caller.isLocal && controls, paused: pick.paused };
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const dictateBody = z.object({
  // Checked for size by hand below, so an oversized clip is told 413 and not just "invalid".
  audio: z.string().min(1),
  mime: z.enum(DICTATION_MIME_TYPES as [string, ...string[]]),
}).strict();

const BRAIN_REFUSAL: Record<Exclude<BrainState, 'ready'>, string> = {
  no_central: 'No Voice central: start a global central session in AASC.',
  no_choice: 'Choose a Voice central in Settings → CENTRAL: several global centrals are running.',
  not_running: 'The Voice central is not running: reconnect it in AASC.',
  centrals_off: 'Central sessions are off: turn them on in Settings → CENTRAL and restart AASC.',
};

const LIVE_REFUSAL: Record<LiveFailure, string> = {
  key: 'Google refused the Gemini API key: check it in Settings → CENTRAL.',
  access: 'This Gemini API key has no access to Gemini Live.',
  rate: 'Gemini is rate-limiting voice calls: try again shortly.',
  bad_request: 'Gemini refused the call setup (check the voice in Settings → CENTRAL).',
  upstream: 'Gemini failed to start the call: try again.',
  network: 'This Mac could not reach Gemini.',
};

const DICTATE_REFUSAL: Record<LiveFailure, string> = {
  key: 'OpenAI refused the API key: check it in Settings → CENTRAL on the Mac.',
  access: 'This OpenAI project has no access to speech to text.',
  rate: 'OpenAI is rate-limiting speech to text: try again shortly.',
  bad_request: 'OpenAI could not read the recording.',
  upstream: 'OpenAI failed to turn the recording into text: try again.',
  network: 'The Mac could not reach OpenAI.',
};

/**
 * The middleware for `/api/voice/dictate`, to mount before the global JSON parser: its own body limit, and a
 * JSON answer (never Express's error page, which carries a stack) for a body that is too large or not JSON.
 */
export function dictateBodyParser(): [RequestHandler, (err: unknown, req: Request, res: Response, next: NextFunction) => void] {
  return [
    express.json({ limit: DICTATE_BODY_LIMIT }),
    (err, _req, res, next) => {
      if (res.headersSent) { next(err); return; }
      const tooLarge = (err as { type?: unknown } | null)?.type === 'entity.too.large';
      if (tooLarge) refuse(res, 413, 'too_large', 'That recording is too long: keep it under two minutes.');
      else refuse(res, 400, 'invalid', 'The recording did not arrive whole: try again.');
    },
  ];
}

function refuse(res: Response, status: number, code: string, error: string): void {
  res.status(status).json({ success: false, code, error });
}

export function createVoiceRouter(deps: VoiceRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? Date.now;
  const starts: number[] = [];

  const ownerOf = (req: Request): CallOwner => {
    const isLocal = deps.isLocal(req);
    return { isLocal, key: isLocal ? '' : deps.callerKey(req) };
  };

  /** Counts a start against the per-minute budget; false when it is spent. */
  const takeStart = (): boolean => {
    const at = now();
    while (starts.length > 0 && at - starts[0] >= 60_000) starts.shift();
    if (starts.length >= CALL_STARTS_PER_MINUTE) return false;
    starts.push(at);
    return true;
  };

  router.get('/voice/status', (req: Request, res: Response) => {
    const s = deps.settings();
    const brain = deps.brain();
    // A device the central is not shared with learns only that it exists, not what it is called.
    const caller = ownerOf(req);
    const seen = caller.isLocal || brain.shared ? brain : { ...brain, centralId: null, title: null };
    // Another device learns only that a call is on, never its id (the id is what ends it).
    const call = statusCall(deps.calls(), caller);
    res.json({
      success: true,
      data: { configured: s.geminiApiKey !== null, voice: s.voice, brain: seen, call },
    });
  });

  router.post('/voice/call', async (req: Request, res: Response) => {
    if (req.body && typeof req.body === 'object' && 'sdp' in req.body) { refuse(res, 426, 'update_app', OLD_APP_MESSAGE); return; }
    const parsed = callBody.safeParse(req.body);
    if (!parsed.success) { refuse(res, 400, 'invalid', "audio must be 'pcm16'; sessionId is optional"); return; }
    if (deps.settings().geminiApiKey === null) { refuse(res, 409, 'no_key', 'Add a Gemini API key in Settings → CENTRAL on this Mac.'); return; }
    const owner = ownerOf(req);
    let target: SessionTarget | null = null;
    if (parsed.data.sessionId !== undefined) {
      // A call to one session needs no Voice central (Dec 2 2026).
      const check = deps.sessionTarget?.(parsed.data.sessionId, owner)
        ?? { ok: false as const, status: 404, code: 'not_found', error: 'That session is not here.' };
      if (!check.ok) { refuse(res, check.status, check.code, check.error); return; }
      target = check.target;
    } else {
      const brain = deps.brain();
      if (brain.state !== 'ready') { refuse(res, 409, brain.state, BRAIN_REFUSAL[brain.state]); return; }
      if (!owner.isLocal && !brain.shared) {
        refuse(res, 403, 'not_shared', 'Share the Voice central with remote devices (📡 on its card) to call it from this device.');
        return;
      }
    }
    if (!takeStart()) { refuse(res, 429, 'rate_limited', 'Too many calls in a minute: wait a moment and call again.'); return; }
    try {
      const call = await deps.startCall({ owner, target });
      res.status(201).json({ success: true, data: { ...call, audioPath: `/api/voice/call/${encodeURIComponent(call.callId)}/audio` } });
    } catch (err) {
      if (err instanceof CallBusyError) { refuse(res, 409, 'busy', 'Another call is starting: try again in a moment.'); return; }
      if (err instanceof LiveApiError) {
        log.warn('voice', `Starting a call failed (${err.reason}, HTTP ${err.status}): ${err.message}`);
        refuse(res, 502, err.reason, LIVE_REFUSAL[err.reason]);
        return;
      }
      log.error('voice', `Starting a call failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'The call could not start.');
    }
  });

  /** Each device's recent clips (this Mac shares one count; so do callers with no sign-in key). */
  const clips = new Map<string, number[]>();
  const takeClip = (who: string): boolean => {
    const at = now();
    const recent = (clips.get(who) ?? []).filter((t) => at - t < 60_000);
    clips.delete(who);
    if (recent.length >= DICTATIONS_PER_MINUTE) {
      clips.set(who, recent);
      return false;
    }
    clips.set(who, [...recent, at]);
    // A Map keeps insertion order, and every use re-inserts: the first key is the one idle longest.
    if (clips.size > DICTATION_CALLERS_MAX) clips.delete(clips.keys().next().value as string);
    return true;
  };

  router.post('/voice/dictate', async (req: Request, res: Response) => {
    const parsed = dictateBody.safeParse(req.body);
    if (!parsed.success) { refuse(res, 400, 'invalid', 'audio (base64) and mime (a recorded audio type) are required'); return; }
    const { audio, mime } = parsed.data;
    if (audio.length > Math.ceil(DICTATION_AUDIO_MAX_BYTES / 3) * 4) { refuse(res, 413, 'too_large', 'That recording is too long: keep it under two minutes.'); return; }
    if (!BASE64_RE.test(audio)) { refuse(res, 400, 'invalid', 'audio must be base64'); return; }
    const clip = Buffer.from(audio, 'base64');
    if (clip.length < DICTATION_AUDIO_MIN_BYTES) { refuse(res, 400, 'invalid', 'That recording is too short to hold speech.'); return; }
    const apiKey = deps.settings().apiKey;
    if (apiKey === null) { refuse(res, 409, 'no_key', 'Add an OpenAI API key in Settings → CENTRAL on the Mac to dictate.'); return; }
    const owner = ownerOf(req);
    if (!takeClip(owner.isLocal ? 'local' : `remote:${owner.key}`)) {
      refuse(res, 429, 'rate_limited', 'Too many recordings in a minute: wait a moment and try again.');
      return;
    }
    try {
      const text = await deps.transcribe({ apiKey, audio: clip, mime }, owner);
      res.json({ success: true, data: { text } });
    } catch (err) {
      if (err instanceof LiveApiError) {
        log.warn('voice', `Dictation failed (${err.reason}, HTTP ${err.status}): ${err.message.split(apiKey).join('***')}`);
        refuse(res, 502, err.reason, DICTATE_REFUSAL[err.reason]);
        return;
      }
      log.error('voice', `Dictation failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'The recording could not be turned into text.');
    }
  });

  router.post('/voice/call/:id/end', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!deps.endCall(id, ownerOf(req))) { refuse(res, 404, 'not_found', 'No such call'); return; }
    res.json({ success: true, data: { ended: id } });
  });

  router.post('/voice/call/:id/pause', async (req: Request, res: Response) => {
    if (!deps.setPaused) { refuse(res, 404, 'not_found', 'No such call'); return; }
    const parsed = pauseBody.safeParse(req.body);
    if (!parsed.success) { refuse(res, 400, 'invalid', 'paused (true or false) is required'); return; }
    const id = String(req.params.id ?? '');
    try {
      const done = await deps.setPaused(id, ownerOf(req), parsed.data.paused);
      if (done === null) { refuse(res, 404, 'not_found', 'No such call'); return; }
      if (!done.active) { refuse(res, 502, 'resume_failed', 'The call could not be resumed and has ended.'); return; }
      res.json({ success: true, data: { callId: id, paused: done.paused } });
    } catch (err) {
      if (err instanceof SwitchTimeoutError) { refuse(res, 504, 'timeout', 'The call took too long to pause or resume: try again.'); return; }
      log.error('voice', `Pausing a call failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'The call could not be paused or resumed.');
    }
  });

  router.get('/voice/active-calls', (req: Request, res: Response) => {
    if (!deps.listCalls) { refuse(res, 404, 'not_found', 'Not found'); return; }
    res.json({ success: true, data: { calls: deps.listCalls(ownerOf(req)) } });
  });

  router.get('/voice/call/:id/progress', (req: Request, res: Response) => {
    const view = deps.callProgress?.(String(req.params.id ?? ''), ownerOf(req)) ?? null;
    if (view === null) { refuse(res, 404, 'not_found', 'No such call'); return; }
    res.json({ success: true, data: view });
  });

  router.post('/voice/call/:id/attach', async (req: Request, res: Response) => {
    const call = deps.callAttachments?.(String(req.params.id ?? ''), ownerOf(req)) ?? null;
    const done = (status: number, code: string, error: string): void => { refuse(res, status, code, error); req.resume(); };
    if (!call) { done(404, 'not_found', 'No such call'); return; }
    // Raw bytes only: the global JSON parser has already eaten a JSON body, so a file's own type rides x-file-type.
    if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/octet-stream')) {
      done(415, 'unsupported_type', 'Send the file as application/octet-stream');
      return;
    }
    if (call.pending().length >= MAX_CALL_ATTACHMENTS) {
      done(409, 'full', `Your next question already carries ${MAX_CALL_ATTACHMENTS} things`);
      return;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > CALL_ATTACH_MAX_BYTES) { done(413, 'too_large', 'That file is too large: keep it under 100 MB'); return; }
    const name = cleanFileName(headerText(req, 'x-file-name'));
    const type = headerText(req, 'x-file-type');
    const since = call.saidSoFar?.();
    const saved = await saveCallUpload(req, { ext: extensionFor(name, type), dir: deps.attachDir });
    if (!saved.ok) {
      if (saved.code === 'too_large') done(413, 'too_large', 'That file is too large: keep it under 100 MB');
      else if (saved.code === 'empty') done(400, 'empty', 'The file was empty');
      else {
        log.warn('voice', 'A call attachment could not be saved');
        done(500, 'failed', 'The file could not be saved');
      }
      return;
    }
    const item = call.attach({ kind: attachmentKind(type), name, path: saved.path }, since);
    if (!item) {
      // The call ended, or filled up, while the bytes arrived.
      rmSync(saved.path, { force: true });
      refuse(res, call.pending().length >= MAX_CALL_ATTACHMENTS ? 409 : 404, call.pending().length >= MAX_CALL_ATTACHMENTS ? 'full' : 'not_found', 'The call can no longer take it');
      return;
    }
    res.status(201).json({ success: true, data: { item: shown(item) } });
  });

  router.post('/voice/call/:id/skill', (req: Request, res: Response) => {
    const call = deps.callAttachments?.(String(req.params.id ?? ''), ownerOf(req)) ?? null;
    if (!call) { refuse(res, 404, 'not_found', 'No such call'); return; }
    const body = skillBody.safeParse(req.body);
    const name = body.success ? skillPick(body.data.name) : null;
    if (!name) { refuse(res, 400, 'invalid', 'Pick a /command or $skill'); return; }
    const item = call.attach({ kind: 'skill', name });
    if (!item) { refuse(res, 409, 'full', `Your next question already carries ${MAX_CALL_ATTACHMENTS} things`); return; }
    res.status(201).json({ success: true, data: { item: shown(item) } });
  });

  router.delete('/voice/call/:id/attach/:attachId', (req: Request, res: Response) => {
    const call = deps.callAttachments?.(String(req.params.id ?? ''), ownerOf(req)) ?? null;
    const id = String(req.params.attachId ?? '');
    const held = call?.pending().find((a) => a.id === id);
    if (!call || !held || !call.detach(id)) { refuse(res, 404, 'not_found', 'Nothing like that waits for your next question'); return; }
    if (held.path) rmSync(held.path, { force: true });
    res.json({ success: true, data: { removed: id } });
  });

  const rowsOf = (req: Request, res: Response): CallRowActions | null => {
    const call = deps.callRows?.(String(req.params.id ?? ''), ownerOf(req)) ?? null;
    if (!call) refuse(res, 404, 'not_found', 'No such call');
    return call;
  };
  const ROW_GONE = 'That one is not waiting any more.';

  router.put('/voice/call/:id/rows/:rowId', (req: Request, res: Response) => {
    const call = rowsOf(req, res);
    if (!call) return;
    const body = rowBody.safeParse(req.body);
    if (!body.success) { refuse(res, 400, 'invalid', `Write something, at most ${ROW_TEXT_MAX} characters`); return; }
    if (!call.editRow(String(req.params.rowId ?? ''), body.data.text)) { refuse(res, 404, 'gone', ROW_GONE); return; }
    res.json({ success: true, data: {} });
  });

  router.delete('/voice/call/:id/rows/:rowId', (req: Request, res: Response) => {
    const call = rowsOf(req, res);
    if (!call) return;
    if (!call.removeRow(String(req.params.rowId ?? ''))) { refuse(res, 404, 'gone', ROW_GONE); return; }
    res.json({ success: true, data: {} });
  });

  router.put('/voice/call/:id/rows', (req: Request, res: Response) => {
    const call = rowsOf(req, res);
    if (!call) return;
    const body = rowOrderBody.safeParse(req.body);
    if (!body.success) { refuse(res, 400, 'invalid', 'ids is required'); return; }
    call.reorderRows(body.data.ids);
    res.json({ success: true, data: {} });
  });

  router.post('/voice/call/:id/rows/send', async (req: Request, res: Response) => {
    const call = rowsOf(req, res);
    if (!call) return;
    const body = rowSendBody.safeParse(req.body);
    if (!body.success) { refuse(res, 400, 'invalid', "to must be 'queue' or 'session'"); return; }
    try {
      const { ok, said } = await call.sendRows(body.data.to);
      if (!ok) { refuse(res, 409, 'not_sent', said); return; }
      res.json({ success: true, data: { said } });
    } catch (err) {
      log.error('voice', `Sending a call's rows failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'They could not be sent.');
    }
  });

  // Plan D15 (Dec 19 2026): which Global central answers "Call AASC". A remote device may pick only a central
  // shared with remote devices, the same consent a call to it needs; the choice is the Mac's one setting.
  router.get('/voice/centrals', (req: Request, res: Response) => {
    if (!deps.centralChoices) { refuse(res, 404, 'not_found', 'Not found'); return; }
    const choices = deps.centralChoices(deps.isLocal(req));
    const chosen = deps.settings().brainCentralId;
    res.json({ success: true, data: { centrals: choices, chosen: choices.some((c) => c.centralId === chosen) ? chosen : null } });
  });

  router.put('/voice/brain', (req: Request, res: Response) => {
    if (!deps.centralChoices) { refuse(res, 404, 'not_found', 'Not found'); return; }
    const parsed = brainBody.safeParse(req.body);
    if (!parsed.success) { refuse(res, 400, 'invalid', 'centralId is required'); return; }
    const choice = deps.centralChoices(deps.isLocal(req)).find((c) => c.centralId === parsed.data.centralId);
    if (!choice) { refuse(res, 404, 'not_found', 'That Global session is not one this device can choose.'); return; }
    try {
      deps.saveSettings({ brainCentralId: choice.centralId });
      res.json({ success: true, data: { chosen: choice.centralId } });
    } catch (err) {
      log.error('voice', `Saving the Voice central failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'Could not save the choice');
    }
  });

  const mayManage = deps.mayManage ?? deps.isLocal;
  /** The last four characters of a key are for this Mac's own window. */
  const settingsFor = (req: Request, s: VoiceSettings) =>
    ({ ...publicVoiceSettings(s), ...(deps.isLocal(req) ? {} : { keyHint: null, dictationKeyHint: null }) });

  router.get('/voice/settings', (req: Request, res: Response) => {
    if (!mayManage(req)) { refuse(res, 404, 'not_found', 'Not found'); return; }
    res.json({ success: true, data: settingsFor(req, deps.settings()) });
  });

  router.put('/voice/settings', (req: Request, res: Response) => {
    if (!mayManage(req)) { refuse(res, 404, 'not_found', 'Not found'); return; }
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) { refuse(res, 400, 'invalid', 'apiKey or geminiApiKey (20–300 characters, or null), voice (a Gemini voice name), brainCentralId, language (auto, en or zh) or vocabularyFromPrompts'); return; }
    try {
      const saved = deps.saveSettings(parsed.data as VoiceSettingsPatch);
      res.json({ success: true, data: settingsFor(req, saved) });
    } catch (err) {
      log.error('voice', `Saving voice settings failed: ${err instanceof Error ? err.message : String(err)}`);
      refuse(res, 500, 'failed', 'Could not save the voice settings');
    }
  });

  return router;
}
