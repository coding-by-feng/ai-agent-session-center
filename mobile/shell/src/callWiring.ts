// callWiring.ts — a voice call wired into the shell app (Nov 15 2026): sign in to the Mac, open the mic, ask the Mac
// for a call, open the call's audio socket to the Mac (Gemini Live since Dec 20 2026, voiceAudio.ts), then keep the
// call screen up to date until it ends. Ending (or leaving)
// returns the WebView to the Mac's page it came from, signed in again. With the app's call layer (Nov 22 2026),
// Minimize lays the Mac's page and a draggable bubble over the call, which keeps running underneath.
import { openSession } from './pairingClient.js';
import { forgetMac, reach } from './shellFlows.js';
import type { CallAudio, CallLayer, ShellDeps } from './native.js';
import { readMacCredentials, type SavedMac } from './savedMacs.js';
import type { Actions, Screen } from './ui/screen.js';
import {
  addCentralReplies, addTranscript, callBubble, callEventEffect, centralOnScreen, CALL_MESSAGES, pageOn, requestCall, requestEnd, requestPause, requestProgress, type CallLine, type CallSession,
} from './voiceCall.js';
import { CallAudioError, createCallAudio, type AudioEnv, type CallAudioLine } from './voiceAudio.js';
import { pinFor } from './connectionPlan.js';
import {
  addSkillToCall, CALL_FILE_MAX_BYTES, decideMemory, fileToBase64, removeFromCall, requestCommands, requestMemory, saveCorrection, uploadToCall, type AddResult,
} from './callAdd.js';
import { openCallAddSheet, type CallAddSheet } from './ui/callAddSheet.js';

export type CallActions = Pick<Actions, 'endCall' | 'toggleMute' | 'togglePause' | 'toggleMinimize' | 'retryCall' | 'openCallAdd' | 'removeCallItem' | 'fixCallLine'>;

type CallScreen = Extract<Screen, { name: 'call' }>;

export interface CallHost {
  /** The Mac's API requests (native HTTP). */
  requester: ShellDeps['requester'];
  macs(): readonly SavedMac[];
  setMacs(next: SavedMac[]): void;
  /** Sign in to the Mac for this call (openCallLine). */
  openLine(mac: SavedMac): Promise<LineResult>;
  screen(): Screen;
  show(next: Screen): void;
  update(patch: Partial<CallScreen>): void;
  /** Back to `back` on the Mac's page, signed in again. */
  backToMac(mac: SavedMac, back: string): void;
  /** The microphone, the player and the call socket, or null when this build has none. */
  rtcEnv(): AudioEnv | null;
  now(): number;
  /** The floating call (Nov 22 2026); absent in the browser build, where Minimize keeps the compact bar. */
  layer?: CallLayer | null;
  /** Keeps the call going with the app in the background (Dec 15 2026); absent in the browser build. */
  audio?: CallAudio | null;
  /** Gives the Mac page shown over the call this call's sign-in (the session cookie). */
  setCookie?(origin: string, token: string): Promise<void>;
  /** The ＋ Add sheet (Nov 24 2026); callAddSheet.ts by default. */
  openAddSheet?: typeof openCallAddSheet;
  /** A picked file's bytes as base64; FileReader by default. */
  readFile?(file: Blob): Promise<string>;
}

export interface CallWiring {
  start(mac: SavedMac, back: string, session?: CallSession): Promise<void>;
  actions: CallActions;
  dispose(): void;
}

/** How often the call's clock redraws. */
const TICK_MS = 1_000;

/** How often a live call asks the Mac what the Voice central is doing (Nov 22 2026). */
export const PROGRESS_POLL_MS = 2_000;

export type LineResult = { ok: true; line: CallLine } | { ok: false; message: string; macs?: SavedMac[] };

/** Reach the Mac and sign in with this phone's pairing key, as a share does (shareFlow.ts). */
export async function openCallLine(deps: ShellDeps, macs: readonly SavedMac[], mac: SavedMac): Promise<LineResult> {
  const reached = await reach(deps, mac);
  if (!reached) return { ok: false, message: CALL_MESSAGES.offline };
  const creds = await readMacCredentials(deps.vault, mac.id).catch(() => null);
  if (!creds) return { ok: false, message: CALL_MESSAGES.unpaired, macs: await forgetMac(deps, macs, mac) };
  const session = await openSession(deps.http, reached.origin, creds);
  if (session.status === 'ok') return { ok: true, line: { origin: reached.origin, token: session.token } };
  if (session.status === 'pending') return { ok: false, message: CALL_MESSAGES.pending };
  if (session.status === 'revoked') return { ok: false, message: CALL_MESSAGES.unpaired, macs: await forgetMac(deps, macs, mac) };
  return { ok: false, message: CALL_MESSAGES.offline };
}

