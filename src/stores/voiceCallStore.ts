// voiceCallStore.ts — the desktop's voice call (Dec 2 2026, phase 2 of session calls): at most one, to one session.
//
// The audio (createCallAudio, Gemini Live through the Mac since Dec 20 2026) and the requests (requestCall / requestEnd / requestProgress) are the phone app's own pure
// modules; this store runs them for a page on the computer and keeps what DesktopCallPanel draws. The audio line and its socket
// live outside the state (they are not data). The server allows one call per computer: starting one here ends any
// other, the phone's included.
import { create } from 'zustand';
import { createCallAudio, browserAudioEnv, CallAudioError, type CallAudioLine, type AudioEnv } from '../../mobile/shell/src/voiceAudio';
import {
  addCentralReplies, addTranscript, callEventEffect, requestCall, requestEnd, requestProgress, CALL_MESSAGES,
  type CallTranscriptLine, type CentralState,
} from '../../mobile/shell/src/voiceCall';
import type { HttpRequester } from '../../mobile/shell/src/http';
import { removeFromCall, type AddedKind } from '../../mobile/shell/src/callAdd';
import { pageLine, pageRequester } from '@/lib/voice/desktopCall';
import { CALL_ADD_MAX, CALL_FILE_MAX_BYTES, uploadFileToCall, type CallAddResult } from '@/lib/voice/callAdd';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';

/** Shown when a call is asked for while Codex voice holds the microphone. */
export const CODEX_VOICE_ON_MESSAGE = "Codex voice is on. Turn it off with 🎙 to start a call.";

export type DesktopCallPhase = 'idle' | 'starting' | 'live' | 'ended' | 'failed';

/** How often a live call asks the server for the session's state and replies (the phone's PROGRESS_POLL_MS). */
export const DESKTOP_PROGRESS_POLL_MS = 2_000;

/** Lines a desktop call keeps: the CALL tab shows the whole call (Dec 3 2026), the phone's screen only its last 40. */
export const DESKTOP_TRANSCRIPT_LINES = 400;

/** A transcript line with the time it began (ms), for the CALL tab's bubbles. Stamped here, on the desktop only. */
export type DesktopCallLine = CallTranscriptLine & { at: number };

/**
 * Carries each line's time over from `prev` to `next`: a line kept as is, or the last line grown by a delta, keeps its
 * time; a new line gets `now`. The shared helpers (addTranscript, addCentralReplies) know nothing of `at`.
 */
export function stampLines(prev: readonly DesktopCallLine[], next: readonly CallTranscriptLine[], now: number): DesktopCallLine[] {
  const last = prev[prev.length - 1];
  return next.map((line) => {
    const kept = prev.find((p) => p === line);
    if (kept) return kept;
    if (last && line.role === last.role && line.text.startsWith(last.text) && next[next.length - 1] === line) {
      return { ...line, at: last.at };
    }
    return { ...line, at: now };
  });
}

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

/**
 * One thing added for the next question (Dec 8 2026, ＋ Add): shown at once while it uploads, then `ready` with the
 * server's id, or `failed` with why (kept until ✕). A ready chip goes once the server no longer holds it (the next
 * question took it); `readyAt` keeps a progress answer asked for before the upload finished from clearing it.
 */
export interface CallAddedChip {
  key: string;
  name: string;
  kind: AddedKind | null;
  state: 'uploading' | 'ready' | 'failed';
  id: string | null;
  message: string | null;
  /** An object URL for an image's thumbnail; revoked when the chip goes. */
  preview: string | null;
  readyAt: number | null;
}

