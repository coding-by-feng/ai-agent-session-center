// voiceCallStore.ts — the desktop's voice calls (Dec 2 2026, phase 2 of session calls; several calls since Dec 24 2026).
//
// The audio (createCallAudio, Gemini Live through the Mac since Dec 20 2026) and the requests (requestCall / requestEnd /
// requestProgress) are the phone app's own pure modules; this store runs them for a page on the computer.
//
// Several calls (voice-ui-spec Part 3): `calls` holds each call this window made, by a local key (the server's callId is
// known only once the call starts, so it is a field). At most one is live; the others are paused: their audio socket
// stays open (closing it ends the call) and they send nothing, play nothing. Starting a call pauses the live one (the
// server does it; the store mirrors), switching resumes one (POST pause false; the server pauses the other) and the mic
// moves with it. Each call's lines, mute, timer and added things are its own. A poll of `/voice/active-calls` keeps the
// list in step with the server (a pause made elsewhere, what each call's session waits on, a call that ended).
//
// The flat fields (phase, target, lines, …) mirror the **current** call: the one the corner panel shows (the live call,
// or the one just paused or ended in it). Older readers (DesktopCallPanel, the thinking sounds, ＋ Add) read those.
// The audio lines and their sockets live outside the state (they are not data).
import { create } from 'zustand';
import { createCallAudio, browserAudioEnv, CallAudioError, type CallAudioLine, type AudioEnv } from '../../mobile/shell/src/voiceAudio';
import {
  addCentralReplies, addTranscript, callEventEffect, endedMessage, requestCall, requestEnd, requestProgress, CALL_MESSAGES,
  type CentralState,
} from '../../mobile/shell/src/voiceCall';
import type { HttpRequester } from '../../mobile/shell/src/http';
import { removeFromCall } from '../../mobile/shell/src/callAdd';
import {
  heldRows, inOrder, requestEditRow, requestRemoveRow, requestRowOrder, requestSendRows, type RowResult, type RowsTo, type SaidRow,
} from '../../mobile/shell/src/saidRows';
import { pageLine, pageRequester } from '@/lib/voice/desktopCall';
import { CALL_ADD_MAX, CALL_FILE_MAX_BYTES, uploadFileToCall, type CallAddResult } from '@/lib/voice/callAdd';
import { requestActiveCalls, requestPause, type CallWaiting, type PauseResult, type VoiceCallSummary } from '@/lib/voice/callControl';
import { reconcileAdded, stampLines, type CallAddedChip, type DesktopCallLine } from '@/lib/voice/callLines';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';

export { reconcileAdded, stampLines, type CallAddedChip, type DesktopCallLine };

/** Shown when a call is asked for while Codex voice holds the microphone. */
export const CODEX_VOICE_ON_MESSAGE = "Codex voice is on. Turn it off with 🎙 to start a call.";

export type DesktopCallPhase = 'idle' | 'starting' | 'live' | 'ended' | 'failed';

/** How often the calls ask the server for their state, replies and the live-call list (the phone's PROGRESS_POLL_MS). */
export const DESKTOP_PROGRESS_POLL_MS = 2_000;

/** Lines a desktop call keeps: the CALL tab shows the whole call (Dec 3 2026), the phone's screen only its last 40. */
export const DESKTOP_TRANSCRIPT_LINES = 400;

/** Said when a paused call could not be brought back (502 resume_failed): the server ended it. */
export const RESUME_FAILED_MESSAGE = 'The call couldn’t resume, so it ended.';

/** Desktop wording where the phone's says "the Mac" or "this phone". */
const DESKTOP_MESSAGES = {
  offline: 'Can’t reach AASC right now.',
  oldServer: 'This AASC has no voice calls yet. Update it.',
  failed: CALL_MESSAGES.failed,
  microphone: 'AASC can’t use the microphone. Allow it for AASC in System Settings → Privacy & Security → Microphone, then try again.',
  dropped: CALL_MESSAGES.dropped,
} as const;

function desktopMessage(phoneMessage: string): string {
  if (phoneMessage === CALL_MESSAGES.offline) return DESKTOP_MESSAGES.offline;
  if (phoneMessage === CALL_MESSAGES.oldMac) return DESKTOP_MESSAGES.oldServer;
  return phoneMessage;
}

export interface CallTarget {
  /**
   * The session called; null (Dec 9 2026) for **Call AASC**: the call goes to this computer's Voice central, which
   * works across sessions, as the phone app's Call AASC does. Such a call has no CALL tab.
   */
  sessionId: string | null;
  title: string;
}

/** The header's Call AASC target. */
export const AASC_CALL_TARGET: CallTarget = Object.freeze({ sessionId: null, title: 'AASC' });