export function createCallWiring(host: CallHost): CallWiring {
  /** Bumped by each start and end: a late answer for an older call is dropped. */
  let gen = 0;
  let rtc: CallAudioLine | null = null;
  let live: { line: CallLine; callId: string } | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let poller: ReturnType<typeof setInterval> | null = null;
  /** The replies already shown as Central lines in this call (by the Mac's `at`). */
  let seenReplies: readonly number[] = [];
  const layer = host.layer ?? null;
  /** The Mac's page is over the call (Minimize with the layer). */
  let floated = false;
  /** The origin of the page shown over the call, and where it was last: a later Minimize and the end of the call go back there. */
  let page: { origin: string; path: string | null } | null = null;
  /** The ＋ Add sheet while it is open (Nov 24 2026). */
  let sheet: CallAddSheet | null = null;
  /** The Voice central's CLI, from the last progress read: the sheet lists its commands. */
  let centralCli: 'claude' | 'codex' = 'claude';
  /** Picked files go to the Mac one at a time (each crosses the native bridge whole). */
  let uploads: Promise<void> = Promise.resolve();
  /** Bumped by each add or removal here, so a progress read that started before it can't undo it. */
  let localEdits = 0;
  const audio = host.audio ?? null;
  /** The background audio was started for the call now on (stopped once, by hangUp). */
  let audioOn = false;

  /** host.update, and the bubble follows while the call floats. */
  function update(patch: Partial<CallScreen>): void {
    host.update(patch);
    const s = host.screen();
    if (floated && layer && s.name === 'call') layer.bubble(callBubble(s));
  }

  function remember(url: string | null): void {
    if (!page) return;
    const path = pageOn(url, page.origin);
    if (path) page = { ...page, path };
  }

  /** Takes the Mac's page off the call, remembering where it was. */
  async function sink(): Promise<void> {
    if (!floated || !layer) return;
    floated = false;
    remember(await layer.close().catch(() => null));
  }

  // A phone call or an alarm took the audio: pause, as the person's own Pause does, so AASC doesn't talk over it or
  // wait for an answer it can't hear. Resume stays theirs: the call may have ended the conversation's thread.
  audio?.onInterruption((began) => {
    const s = host.screen();
    if (!began || s.name !== 'call' || s.phase !== 'live' || s.paused) return;
    rtc?.setPaused(true);
    update({ paused: true });
    tellPause(true);
  });
  // The ongoing-call notification's End.
  audio?.onEnd(() => {
    if (host.screen().name === 'call') leave();
  });

  layer?.onExpand((url) => {
    if (!floated) return;
    floated = false;
    remember(url);
    if (host.screen().name === 'call') host.update({ minimized: false });
  });

  const onCall = (my: number): CallScreen | null => {
    const s = host.screen();
    return my === gen && s.name === 'call' ? s : null;
  };

  /** Lets go of the audio and the clock; tells the Mac when a call was live. */
  function hangUp(): void {
    sheet?.close();
    sheet = null;
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
    if (poller !== null) clearInterval(poller);
    poller = null;
    rtc?.close();
    rtc = null;
    if (audioOn) {
      audioOn = false;
      audio?.stop();
    }
    const ended = live;
    live = null;
    if (ended) void requestEnd(host.requester, ended.line, ended.callId);
  }

  /** The call is over (failed or ended) while its screen stays: bring it back from under the Mac's page. */
  function surface(my: number, patch: Partial<CallScreen>): void {
    const was = floated;
    hangUp();
    if (onCall(my)) host.update(patch);
    if (!was) return;
    void sink().then(() => {
      const s = onCall(my);
      if (s) host.update({ minimized: false, back: page?.path ?? s.back });
    });
  }

  function fail(my: number, message: string): void {
    surface(my, { phase: 'failed', message });
  }

  async function start(mac: SavedMac, back: string, session?: CallSession): Promise<void> {
    hangUp();
    void sink();
    page = null;
    gen += 1;
    const my = gen;
    seenReplies = [];
    host.show({
      name: 'call', macId: mac.id, back, ...(session ? { session } : {}), phase: 'starting', message: null, muted: false, paused: false, minimized: false,
      lines: [], central: null, tasks: [], pending: [], adding: 0, addNotice: null, startedAt: null, now: host.now(),
    });
    centralCli = 'claude';
    const env = host.rtcEnv();
    if (!env) { fail(my, CALL_MESSAGES.failed); return; }

    const opened = await host.openLine(mac);
    if (!opened.ok && opened.macs) host.setMacs(opened.macs);
    if (!onCall(my)) return;
    if (!opened.ok) { fail(my, opened.message); return; }

    const call = createCallAudio(env);
    rtc = call;
    call.onEvent((event) => {
      const effect = callEventEffect(event);
      const s = onCall(my);
      if (!effect || !s) return;
      if (effect.kind === 'transcript') update({ lines: addTranscript(s.lines, effect.role, effect.delta) });
      else if (effect.kind === 'closed') {
        surface(my, { phase: 'ended', message: effect.reason === 'expired' ? 'The call reached its time limit.' : null });
      }
    });
    call.onDropped(() => fail(my, CALL_MESSAGES.dropped));

    try {
      await call.open();
    } catch (err) {
      fail(my, err instanceof CallAudioError && err.code === 'microphone' ? CALL_MESSAGES.microphone : CALL_MESSAGES.failed);
      return;
    }
    if (!onCall(my)) { call.close(); return; }
    // The mic is open and the app is in front: the moment a background call may begin (Android's microphone
    // service needs both). A refusal leaves the call working while the app is in front, as before.
    if (audio && !audioOn) {
      audioOn = true;
      void audio.start().catch(() => false);
    }

    const started = await requestCall(host.requester, opened.line, session?.id);
    if (!onCall(my)) {
      call.close();
      if (started.ok) void requestEnd(host.requester, opened.line, started.callId);
      return;
    }
    if (!started.ok) { fail(my, started.message); return; }
    live = { line: opened.line, callId: started.callId };
    try {
      // A pinned home-network Mac (https://<lan>) gets a pinned wss:// socket, like the app's native HTTP.
      await call.connect(started.audioUrl, pinFor(opened.line.origin));
    } catch {
      fail(my, CALL_MESSAGES.failed);
      return;
    }
    if (!onCall(my)) return;
    host.update({ phase: 'live', startedAt: host.now(), now: host.now() });
    ticker = setInterval(() => {
      if (onCall(my)) update({ now: host.now() });
    }, TICK_MS);
    let reading = false;
    poller = setInterval(() => {
      const on = live;
      if (reading || !on || !onCall(my)) return;
      reading = true;
      const editsAtRead = localEdits;
      void requestProgress(host.requester, on.line, on.callId).then((progress) => {
        reading = false;
        const s = onCall(my);
        // A failed read keeps what the screen shows; the next one tries again.
        if (!progress || !s || live !== on) return;
        const merged = addCentralReplies(s.lines, seenReplies, progress.replies);
        seenReplies = merged.seen;
        if (progress.central?.cli) centralCli = progress.central.cli;
        // A spoken "pause the call" (Dec 15 2026): the Mac heard it, this phone holds the mic.
        if (progress.pause && s.phase === 'live' && !s.paused) {
          rtc?.setPaused(true);
          update({ paused: true });
        }
        // The Mac's list is the truth: the next question takes everything that waited (Nov 24 2026).
        update({ central: centralOnScreen(progress.central, host.now()), tasks: progress.tasks, lines: [...merged.lines], ...(editsAtRead === localEdits ? { pending: progress.pending } : {}) });
      });
    }, PROGRESS_POLL_MS);
  }

  /**
   * Pause / Resume reach the Mac too (Dec 24 2026), so a paused call stops billing there. Not for a spoken "pause the
   * call": the Mac pauses that one itself once the voice has said so, and a POST would cut the voice off.
   */
  function tellPause(paused: boolean): void {
    if (live) void requestPause(host.requester, live.line, live.callId, paused);
  }

  /** Leave the call screen for the Mac's page: where the page over the call was, else where the call started. */
  function leave(): void {
    const s = host.screen();
    hangUp();
    gen += 1;
    if (s.name !== 'call') return;
    const mac = host.macs().find((m) => m.id === s.macId);
    const go = () => {
      if (mac) host.backToMac(mac, page?.path ?? s.back);
    };
    if (floated) void sink().then(go);
    else go();
  }

  /** Minimize with the layer: the Mac's page over the call, signed in with this call's session. */
  async function float(s: CallScreen): Promise<void> {
    const on = live;
    if (!layer || !on) return;
    const my = gen;
    if (!page || page.origin !== on.line.origin) page = { origin: on.line.origin, path: null };
    await host.setCookie?.(on.line.origin, on.line.token).catch(() => undefined);
    if (!onCall(my) || live !== on) return;
    const shown = await layer.show(`${on.line.origin}${page.path ?? s.back}`, callBubble(s)).catch(() => false);
    if (!onCall(my) || live !== on) {
      if (shown) void layer.close();
      return;
    }
    // Couldn't show the page: the compact bar, as without the layer.
    floated = shown;
    host.update({ minimized: true });
  }

  async function unfloat(): Promise<void> {
    if (!floated || !layer) {
      host.update({ minimized: false });
      return;
    }
    floated = false;
    remember(await layer.hide().catch(() => null));
    if (host.screen().name === 'call') host.update({ minimized: false });
  }

  /** The live call's screen and line, if this call is still the one on screen. */
  function liveNow(): { s: CallScreen; on: { line: CallLine; callId: string } } | null {
    const s = host.screen();
    return s.name === 'call' && s.phase === 'live' && live ? { s, on: live } : null;
  }

  /** Shows what the Mac now holds, or why it didn't take it. */
  function settle(on: { line: CallLine; callId: string } | null, result: AddResult): void {
    const s = host.screen();
    if (s.name !== 'call' || live !== on || !on) return;
    if (result.ok) {
      localEdits += 1;
      const pending = s.pending.some((p) => p.id === result.item.id) ? s.pending : [...s.pending, result.item];
      update({ pending, addNotice: null });
    } else {
      update({ addNotice: result.message });
    }
  }

  function addFiles(files: readonly File[]): void {
    const now = liveNow();
    if (!now || files.length === 0) return;
    const { on } = now;
    update({ adding: now.s.adding + files.length, addNotice: null });
    const read = host.readFile ?? fileToBase64;
    for (const file of files) {
      uploads = uploads.then(async () => {
        let result: AddResult;
        try {
          // Checked before reading: a 1 GB video read as base64 would take the WebView, and the call, down.
          result = live !== on
            ? { ok: false, message: 'The call ended before it was sent.' }
            : file.size > CALL_FILE_MAX_BYTES
              ? { ok: false, message: `${file.name} is over 100 MB.` }
              : await uploadToCall(host.requester, on.line, on.callId, { name: file.name, type: file.type, base64: await read(file), size: file.size });
        } catch {
          result = { ok: false, message: `Couldn’t read ${file.name}.` };
        }
        settle(on, result);
        const s = host.screen();
        if (s.name === 'call' && live === on) update({ adding: Math.max(0, s.adding - 1) });
      });
    }
  }

  /** ＋ Add's sheet; with `fix`, opened on Fix misheard words for that transcript line instead (Dec 8 2026). */
  function openCallAdd(fixText?: string): void {
    const fix = fixText ? { fix: fixText } : undefined;
    const now = liveNow();
    if (!now || sheet) return;
    const { on } = now;
    sheet = (host.openAddSheet ?? openCallAddSheet)({
      addFiles,
      loadCommands: () => requestCommands(host.requester, on.line, centralCli),
      pickCommand: (token) => {
        update({ addNotice: null });
        void addSkillToCall(host.requester, on.line, on.callId, token).then((result) => settle(on, result));
      },
      loadMemory: () => requestMemory(host.requester, on.line),
      decideMemory: (id, action) => decideMemory(host.requester, on.line, id, action),
      saveCorrection: (heard, meant) => saveCorrection(host.requester, on.line, heard, meant),
      onClosed: () => {
        sheet = null;
        globalThis.document?.getElementById(fixing ?? 'call-add')?.focus();
        fixing = null;
      },
    }, fix);
  }

  /** The ✎ that opened the sheet on Fix misheard words, for focus when it closes. */
  let fixing: string | null = null;

  function fixCallLine(text: string): void {
    fixing = (globalThis.document?.activeElement as HTMLElement | null)?.id || null;
    openCallAdd(text);
  }

  function removeCallItem(id: string): void {
    const now = liveNow();
    if (!now) return;
    localEdits += 1;
    update({ pending: now.s.pending.filter((p) => p.id !== id) });
    // A refusal (already taken by a question) needs nothing more: the next progress read shows the Mac's list.
    void removeFromCall(host.requester, now.on.line, now.on.callId, id);
  }

  return {
    start,
    actions: {
      openCallAdd: () => openCallAdd(),
      removeCallItem,
      fixCallLine,
      endCall: leave,
      toggleMute: () => {
        const s = host.screen();
        if (s.name !== 'call' || s.phase !== 'live') return;
        rtc?.setMuted(!s.muted);
        update({ muted: !s.muted });
      },
      togglePause: () => {
        const s = host.screen();
        if (s.name !== 'call' || s.phase !== 'live') return;
        rtc?.setPaused(!s.paused);
        update({ paused: !s.paused });
        tellPause(!s.paused);
      },
      toggleMinimize: () => {
        const s = host.screen();
        if (s.name !== 'call' || (s.phase !== 'live' && s.phase !== 'starting')) return;
        if (s.minimized) void unfloat();
        else if (layer && live && s.phase === 'live') void float(s);
        else host.update({ minimized: true });
      },
      retryCall: () => {
        const s = host.screen();
        const mac = s.name === 'call' ? host.macs().find((m) => m.id === s.macId) : undefined;
        if (s.name === 'call' && mac) void start(mac, s.back, s.session);
      },
    },
    dispose: () => {
      hangUp();
      void sink();
      gen += 1;
    },
  };
}