interface VoiceCallState {
  phase: DesktopCallPhase;
  target: CallTarget | null;
  callId: string | null;
  message: string | null;
  muted: boolean;
  /** Pause (Dec 8 2026): the mic is off and AASC's voice is silent, the call still connected (`CallAudioLine.setPaused`). */
  paused: boolean;
  /**
   * The corner panel of a call that is over was closed (Dec 8 2026). The call stays `ended` / `failed` with its
   * lines, so the session's CALL tab keeps the transcript until its own Close (`clearCall`) or the next call.
   */
  panelClosed: boolean;
  startedAt: number | null;
  lines: readonly DesktopCallLine[];
  /** True while a CALL tab shows this call's transcript, so the corner panel doesn't repeat it. */
  transcriptShown: boolean;
  /** The corner panel is folded into its bot button (Dec 3 2026). Every new call, end and failure opens it again. */
  minimized: boolean;
  /** The session's state as the server last said (working, needs you, …); null until the first read. */
  sessionState: CentralState | null;
  /** What waits for the person's next spoken question (＋ Add, paste, drop). */
  added: readonly CallAddedChip[];
  start(target: CallTarget): Promise<void>;
  /** Uploads each file to the live call; one chip per file, failures included. */
  addFiles(files: readonly File[]): Promise<void>;
  /** ✕ on a chip: a ready one is taken back from the server too. */
  removeAdded(key: string): void;
  end(): void;
  toggleMute(): void;
  /** Pause / Resume a live call (Dec 8 2026). Resume puts Mute back as it was. */
  togglePause(): void;
  /** Hides the corner panel of a call that is over; its transcript stays in the CALL tab. */
  dismiss(): void;
  /** Drops a call that is over, transcript and CALL tab included (the tab's Close). */
  clearCall(): void;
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

let chipSeq = 0;
/** Each uploading chip's abort, so ✕ stops the upload itself. Not state: nothing renders it. */
const uploads = new Map<string, AbortController>();
/** Ids ✕'d on this call: a progress answer read before the DELETE landed must not bring them back. */
let removedIds = new Set<string>();

/**
 * The server's `pending` is the truth (Dec 8 2026, review): a question takes every item, and one the session never
 * answered puts them back (voiceCall.ts `putBack`); an upload that timed out here may have landed there. So a ready
 * chip the server no longer holds goes, and an item it holds that no chip shows comes back as a ready chip (no
 * thumbnail), replacing a failed chip of the same name. A chip ready after the read was asked for stays as it is.
 */
export function reconcileAdded(
  chips: readonly CallAddedChip[],
  pending: readonly { id: string; kind: AddedKind; name: string }[],
  askedAt: number,
  removed: ReadonlySet<string>,
  nextKey: () => string,
): { added: CallAddedChip[]; dropped: CallAddedChip[] } {
  const held = new Set(pending.map((p) => p.id));
  const shown = new Set(chips.map((c) => c.id).filter((id): id is string => id !== null));
  const back = pending.filter((p) => !shown.has(p.id) && !removed.has(p.id));
  const backNames = new Set(back.map((p) => p.name));
  const dropped = chips.filter(
    (c) =>
      (c.state === 'ready' && c.readyAt !== null && c.readyAt <= askedAt && c.id !== null && !held.has(c.id)) ||
      (c.state === 'failed' && backNames.has(c.name)),
  );
  if (dropped.length === 0 && back.length === 0) return { added: [...chips], dropped: [] };
  return {
    added: [
      ...chips.filter((c) => !dropped.includes(c)),
      ...back.map((p): CallAddedChip => ({
        key: nextKey(), name: p.name, kind: p.kind, state: 'ready', id: p.id, message: null, preview: null, readyAt: askedAt,
      })),
    ],
    dropped,
  };
}

/** Tests only. */
export function setVoiceCallEnv(next: VoiceCallEnv): void {
  env = next;
}

let rtc: CallAudioLine | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;
let seen: readonly number[] = [];
/** Bumped by every start and end, so a slow step of an older call changes nothing. */
let gen = 0;

function stopPoll(): void {
  if (poll) clearTimeout(poll);
  poll = null;
}

function hangUp(): void {
  stopPoll();
  rtc?.close();
  rtc = null;
}

export const useVoiceCallStore = create<VoiceCallState>((set, get) => {
  /** Drops every chip (the call ended: the server deletes what it still held) and frees their thumbnails. */
  const clearAdded = (): void => {
    for (const ctl of uploads.values()) ctl.abort();
    uploads.clear();
    removedIds = new Set();
    for (const chip of get().added) if (chip.preview) revokePreview(chip.preview);
    if (get().added.length > 0) set({ added: [] });
  };
  const patchChip = (key: string, patch: Partial<CallAddedChip>): void => {
    set({ added: get().added.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
  };

  const fail = (my: number, message: string): void => {
    if (my !== gen) return;
    gen += 1; // late uploads and progress answers of this call are dropped, as after end()
    const { callId } = get();
    hangUp();
    clearAdded();
    if (callId) void requestEnd(env.http, pageLine(env.origin()), callId);
    set({ phase: 'failed', message, callId: null, minimized: false, paused: false, panelClosed: false });
  };

  const schedulePoll = (my: number): void => {
    stopPoll();
    poll = setTimeout(async () => {
      const { callId } = get();
      if (my !== gen || !callId) return;
      const askedAt = env.now();
      const progress = await requestProgress(env.http, pageLine(env.origin()), callId);
      if (my !== gen) return;
      if (progress) {
        const added = addCentralReplies(get().lines, seen, progress.replies, DESKTOP_TRANSCRIPT_LINES);
        seen = added.seen;
        const synced = reconcileAdded(get().added, progress.pending, askedAt, removedIds, () => `add-${(chipSeq += 1)}`);
        for (const chip of synced.dropped) if (chip.preview) revokePreview(chip.preview);
        const changed = synced.dropped.length > 0 || synced.added.length !== get().added.length;
        set({
          lines: stampLines(get().lines, added.lines, env.now()),
          sessionState: progress.central?.state ?? null,
          ...(changed ? { added: synced.added } : {}),
        });
        // A spoken "pause the call" (Dec 15 2026): the Mac heard it; this window holds the mic.
        if (progress.pause && get().phase === 'live' && !get().paused) get().togglePause();
      }
      schedulePoll(my);
    }, DESKTOP_PROGRESS_POLL_MS);
  };

  return {
    phase: 'idle',
    target: null,
    callId: null,
    message: null,
    muted: false,
    paused: false,
    panelClosed: false,
    startedAt: null,
    lines: [],
    transcriptShown: false,
    minimized: false,
    sessionState: null,
    added: [],

    async start(target) {
      // One microphone: never while Codex's own voice is on (agentVoiceStore). The 📞 button is dimmed then too.
      if (Object.keys(useAgentVoiceStore.getState().codexOn).length > 0) {
        set({ phase: 'failed', target, callId: null, message: CODEX_VOICE_ON_MESSAGE, minimized: false, paused: false, panelClosed: false });
        return;
      }
      const before = get();
      if (before.phase === 'starting' || before.phase === 'live') get().end();
      gen += 1;
      const my = gen;
      seen = [];
      clearAdded();
      set({ phase: 'starting', target, callId: null, message: null, muted: false, paused: false, panelClosed: false, startedAt: null, lines: [], sessionState: null, minimized: false });
      const rtcEnv = env.rtcEnv();
      if (!rtcEnv) { fail(my, DESKTOP_MESSAGES.failed); return; }
      const call = createCallAudio(rtcEnv);
      rtc = call;
      call.onEvent((event) => {
        if (my !== gen) return;
        const effect = callEventEffect(event);
        if (effect?.kind === 'transcript') {
          set({ lines: stampLines(get().lines, addTranscript(get().lines, effect.role, effect.delta, DESKTOP_TRANSCRIPT_LINES), env.now()) });
        } else if (effect?.kind === 'closed') {
          gen += 1;
          hangUp();
          clearAdded();
          set({ phase: 'ended', callId: null, message: effect.reason === 'expired' ? 'The call reached its time limit.' : null, minimized: false, paused: false, panelClosed: false });
        }
      });
      call.onDropped(() => fail(my, DESKTOP_MESSAGES.dropped));

      try {
        await call.open();
      } catch (err) {
        fail(my, err instanceof CallAudioError && err.code === 'microphone' ? DESKTOP_MESSAGES.microphone : DESKTOP_MESSAGES.failed);
        return;
      }
      if (my !== gen) { call.close(); return; }
      const line = pageLine(env.origin());
      const started = await requestCall(env.http, line, target.sessionId ?? undefined);
      if (my !== gen) {
        call.close();
        if (started.ok) void requestEnd(env.http, line, started.callId);
        return;
      }
      if (!started.ok) { fail(my, desktopMessage(started.message)); return; }
      set({ callId: started.callId });
      try {
        // Same origin as this page: no pin (the browser checks the page's own certificate).
        await call.connect(started.audioUrl, null);
      } catch {
        fail(my, DESKTOP_MESSAGES.failed);
        return;
      }
      if (my !== gen) return;
      set({ phase: 'live', startedAt: env.now() });
      schedulePoll(my);
    },

    end() {
      const { callId, phase } = get();
      gen += 1;
      hangUp();
      clearAdded();
      if (callId) void requestEnd(env.http, pageLine(env.origin()), callId);
      if (phase === 'starting' || phase === 'live') set({ phase: 'ended', callId: null, message: null, minimized: false, paused: false, panelClosed: false });
    },

    async addFiles(files) {
      const { callId, phase } = get();
      if (phase !== 'live' || !callId) return;
      const my = gen;
      const jobs: Promise<void>[] = [];
      for (const file of files) {
        chipSeq += 1;
        const key = `add-${chipSeq}`;
        const taken = get().added.filter((c) => c.state !== 'failed').length;
        const refusal =
          taken >= CALL_ADD_MAX ? `Your next question already carries ${CALL_ADD_MAX} things.`
          : file.size > CALL_FILE_MAX_BYTES ? `${file.name} is over 100 MB.`
          : file.size === 0 ? `${file.name} is empty.`
          : null;
        const chip: CallAddedChip = {
          key, name: file.name, kind: null, state: refusal ? 'failed' : 'uploading', id: null, message: refusal,
          preview: refusal ? null : previewOf(file), readyAt: null,
        };
        set({ added: [...get().added, chip] });
        if (refusal) continue;
        const ctl = new AbortController();
        uploads.set(key, ctl);
        jobs.push(
          upload(callId, file, ctl.signal).then((result) => {
            uploads.delete(key);
            // The call ended (or another began) meanwhile: its chips are gone, and the server dropped the file.
            if (my !== gen) return;
            if (!get().added.some((c) => c.key === key)) {
              // ✕ while it was still uploading and the abort came too late: take it back, or it would go anyway.
              if (result.ok) {
                removedIds.add(result.item.id);
                void removeFromCall(env.http, pageLine(env.origin()), callId, result.item.id);
              }
              return;
            }
            if (!result.ok) { patchChip(key, { state: 'failed', message: result.message }); return; }
            // A progress read may have shown it already (the server held it before the answer got here): keep ours.
            const twin = get().added.find((c) => c.key !== key && c.id === result.item.id);
            set({
              added: get().added
                .filter((c) => c !== twin)
                .map((c) => (c.key === key ? { ...c, state: 'ready' as const, id: result.item.id, kind: result.item.kind, readyAt: env.now() } : c)),
            });
          }),
        );
      }
      await Promise.all(jobs);
    },

    removeAdded(key) {
      const chip = get().added.find((c) => c.key === key);
      if (!chip) return;
      if (chip.preview) revokePreview(chip.preview);
      uploads.get(key)?.abort();
      uploads.delete(key);
      set({ added: get().added.filter((c) => c.key !== key) });
      const { callId } = get();
      if (chip.state === 'ready' && chip.id && callId) {
        removedIds.add(chip.id);
        void removeFromCall(env.http, pageLine(env.origin()), callId, chip.id);
      }
    },

    toggleMute() {
      const muted = !get().muted;
      rtc?.setMuted(muted);
      set({ muted });
    },

    togglePause() {
      if (get().phase !== 'live') return;
      const paused = !get().paused;
      rtc?.setPaused(paused);
      set({ paused });
    },

    dismiss() {
      const { phase, target } = get();
      if (phase === 'starting' || phase === 'live' || !target) return;
      set({ panelClosed: true });
    },

    clearCall() {
      if (get().phase === 'starting' || get().phase === 'live') return;
      clearAdded();
      set({ phase: 'idle', target: null, message: null, lines: [], sessionState: null, paused: false, panelClosed: false });
    },

    setMinimized(minimized) {
      if (get().minimized !== minimized) set({ minimized });
    },

    setTranscriptShown(shown) {
      if (get().transcriptShown !== shown) set({ transcriptShown: shown });
    },
  };
});