/** One call this window made. `phase: 'live'` covers a paused call too (`paused`): it is still connected. */
export interface DesktopCall {
  key: string;
  callId: string | null;
  target: CallTarget;
  phase: Exclude<DesktopCallPhase, 'idle'>;
  message: string | null;
  muted: boolean;
  paused: boolean;
  /** The server's line to Google is down and coming back (Dec 27 2026): nothing said is heard yet. */
  lineDown?: boolean;
  /** What was said that the called session has not got yet (Dec 27 2026). */
  unsent?: string;
  /** The same as rows, one for each thing said (Jan 2 2027, saidRows.ts); empty from a server from before them. */
  rows?: readonly SaidRow[];
  /** Why the last change to the rows, or sending them, didn't happen. */
  rowsNotice?: string | null;
  /** Queue all or Send now was pressed and the server has not answered yet. */
  rowsSending?: RowsTo | null;
  /** When it was paused, on this page's clock; null while live. */
  pausedAt: number | null;
  startedAt: number | null;
  lines: readonly DesktopCallLine[];
  sessionState: CentralState | null;
  /** What the called session waits on, from the server's live-call list (always null for a Voice-central call). */
  waiting: CallWaiting | null;
  /** The Voice central answering a Call AASC call, once the server names it. */
  centralId: string | null;
  added: readonly CallAddedChip[];
  /** When it ended or failed (this page's clock); the rail drops it a few seconds later. */
  endedAt: number | null;
  /** Its corner panel was closed after it ended: its transcript stays in the CALL tab until Close. */
  panelClosed: boolean;
  /** Last local change of pause, connection or the session's id: a server list asked for before it can't undo it. */
  changedAt: number;
}

export type CallsByKey = Readonly<Record<string, DesktopCall>>;

const isOpen = (c: DesktopCall): boolean => c.phase === 'starting' || c.phase === 'live';

/** The call with this session: an open one first, else the last one that ended (its CALL tab still shows it). */
export function callOfSession(calls: CallsByKey, sessionId: string): DesktopCall | undefined {
  let found: DesktopCall | undefined;
  for (const c of Object.values(calls)) {
    if (c.target.sessionId !== sessionId) continue;
    if (!found || (isOpen(c) && !isOpen(found))) found = c;
  }
  return found;
}

/** Open calls (starting, live or paused), oldest first. */
export function openCalls(calls: CallsByKey): DesktopCall[] {
  return Object.values(calls).filter(isOpen);
}

/** The one call that holds the microphone, if any. */
export function liveCallOf(calls: CallsByKey): DesktopCall | undefined {
  return Object.values(calls).find((c) => c.phase === 'live' && !c.paused);
}

interface MirrorFields {
  phase: DesktopCallPhase;
  target: CallTarget | null;
  callId: string | null;
  message: string | null;
  muted: boolean;
  paused: boolean;
  lineDown: boolean;
  unsent: string;
  rows: readonly SaidRow[];
  rowsNotice: string | null;
  rowsSending: RowsTo | null;
  panelClosed: boolean;
  startedAt: number | null;
  lines: readonly DesktopCallLine[];
  sessionState: CentralState | null;
  added: readonly CallAddedChip[];
}

const EMPTY_MIRROR: MirrorFields = {
  phase: 'idle', target: null, callId: null, message: null, muted: false, paused: false, lineDown: false, unsent: '', rows: [], rowsNotice: null, rowsSending: null, panelClosed: false,
  startedAt: null, lines: [], sessionState: null, added: [],
};

function mirrorOf(call: DesktopCall | undefined): MirrorFields {
  if (!call) return EMPTY_MIRROR;
  const {
    phase, target, callId, message, muted, paused, lineDown = false, unsent = '', rows = EMPTY_MIRROR.rows, rowsNotice = null, rowsSending = null,
    panelClosed, startedAt, lines, sessionState, added,
  } = call;
  return {
    phase, target, callId, message, muted, paused, lineDown, unsent, rows, rowsNotice, rowsSending, panelClosed, startedAt, lines, sessionState, added,
  };
}

interface VoiceCallState extends MirrorFields {
  calls: CallsByKey;
  /** The call the corner panel shows and the flat fields mirror. */
  currentKey: string | null;
  /** True while a CALL tab shows the current call's transcript, so the corner panel doesn't repeat it. */
  transcriptShown: boolean;
  /** The corner panel is folded into its pill (Dec 3 2026). Every new call, end and failure opens it again. */
  minimized: boolean;
  start(target: CallTarget): Promise<void>;
  /** Uploads each file to the current call; one chip per file, failures included. */
  addFiles(files: readonly File[]): Promise<void>;
  /** ✕ on a chip of the current call: a ready one is taken back from the server too. */
  removeAdded(key: string): void;
  /** The "Not sent yet" rows of a call (the current one when no key is given): shown at once, then asked of the server. */
  editRow(id: string, text: string, key?: string | null): void;
  removeRow(id: string, key?: string | null): void;
  reorderRows(ids: readonly string[], key?: string | null): void;
  /** Queue all / Send now: every row, to the session's Queue panel or to the session itself. */
  sendRows(to: RowsTo, key?: string | null): Promise<void>;
  /** Ends a call (the current one when no key is given). */
  end(key?: string): void;
  toggleMute(key?: string): void;
  /** Pause / Resume a call (the current one by default). Resume pauses the live call and puts Mute back as it was. */
  togglePause(key?: string): void;
  /** Makes this call the current one, resuming it when paused (the server pauses the live one). */
  switchTo(key: string): Promise<void>;
  /** Hides the corner panel of a call that is over; its transcript stays in the CALL tab. */
  dismiss(key?: string): void;
  /** Drops a call that is over, transcript and CALL tab included (the tab's Close). */
  clearCall(key?: string): void;
  /** A called session got a new id (`replacesId`: Codex's first prompt, /clear, a resume): its calls go with it. */
  migrateSession(oldId: string, newId: string): void;
  /** A called session was renamed (Jan 2 2027): its calls, open and ended, show its name now, not the one they began with. */
  followTitles(titleOf: (sessionId: string) => string | undefined): void;
  setTranscriptShown(shown: boolean): void;
  setMinimized(minimized: boolean): void;
}

/** What the store runs on: replaced in tests, so no test reaches a real microphone, peer or server. */
export interface VoiceCallEnv {
  rtcEnv(): AudioEnv | null;
  http: HttpRequester;
  origin(): string;
  now(): number;
  /** Raw-bytes upload of one file (callAdd.ts); a test passes a fake. */
  upload?(callId: string, file: File, signal?: AbortSignal): Promise<CallAddResult>;
  /** A thumbnail URL for an image, or null where there is none (tests, no URL API). */
  previewOf?(file: File): string | null;
  revokePreview?(url: string): void;
}

const defaultPreview = (file: File): string | null =>
  file.type.startsWith('image/') && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
const defaultRevoke = (url: string): void => {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
};

let env: VoiceCallEnv = {
  rtcEnv: () => browserAudioEnv(),
  http: pageRequester(),
  origin: () => window.location.origin,
  now: Date.now,
};

const upload = (callId: string, file: File, signal?: AbortSignal): Promise<CallAddResult> =>
  env.upload ? env.upload(callId, file, signal) : uploadFileToCall(callId, file, { origin: env.origin(), signal });
const previewOf = (file: File): string | null => (env.previewOf ?? defaultPreview)(file);
const revokePreview = (url: string): void => (env.revokePreview ?? defaultRevoke)(url);
const line = () => pageLine(env.origin());

/** Tests only. */
export function setVoiceCallEnv(next: VoiceCallEnv): void {
  env = next;
}

/** What a call runs on that is not data: its audio line, its generation and its uploads. */
interface CallRuntime {
  rtc: CallAudioLine | null;
  /** Bumped by its end, so a slow step of an ended call changes nothing. */
  gen: number;
  seen: readonly number[];
  uploads: Map<string, AbortController>;
  /** Ids ✕'d on this call: a progress answer read before the DELETE landed must not bring them back. */
  removedIds: Set<string>;
  /**
   * Pause/resume POSTs still waiting (a switch can take up to 35 s): meanwhile the live-call list may still show the old
   * state, so it must not undo what this window just did (applyServerList). Read again once they answer.
   */
  pausing: number;
  /**
   * A spoken "pause the call": paused here at once, while the Mac pauses its side only after the voice says "Paused…"
   * (COMMAND_PAUSE_GRACE_MS, 5.5 s). Until then the live-call list still says live, so it is not read for this call.
   */
  holdUntil: number;
  /** Bumped when a change to the rows starts and when it answers: a progress read asked for before that can't undo it. */
  rowEdits: number;
}

const runtimes = new Map<string, CallRuntime>();
let keySeq = 0;
let chipSeq = 0;
let poll: ReturnType<typeof setTimeout> | null = null;
/** Bumped by every switch (switchTo, start): a call that comes up after a later switch began starts paused. */
let switchSeq = 0;
/** The Mac's grace before it pauses on a spoken "pause the call" (5.5 s), and a margin. */
export const SPOKEN_PAUSE_HOLD_MS = 8_000;

function stopPoll(): void {
  if (poll) clearTimeout(poll);
  poll = null;
}

export const useVoiceCallStore = create<VoiceCallState>((set, get) => {
  /** Replaces the calls (and the current key), keeping the flat mirror in step. */
  const commit = (calls: CallsByKey, currentKey: string | null = get().currentKey, extra: Partial<VoiceCallState> = {}): void => {
    const key = currentKey && calls[currentKey] ? currentKey : null;
    set({ calls, currentKey: key, ...mirrorOf(key ? calls[key] : undefined), ...extra });
  };
  const callAt = (key: string): DesktopCall | undefined => get().calls[key];
  const patch = (key: string, p: Partial<DesktopCall>, currentKey?: string | null, extra?: Partial<VoiceCallState>): void => {
    const c = callAt(key);
    if (!c) return;
    commit({ ...get().calls, [key]: { ...c, ...p } }, currentKey === undefined ? get().currentKey : currentKey, extra);
  };
  const alive = (key: string, my: number): boolean => runtimes.get(key)?.gen === my;
  /** The call an action means: the key given, else the current call (`onClick={end}` passes an event, not a key). */
  const pick = (key: unknown): string | null => (typeof key === 'string' ? key : get().currentKey);
  /** The call that should be current when the current one goes: the live one, else the newest open one. */
  const nextCurrent = (calls: CallsByKey, except: string | null): string | null => {
    const open = Object.values(calls).filter((c) => c.key !== except && isOpen(c));
    return (open.find((c) => c.phase === 'live' && !c.paused) ?? open[open.length - 1])?.key ?? null;
  };

  /** Drops a call's chips (the server deletes what it still held) and frees their thumbnails. */
  const clearAddedOf = (key: string): readonly CallAddedChip[] => {
    const rt = runtimes.get(key);
    if (rt) {
      for (const ctl of rt.uploads.values()) ctl.abort();
      rt.uploads.clear();
      rt.removedIds = new Set();
    }
    for (const chip of callAt(key)?.added ?? []) if (chip.preview) revokePreview(chip.preview);
    return [];
  };

  /** Stops a call's line here and marks it over. `tellServer`: it is ended on our side, so say so. */
  const finish = (key: string, phase: 'ended' | 'failed', message: string | null, tellServer: boolean): void => {
    const c = callAt(key);
    const rt = runtimes.get(key);
    if (rt) {
      rt.gen += 1;
      rt.rtc?.close();
      rt.rtc = null;
    }
    if (!c) return;
    const added = clearAddedOf(key);
    if (tellServer && c.callId) void requestEnd(env.http, line(), c.callId);
    const isCurrent = get().currentKey === key;
    patch(key, { phase, message, callId: null, paused: false, pausedAt: null, panelClosed: false, endedAt: env.now(), added, rows: [], rowsNotice: null, rowsSending: null },
      undefined, isCurrent ? { minimized: false } : {});
    if (openCalls(get().calls).length === 0) stopPoll();
  };

  /** Pauses a call here only: mic off, voice silent, socket kept. */
  const pauseHere = (key: string, pausedAt: number = env.now()): void => {
    const c = callAt(key);
    if (!c || c.phase !== 'live' || c.paused) return;
    runtimes.get(key)?.rtc?.setPaused(true);
    patch(key, { paused: true, pausedAt, changedAt: env.now() });
  };

  /** Resumes a call here only (the mic moves to it); every other live call is paused here. */
  const resumeHere = (key: string): void => {
    const c = callAt(key);
    if (!c || c.phase !== 'live') return;
    for (const other of openCalls(get().calls)) if (other.key !== key) pauseHere(other.key);
    if (!c.paused) return;
    const rt = runtimes.get(key);
    rt?.rtc?.setPaused(false);
    // setPaused(false) puts the mic back as Mute said: keep the line's own mute in step.
    rt?.rtc?.setMuted(c.muted);
    patch(key, { paused: false, pausedAt: null, changedAt: env.now() });
  };

  /** The live-call list, read now (askedAt first, so a change made while it is in flight is kept). */
  const reread = async (): Promise<void> => {
    const askedAt = env.now();
    const list = await requestActiveCalls(env.http, line());
    if (list) applyServerList(list, askedAt);
  };

  /** POST pause/resume for one call, holding the live-call list off that call's pause state while it waits. */
  const askPause = async (key: string, callId: string, paused: boolean): Promise<PauseResult> => {
    const rt = runtimes.get(key);
    if (rt) rt.pausing += 1;
    try {
      return await requestPause(env.http, line(), callId, paused);
    } finally {
      if (rt) rt.pausing -= 1;
    }
  };

  const sendPause = (key: string, paused: boolean): void => {
    const c = callAt(key);
    if (!c?.callId) return;
    const my = runtimes.get(key)?.gen ?? -1;
    void askPause(key, c.callId, paused).then(async (res) => {
      if (!alive(key, my) || res.ok) return;
      if (res.ended) finish(key, 'ended', paused ? null : RESUME_FAILED_MESSAGE, false);
      else if (res.unsure) await reread(); // a 504: it may still settle either way, so ask how it did
    });
  };

  const applyServerList = (list: readonly VoiceCallSummary[], askedAt: number): void => {
    // A switch moves two calls at once, so while any pause/resume POST waits, every call's pause state in the list may
    // be the old one: keep this window's until they answer (what each waits on, and calls that ended, still apply).
    const switching = [...runtimes.values()].some((rt) => rt.pausing > 0);
    const now = env.now();
    for (const c of openCalls(get().calls)) {
      if (c.phase !== 'live' || !c.callId) continue;
      const s = list.find((x) => x.callId === c.callId);
      if (!s) {
        if (c.changedAt < askedAt) finish(c.key, 'ended', null, false);
        continue;
      }
      const centralId = s.centralId ?? null;
      // A re-key this window missed (it was offline): the list names the session by its id now. Not a list asked for
      // before this window moved the call itself (migrateSession).
      const nowId = c.changedAt < askedAt ? s.target?.sessionId : undefined;
      if (nowId && c.target.sessionId && nowId !== c.target.sessionId) patch(c.key, { target: { ...c.target, sessionId: nowId } });
      if (s.waiting !== c.waiting || centralId !== c.centralId) patch(c.key, { waiting: s.waiting, centralId });
      // Changed here since (or as) the list was asked, a switch still waiting, or a spoken pause in its grace.
      const held = (runtimes.get(c.key)?.holdUntil ?? 0) > now;
      if (c.changedAt >= askedAt || switching || held) continue;
      if (s.paused && !c.paused) pauseHere(c.key, env.now() - (s.pausedForMs ?? 0));
      else if (!s.paused && c.paused) {
        resumeHere(c.key);
        patch(c.key, {}, c.key);
      }
    }
  };

  const tick = async (): Promise<void> => {
    const askedAt = env.now();
    const [list, progresses] = await Promise.all([
      requestActiveCalls(env.http, line()),
      Promise.all(openCalls(get().calls).filter((c) => c.phase === 'live' && c.callId).map(async (c) => {
        const my = runtimes.get(c.key)?.gen ?? -1;
        const rowEdits = runtimes.get(c.key)?.rowEdits;
        return { key: c.key, my, rowEdits, progress: await requestProgress(env.http, line(), c.callId as string) };
      })),
    ]);
    for (const { key, my, rowEdits, progress } of progresses) {
      const c = callAt(key);
      const rt = runtimes.get(key);
      if (!progress || !c || !rt || !alive(key, my)) continue;
      const added = addCentralReplies(c.lines, rt.seen, progress.replies, DESKTOP_TRANSCRIPT_LINES);
      rt.seen = added.seen;
      const synced = reconcileAdded(c.added, progress.pending, askedAt, rt.removedIds, () => `add-${(chipSeq += 1)}`);
      for (const chip of synced.dropped) if (chip.preview) revokePreview(chip.preview);
      const changed = synced.dropped.length > 0 || synced.added.length !== c.added.length;
      patch(key, {
        lines: stampLines(c.lines, added.lines, env.now()),
        sessionState: progress.central?.state ?? null,
        unsent: progress.unsent,
        ...(rowEdits === rt.rowEdits ? { rows: progress.rows, ...(progress.rows.length === 0 ? { rowsNotice: null } : {}) } : {}),
        ...(changed ? { added: synced.added } : {}),
      });
      // A spoken "pause the call" (Dec 15 2026): pause here at once; the Mac pauses its side itself a moment later,
      // after the voice says "Paused…" (a POST now would cut it off).
      if (progress.pause) {
        pauseHere(key);
        rt.holdUntil = env.now() + SPOKEN_PAUSE_HOLD_MS;
      }
    }
    if (list) applyServerList(list, askedAt);
  };

  const schedulePoll = (): void => {
    if (poll) return;
    poll = setTimeout(async () => {
      poll = null;
      if (!openCalls(get().calls).some((c) => c.phase === 'live')) return;
      await tick();
      if (openCalls(get().calls).some((c) => c.phase === 'live')) schedulePoll();
    }, DESKTOP_PROGRESS_POLL_MS);
  };

  const newCall = (target: CallTarget, p: Partial<DesktopCall>): DesktopCall => {
    keySeq += 1;
    return {
      key: `call-${keySeq}`, callId: null, target, phase: 'starting', message: null, muted: false, paused: false, lineDown: false, pausedAt: null,
      startedAt: null, lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
      panelClosed: false, changedAt: env.now(), ...p,
    };
  };

  /** Removes the calls that are over for this target: a new call replaces them (one transcript per CALL tab). */
  const withoutOverFor = (calls: CallsByKey, target: CallTarget): Record<string, DesktopCall> => {
    const next: Record<string, DesktopCall> = {};
    for (const c of Object.values(calls)) {
      if (!isOpen(c) && c.target.sessionId === target.sessionId) {
        clearAddedOf(c.key);
        runtimes.delete(c.key);
        continue;
      }
      next[c.key] = c;
    }
    return next;
  };

  /** The rest of a start: the audio line, POST /call, the socket. */
  const startLine = async (target: CallTarget, key: string, rt: CallRuntime, my: number, wasLive: string | null, mySwitch: number): Promise<void> => {
    const failStart = (message: string): void => {
      if (!alive(key, my)) return;
      const callId = callAt(key)?.callId ?? null;
      finish(key, 'failed', message, callId !== null);
      const back = wasLive ? callAt(wasLive) : undefined;
      // The server never paused it (this call did not start): its mic comes back here.
      if (back && back.phase === 'live' && back.paused && callId === null) resumeHere(wasLive as string);
      // The live call keeps its panel and pill; the failure stays on this session's CALL tab and rail row.
      if (get().currentKey === key) {
        const next = nextCurrent(get().calls, key);
        if (next) commit(get().calls, next);
      }
    };

    const rtcEnv = env.rtcEnv();
    if (!rtcEnv) { failStart(DESKTOP_MESSAGES.failed); return; }
    // A paused desktop call lets go of its mic and capture (the phone keeps them: its background audio needs it).
    const audio = createCallAudio(rtcEnv, { releaseMicWhenPaused: true });
    rt.rtc = audio;
    audio.onEvent((event) => {
      if (!alive(key, my)) return;
      const effect = callEventEffect(event);
      const c = callAt(key);
      if (!c) return;
      if (effect?.kind === 'transcript') {
        patch(key, { lines: stampLines(c.lines, addTranscript(c.lines, effect.role, effect.delta, DESKTOP_TRANSCRIPT_LINES), env.now()) });
      } else if (effect?.kind === 'closed') {
        finish(key, 'ended', endedMessage(effect.reason), false);
      } else if (effect?.kind === 'line') {
        patch(key, { lineDown: !effect.up });
      }
    });
    audio.onDropped(() => { if (alive(key, my)) finish(key, 'failed', DESKTOP_MESSAGES.dropped, true); });

    try {
      await audio.open();
    } catch (err) {
      failStart(err instanceof CallAudioError && err.code === 'microphone' ? DESKTOP_MESSAGES.microphone : DESKTOP_MESSAGES.failed);
      return;
    }
    if (!alive(key, my)) { audio.close(); return; }
    const started = await requestCall(env.http, line(), target.sessionId ?? undefined);
    if (!alive(key, my)) {
      audio.close();
      if (started.ok) void requestEnd(env.http, line(), started.callId);
      return;
    }
    if (!started.ok) { failStart(desktopMessage(started.message)); return; }
    patch(key, { callId: started.callId, changedAt: env.now() });
    try {
      // Same origin as this page: no pin (the browser checks the page's own certificate).
      await audio.connect(started.audioUrl, null);
    } catch {
      failStart(DESKTOP_MESSAGES.failed);
      return;
    }
    if (!alive(key, my)) return;
    patch(key, { phase: 'live', startedAt: env.now(), changedAt: env.now() });
    // A switch began after this start did: that call is the live one, so this one comes up paused.
    if (switchSeq !== mySwitch) pauseHere(key);
    schedulePoll();
  };

  /** Shows a change to a call's rows at once and asks the server for it; a refusal says why, and the next read puts the rows right. */
  const changeRows = async (given: string | null | undefined, next: (rows: readonly SaidRow[]) => readonly SaidRow[], ask: (callId: string) => Promise<RowResult>, sending: RowsTo | null = null): Promise<void> => {
    const key = pick(given);
    const c = key ? callAt(key) : undefined;
    const rt = key ? runtimes.get(key) : undefined;
    if (!key || !c?.callId || !rt || c.phase !== 'live') return;
    const my = rt.gen;
    rt.rowEdits += 1;
    patch(key, { rows: next(c.rows ?? []), rowsNotice: null, ...(sending ? { rowsSending: sending } : {}) });
    const result = await ask(c.callId);
    if (!alive(key, my)) return;
    rt.rowEdits += 1;
    patch(key, { ...(sending ? { rowsSending: null } : {}), ...(result.ok ? {} : { rowsNotice: result.message }) });
  };

  const chipsOf = (key: string) => ({
    get: () => callAt(key)?.added ?? [],
    put: (added: readonly CallAddedChip[]) => patch(key, { added }),
  });

  return {
    ...EMPTY_MIRROR,
    calls: {},
    currentKey: null,
    transcriptShown: false,
    minimized: false,

    async start(target) {
      // One microphone: never while Codex's own voice is on (agentVoiceStore). The 📞 button is dimmed then too.
      if (Object.keys(useAgentVoiceStore.getState().codexOn).length > 0) {
        const failed = newCall(target, { phase: 'failed', message: CODEX_VOICE_ON_MESSAGE, endedAt: env.now() });
        const calls = { ...withoutOverFor(get().calls, target), [failed.key]: failed };
        // A live call keeps its panel; the refusal shows on this session's CALL tab (and the rail row).
        const next = nextCurrent(calls, failed.key);
        commit(calls, next ?? failed.key, next ? {} : { minimized: false });
        return;
      }
      // This session is already on a call: go to it rather than open a second one.
      const existing = openCalls(get().calls).find((c) => c.target.sessionId === target.sessionId);
      if (existing) {
        await get().switchTo(existing.key);
        return;
      }
      // The live call goes quiet now; the server pauses it once this call starts. A refusal gives it back.
      const wasLive = liveCallOf(get().calls)?.key ?? null;
      if (wasLive) pauseHere(wasLive);
      switchSeq += 1;
      const mySwitch = switchSeq;
      const call = newCall(target, {});
      const key = call.key;
      const rt: CallRuntime = { rtc: null, gen: 0, seen: [], uploads: new Map(), removedIds: new Set(), pausing: 0, holdUntil: 0, rowEdits: 0 };
      runtimes.set(key, rt);
      const my = rt.gen;
      commit({ ...withoutOverFor(get().calls, target), [key]: call }, key, { minimized: false });
      // Until this start settles the Mac still holds the old call live (it pauses it once POST /call answers): the
      // live-call list must not bring it back meanwhile.
      const wasRt = wasLive ? runtimes.get(wasLive) : undefined;
      if (wasRt) wasRt.pausing += 1;
      try {
        await startLine(target, key, rt, my, wasLive, mySwitch);
      } finally {
        if (wasRt) wasRt.pausing -= 1;
      }
    },

    end(given) {
      const key = pick(given);
      if (!key) return;
      const c = callAt(key);
      if (!c) return;
      if (!isOpen(c)) {
        // Over already: still stop anything left of it (an older caller ends twice).
        runtimes.get(key)?.rtc?.close();
        return;
      }
      finish(key, 'ended', null, true);
    },

    async addFiles(files) {
      const key = get().currentKey;
      const c = key ? callAt(key) : undefined;
      const rt = key ? runtimes.get(key) : undefined;
      if (!key || !c || !rt || c.phase !== 'live' || !c.callId) return;
      const callId = c.callId;
      const my = rt.gen;
      const chips = chipsOf(key);
      const jobs: Promise<void>[] = [];
      for (const file of files) {
        chipSeq += 1;
        const chipKey = `add-${chipSeq}`;
        const taken = chips.get().filter((x) => x.state !== 'failed').length;
        const refusal =
          taken >= CALL_ADD_MAX ? `Your next question already carries ${CALL_ADD_MAX} things.`
          : file.size > CALL_FILE_MAX_BYTES ? `${file.name} is over 100 MB.`
          : file.size === 0 ? `${file.name} is empty.`
          : null;
        const chip: CallAddedChip = {
          key: chipKey, name: file.name, kind: null, state: refusal ? 'failed' : 'uploading', id: null, message: refusal,
          preview: refusal ? null : previewOf(file), readyAt: null,
        };
        chips.put([...chips.get(), chip]);
        if (refusal) continue;
        const ctl = new AbortController();
        rt.uploads.set(chipKey, ctl);
        jobs.push(
          upload(callId, file, ctl.signal).then((result) => {
            rt.uploads.delete(chipKey);
            // The call ended meanwhile: its chips are gone, and the server dropped the file.
            if (!alive(key, my)) return;
            if (!chips.get().some((x) => x.key === chipKey)) {
              // ✕ while it was still uploading and the abort came too late: take it back, or it would go anyway.
              if (result.ok) {
                rt.removedIds.add(result.item.id);
                void removeFromCall(env.http, line(), callId, result.item.id);
              }
              return;
            }
            if (!result.ok) {
              chips.put(chips.get().map((x) => (x.key === chipKey ? { ...x, state: 'failed' as const, message: result.message } : x)));
              return;
            }
            // A progress read may have shown it already (the server held it before the answer got here): keep ours.
            const twin = chips.get().find((x) => x.key !== chipKey && x.id === result.item.id);
            chips.put(chips.get()
              .filter((x) => x !== twin)
              .map((x) => (x.key === chipKey ? { ...x, state: 'ready' as const, id: result.item.id, kind: result.item.kind, readyAt: env.now() } : x)));
          }),
        );
      }
      await Promise.all(jobs);
    },

    removeAdded(chipKey) {
      const key = get().currentKey;
      const c = key ? callAt(key) : undefined;
      if (!key || !c) return;
      const chip = c.added.find((x) => x.key === chipKey);
      if (!chip) return;
      const rt = runtimes.get(key);
      if (chip.preview) revokePreview(chip.preview);
      rt?.uploads.get(chipKey)?.abort();
      rt?.uploads.delete(chipKey);
      patch(key, { added: c.added.filter((x) => x.key !== chipKey) });
      if (chip.state === 'ready' && chip.id && c.callId) {
        rt?.removedIds.add(chip.id);
        void removeFromCall(env.http, line(), c.callId, chip.id);
      }
    },

    editRow(id, text, key) {
      void changeRows(key, (rows) => rows.map((r) => (r.id === id ? { ...r, text } : r)), (callId) => requestEditRow(env.http, line(), callId, id, text));
    },

    removeRow(id, key) {
      void changeRows(key, (rows) => rows.filter((r) => r.id !== id), (callId) => requestRemoveRow(env.http, line(), callId, id));
    },

    reorderRows(ids, key) {
      void changeRows(key, (rows) => inOrder(rows, ids), (callId) => requestRowOrder(env.http, line(), callId, ids));
    },

    async sendRows(to, given) {
      const key = pick(given);
      const c = key ? callAt(key) : undefined;
      if (!c || c.rowsSending || heldRows(c.rows ?? []).length === 0) return;
      // They stay on screen until the server has taken them.
      await changeRows(key, (rows) => rows, (callId) => requestSendRows(env.http, line(), callId, to), to);
      if (callAt(c.key)?.phase === 'live') await tick();
    },

    toggleMute(given) {
      const key = pick(given);
      const c = key ? callAt(key) : undefined;
      if (!key || !c) return;
      const muted = !c.muted;
      // A paused line stays quiet whatever Mute says; its own setPaused(false) brings Mute back.
      runtimes.get(key)?.rtc?.setMuted(muted);
      patch(key, { muted });
    },

    togglePause(given) {
      const key = pick(given);
      const c = key ? callAt(key) : undefined;
      if (!key || !c || c.phase !== 'live') return;
      if (c.paused) {
        void get().switchTo(key);
        return;
      }
      pauseHere(key);
      sendPause(key, true);
    },

    async switchTo(key) {
      const c = callAt(key);
      if (!c) return;
      switchSeq += 1;
      patch(key, {}, key);
      if (c.phase !== 'live' || !c.paused) return;
      resumeHere(key);
      if (!c.callId) return;
      const my = runtimes.get(key)?.gen ?? -1;
      const res = await askPause(key, c.callId, false);
      if (!alive(key, my) || res.ok) return;
      if (res.ended) finish(key, 'ended', RESUME_FAILED_MESSAGE, false);
      // A 504 (over the server's 35 s switch cap) or no answer: it may still finish, so read how it settled.
      else if (res.unsure) await reread();
      else pauseHere(key); // refused: still paused on the server, so say so here too
    },

    dismiss(given) {
      const key = pick(given);
      const c = key ? callAt(key) : undefined;
      if (!key || !c || isOpen(c)) return;
      // Current moves on to the call still open (the live one keeps its panel); with none it stays, closed.
      const next = get().currentKey === key ? nextCurrent(get().calls, key) : null;
      patch(key, { panelClosed: true }, next ?? undefined);
    },

    clearCall(given) {
      const key = pick(given);
      const c = key ? callAt(key) : undefined;
      if (!key || !c || isOpen(c)) return;
      clearAddedOf(key);
      runtimes.delete(key);
      const rest = Object.fromEntries(Object.entries(get().calls).filter(([k]) => k !== key));
      const current = get().currentKey === key ? nextCurrent(rest, null) : get().currentKey;
      commit(rest, current);
    },

    migrateSession(oldId, newId) {
      const { calls } = get();
      if (oldId === newId || !Object.values(calls).some((c) => c.target.sessionId === oldId)) return;
      commit(Object.fromEntries(Object.entries(calls).map(([key, c]) =>
        [key, c.target.sessionId === oldId ? { ...c, target: { ...c.target, sessionId: newId }, changedAt: env.now() } : c])));
    },

    followTitles(titleOf) {
      const { calls } = get();
      const renamed = Object.values(calls).flatMap((c) => {
        const title = c.target.sessionId ? titleOf(c.target.sessionId) : undefined;
        return title && title !== c.target.title ? [[c.key, { ...c, target: { ...c.target, title } }] as const] : [];
      });
      if (renamed.length > 0) commit({ ...calls, ...Object.fromEntries(renamed) });
    },

    setMinimized(minimized) {
      if (get().minimized !== minimized) set({ minimized });
    },

    setTranscriptShown(shown) {
      if (get().transcriptShown !== shown) set({ transcriptShown: shown });
    },
  };
});

// Every way a session gets a new name (here, another device, its first prompt) lands in the session list.
useSessionStore.subscribe(({ sessions }, before) => {
  if (sessions === before.sessions) return;
  useVoiceCallStore.getState().followTitles((id) => {
    const session = sessions.get(id);
    return session && sessionDisplayTitle(session);
  });
});

/** Tests only: ends and forgets every call, with no request. */
export function resetVoiceCallsForTests(): void {
  stopPoll();
  for (const rt of runtimes.values()) {
    rt.gen += 1;
    rt.rtc?.close();
  }
  runtimes.clear();
  useVoiceCallStore.setState({ calls: {}, currentKey: null, ...EMPTY_MIRROR, minimized: false, transcriptShown: false });
}
