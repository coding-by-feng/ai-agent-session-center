// callWiring.ts — the phone's voice calls wired into the shell app (Nov 15 2026): sign in to the Mac, open the mic, ask
// the Mac for a call, open the call's audio socket to the Mac (Gemini Live since Dec 20 2026, voiceAudio.ts), then keep
// the call page up to date until it ends. Ending the last call returns the WebView to the Mac's page it came from,
// signed in again. With the app's call layer (Nov 22 2026), Minimize lays the Mac's page and a draggable bubble over
// the call, which keeps running underneath.
//
// Several calls (Dec 24 2026): one is live, the others wait paused and cost nothing at Google. A call asked for on the
// page over the call pauses the live one; Resume on the call page's list switches back. The page is always about one
// call (`current`): the live one, or the one just paused or ended. The microphone is one for all calls (openCalls.ts).
import { openSession } from './pairingClient.js';
import { forgetMac, reach } from './shellFlows.js';
import type { CallAudio, CallLayer, NativeCallAudio, ShellDeps } from './native.js';
import { shareNativeAudio } from './nativeCallAudio.js';
import { readMacCredentials, type SavedMac } from './savedMacs.js';
import type { Actions, Screen } from './ui/screen.js';
import {
  addCentralReplies, addTranscript, callBubble, callEventEffect, centralOnScreen, endedMessage, CALL_MESSAGES, pageOn, parseCallRequest, requestCall, requestEnd, requestProgress, type CallLine, type CallSession,
} from './voiceCall.js';
import { requestActiveCalls, requestPause, type VoiceCallSummary } from './callControl.js';
import { callRows, isLive, isOpen, newCall, shareMicrophone, type CallScreen, type PhoneCall } from './openCalls.js';
import { CallAudioError, createCallAudio, type AudioEnv, type CallAudioLine } from './voiceAudio.js';
import { pinFor } from './connectionPlan.js';
import { createCallAdds } from './callAdds.js';
import { createCallRowActions } from './callRowActions.js';
import { deepLinkPath, tabForKind } from './notificationTap.js';
import type { openCallAddSheet } from './ui/callAddSheet.js';
import type { openRowSheet } from './ui/rowSheet.js';

export type CallActions = Pick<Actions, 'endCall' | 'toggleMute' | 'togglePause' | 'toggleMinimize' | 'retryCall' | 'switchCall' | 'handleCall' | 'openCallAdd' | 'removeCallItem' | 'fixCallLine' | 'editCallRow' | 'moveCallRow' | 'removeCallRow' | 'sendCallRows' | 'retryMic'>;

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
  /** The app's own microphone and speaker (iOS, Dec 27 2026): used instead of rtcEnv where present. */
  nativeAudio?: NativeCallAudio | null;
  /** Gives the Mac page shown over the call this call's sign-in (the session cookie). */
  setCookie?(origin: string, token: string): Promise<void>;
  /** The ＋ Add sheet (Nov 24 2026); callAddSheet.ts by default. */
  openAddSheet?: typeof openCallAddSheet;
  /** The sheet that edits one "Not sent yet" row (Jan 2 2027); rowSheet.ts by default. */
  openRowSheet?: typeof openRowSheet;
  /** A picked file's bytes as base64; FileReader by default. */
  readFile?(file: Blob): Promise<string>;
}

export interface CallWiring {
  start(mac: SavedMac, back: string, session?: CallSession): Promise<void>;
  actions: CallActions;
  dispose(): void;
}

/** How often the calls' clocks redraw. */
const TICK_MS = 1_000;

/** How often the calls ask the Mac what they are doing (Nov 22 2026) and which are open (Dec 24 2026). */
export const PROGRESS_POLL_MS = 2_000;

/** The Mac's own pause after a spoken "pause the call" comes up to 5.5 s later; until then its list still says live. */
export const SPOKEN_PAUSE_HOLD_MS = 8_000;

/** The Mac could not reopen a paused call's line, so it ended the call. */
export const RESUME_FAILED_MESSAGE = 'The call couldn’t resume, so it ended.';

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
  /** The open calls in the order they started, and the one on screen when it is over. */
  let calls: readonly PhoneCall[] = [];
  let currentKey: string | null = null;
  let minimized = false;
  let mic: ReturnType<typeof shareMicrophone> | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let poller: ReturnType<typeof setInterval> | null = null;
  const layer = host.layer ?? null;
  /** The Mac's page is over the call (Minimize with the layer). */
  let floated = false;
  /** The origin of the page shown over the call, and where it was last: a later Minimize and the end of the call go back there. */
  let page: { origin: string; path: string | null } | null = null;
  const audio = host.audio ?? null;
  /** The background audio is on: from the first open mic until the last call ends. */
  let audioOn = false;
  const native = host.nativeAudio ? shareNativeAudio(host.nativeAudio) : null;
  /** The phone's microphone gives no sound (nativeAudio only). */
  let micSilent = false;
  /** Calls whose sound the system took while they were still connecting: they start paused. */
  let takenAtStart: readonly string[] = [];

  const current = (): PhoneCall | null => calls.find((c) => c.key === currentKey) ?? null;
  const up = (c: PhoneCall): boolean => calls.includes(c) && isOpen(c);
  const live = (): PhoneCall | null => calls.find(isLive) ?? null;
  const starting = (): boolean => calls.some((c) => c.view.phase === 'starting');

  // ── The sign-in ────────────────────────────────────────────────────────────────────────────────────────────────

  const renewals = new Map<string, Promise<CallLine | null>>();

  /** A fresh sign-in for this Mac's calls, once for all that ask at the same time. */
  function renew(mac: SavedMac): Promise<CallLine | null> {
    const running = renewals.get(mac.id);
    if (running) return running;
    const next = host.openLine(mac).then((opened) => {
      if (!opened.ok) return null;
      for (const c of calls) if (c.mac.id === mac.id && c.line) c.line = opened.line;
      return opened.line;
    }, () => null).finally(() => { renewals.delete(mac.id); });
    renewals.set(mac.id, next);
    return next;
  }

  /**
   * The Mac's API for open calls. A sign-in lasts an hour and the Mac keeps only a few per phone, but a call can stay
   * paused for hours: on a 401 the phone signs in again and asks once more.
   */
  const requester: ShellDeps['requester'] = {
    async request(req) {
      const res = await host.requester.request(req);
      if (res.status !== 401) return res;
      const auth = req.headers?.Authorization;
      const call = calls.find((c) => c.line && req.url.startsWith(`${c.line.origin}/`));
      if (!call?.line || !auth) return res;
      const old = call.line;
      // Another request may have signed in again already.
      const line = auth === `Bearer ${old.token}` ? await renew(call.mac) : old;
      if (!line) return res;
      return host.requester.request({
        ...req, url: line.origin + req.url.slice(old.origin.length), headers: { ...req.headers, Authorization: `Bearer ${line.token}` },
      });
    },
  };

  // ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────

  function screenOf(c: PhoneCall): CallScreen {
    return { ...c.view, minimized, micSilent: micSilent && isLive(c) && !c.view.muted, calls: callRows(calls, currentKey, host.now(), layer !== null) };
  }

  /** The call page as it is now, and the bubble while the call floats. */
  function draw(): void {
    const c = current();
    if (!c || host.screen().name !== 'call') return;
    const next = screenOf(c);
    host.update(next);
    if (floated && layer) layer.bubble(callBubble(next));
  }

  function patch(call: PhoneCall, p: Partial<CallScreen>): void {
    call.view = { ...call.view, ...p };
    draw();
  }

  /** The call on screen, when it is up. */
  const onScreen = (): PhoneCall | null => {
    const c = current();
    return c && host.screen().name === 'call' && c.view.phase === 'live' ? c : null;
  };
  const adds = createCallAdds({
    requester: () => requester,
    current: onScreen,
    isUp: up,
    patch,
    openSheet: host.openAddSheet,
    readFile: host.readFile,
  });
  const rowActions = createCallRowActions({
    requester: () => requester, current: onScreen, isUp: up, patch, reread: (call) => { void readProgress(call); }, openSheet: host.openRowSheet,
  });
  const closeSheets = (): void => {
    adds.closeSheet();
    rowActions.closeSheet();
  };

  function setCurrent(call: PhoneCall): void {
    if (currentKey !== call.key) closeSheets();
    currentKey = call.key;
    // A call that is over stays only while its page is on screen.
    calls = calls.filter((c) => isOpen(c) || c === call);
    patch(call, { now: host.now() });
  }

  function remember(url: string | null): void {
    if (!page) return;
    const path = pageOn(url, page.origin);
    if (path) page = { ...page, path };
  }

  /** Takes the Mac's page off the call, remembering where it was; it stays loaded while calls are open. */
  async function sink(): Promise<void> {
    if (!floated || !layer) return;
    floated = false;
    remember(await (calls.some(isOpen) ? layer.hide() : layer.close()).catch(() => null));
  }

  /** The Mac's page over the call, signed in with this call's session. False when it couldn't show. */
  async function float(call: PhoneCall): Promise<boolean> {
    if (!layer || !call.line) return false;
    const { origin, token } = call.line;
    if (!page || page.origin !== origin) page = { origin, path: null };
    await host.setCookie?.(origin, token).catch(() => undefined);
    const c = current();
    if (!c || !up(c)) return false;
    const shown = await layer.show(`${origin}${page.path ?? call.view.back}`, callBubble(screenOf(c))).catch(() => false);
    if (!up(c)) {
      if (shown) void layer.close();
      return false;
    }
    floated = shown;
    return shown;
  }

  // ── Ending ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Lets go of a call's audio and tells the Mac; with no call left, of the mic, the clocks and the background too. */
  function release(call: PhoneCall): void {
    call.audio?.close();
    call.audio = null;
    if (call.line && call.callId !== null) void requestEnd(requester, call.line, call.callId);
    call.callId = null;
    if (calls.some(isOpen)) return;
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
    if (poller !== null) clearInterval(poller);
    poller = null;
    mic?.release();
    mic = null;
    native?.release();
    micSilent = false;
    if (!audioOn) return;
    audioOn = false;
    audio?.stop();
  }

  function drop(call: PhoneCall): void {
    if (call.key === currentKey) closeSheets();
    calls = calls.filter((c) => c !== call);
    release(call);
  }

  /** The call is over (failed or ended). On screen its page stays, brought back from under the Mac's page. */
  function over(call: PhoneCall, phase: 'ended' | 'failed', message: string | null): void {
    if (!up(call)) return;
    if (call.key !== currentKey) {
      drop(call);
      draw();
      return;
    }
    closeSheets();
    call.view = { ...call.view, phase, message, paused: false };
    release(call);
    if (!floated) {
      draw();
      return;
    }
    void sink().then(() => {
      minimized = false;
      if (calls.includes(call)) patch(call, { back: page?.path ?? call.view.back });
    });
    draw();
  }

  /** The last call is over: the Mac's page again, where the page over the call was, else where the call started. */
  function leave(call: PhoneCall): void {
    const go = () => {
      const mac = host.macs().find((m) => m.id === call.mac.id);
      if (mac) host.backToMac(mac, page?.path ?? call.view.back);
    };
    currentKey = null;
    if (floated) void sink().then(go);
    else {
      void layer?.close().catch(() => null);
      go();
    }
  }

  // ── Pause, resume, switch ──────────────────────────────────────────────────────────────────────────────────────

  function pauseHere(call: PhoneCall, at = host.now()): void {
    if (!isLive(call)) return;
    call.audio?.setPaused(true);
    call.pausedAt = at;
    call.changedAt = host.now();
    patch(call, { paused: true });
  }

  function resumeHere(call: PhoneCall): void {
    if (call.view.phase !== 'live' || !call.view.paused) return;
    call.audio?.setPaused(false);
    call.pausedAt = null;
    call.changedAt = host.now();
    patch(call, { paused: false });
  }

  /**
   * Pause / Resume reach the Mac too (Dec 24 2026), so a paused call stops billing there. Not for a spoken "pause the
   * call": the Mac pauses that one itself once the voice has said so, and a POST would cut the voice off.
   */
  async function tellPause(call: PhoneCall, paused: boolean): Promise<void> {
    if (!call.line || call.callId === null) return;
    call.switching += 1;
    const res = await requestPause(requester, call.line, call.callId, paused);
    call.switching -= 1;
    if (res.ok || res.unsure) return;
    if (res.ended) {
      if (call.listed) over(call, 'ended', paused ? null : RESUME_FAILED_MESSAGE);
      return;
    }
    // Refused, though signed in again: the Mac still has it paused, so the mic must not stay open for it.
    if (!paused) pauseHere(call);
  }

  /** The live call makes way for one on `mac`: that Mac pauses it itself, another Mac has to be told. */
  function pauseLiveFor(mac: SavedMac): PhoneCall | null {
    const was = live();
    if (!was) return null;
    pauseHere(was);
    if (was.mac.id !== mac.id) void tellPause(was, true);
    return was;
  }

  /** Puts this call on screen and makes it the live one. Not while another call is starting: that one would pause it. */
  function goTo(call: PhoneCall): void {
    if (starting() && call.view.phase !== 'starting') return;
    if (call.view.paused) {
      pauseLiveFor(call.mac);
      resumeHere(call);
      void tellPause(call, false);
    }
    setCurrent(call);
  }

  // ── Starting ───────────────────────────────────────────────────────────────────────────────────────────────────

  /** A line whose sound the page handles, on the one microphone its calls share. */
  function pageLine(env: AudioEnv): CallAudioLine {
    mic ??= shareMicrophone(env);
    return createCallAudio(mic.env, { releaseMicWhenPaused: true });
  }

  /** The call's audio line, its frames wired to this call. */
  function audioFor(call: PhoneCall, line: CallAudioLine): CallAudioLine {
    line.onEvent((event) => {
      const effect = callEventEffect(event);
      if (!effect || !up(call)) return;
      if (effect.kind === 'transcript') patch(call, { lines: addTranscript(call.view.lines, effect.role, effect.delta) });
      else if (effect.kind === 'line') patch(call, { lineDown: !effect.up });
      else if (effect.kind === 'closed') over(call, 'ended', endedMessage(effect.reason));
    });
    line.onDropped(() => over(call, 'failed', CALL_MESSAGES.dropped));
    return line;
  }

  /** Sign-in, mic, POST /call and the audio socket. Why it failed, or null (also when the call was ended meanwhile). */
  async function bringUp(call: PhoneCall): Promise<string | null> {
    const env = native ? null : host.rtcEnv();
    if (!native && !env) return CALL_MESSAGES.failed;
    const opened = await host.openLine(call.mac);
    if (!opened.ok && opened.macs) host.setMacs(opened.macs);
    if (!up(call)) return null;
    if (!opened.ok) return opened.message;
    call.line = opened.line;

    const line = audioFor(call, native ? native.line() : pageLine(env as AudioEnv));
    call.audio = line;
    try {
      await line.open();
    } catch (err) {
      return err instanceof CallAudioError && err.code === 'microphone' ? CALL_MESSAGES.microphone : CALL_MESSAGES.failed;
    }
    if (!up(call)) return null;
    // The mic is open and the app is in front: the moment a background call may begin (Android's microphone
    // service needs both). A refusal leaves the call working while the app is in front, as before.
    // The app's own sound (native) already runs in the background.
    if (audio && !native && !audioOn) {
      audioOn = true;
      void audio.start().catch(() => false);
    }

    const started = await requestCall(requester, opened.line, call.view.session?.id);
    if (!up(call)) {
      if (started.ok) {
        await requestEnd(requester, opened.line, started.callId);
        // The Mac paused the others for this call: the one resumed here meanwhile goes on there too.
        const on = live();
        if (on && on.mac.id === call.mac.id) void tellPause(on, false);
      }
      return null;
    }
    if (!started.ok) return started.message;
    call.callId = started.callId;
    try {
      // A pinned home-network Mac (https://<lan>) gets a pinned wss:// socket, like the app's native HTTP.
      await line.connect(started.audioUrl, pinFor(opened.line.origin));
    } catch {
      return CALL_MESSAGES.failed;
    }
    return null;
  }

  async function start(mac: SavedMac, back: string, session?: CallSession): Promise<void> {
    // Already on a call with it: go there rather than open a second one.
    const same = calls.find((c) => isOpen(c) && c.mac.id === mac.id && c.view.session?.id === session?.id);
    if (same) {
      minimized = false;
      goTo(same);
      return;
    }
    closeSheets();
    if (!calls.some(isOpen)) {
      void sink();
      page = null;
    }
    const was = pauseLiveFor(mac);
    const call = newCall(mac, back, session, host.now());
    calls = [...calls.filter(isOpen), call];
    currentKey = call.key;
    minimized = false;
    host.show(screenOf(call));

    const failed = await bringUp(call);
    if (!up(call)) return;
    if (failed !== null) {
      const reached = call.callId !== null;
      over(call, 'failed', failed);
      // The Mac never paused the other call for this one: it goes on.
      if (!reached && was && up(was) && !live()) {
        resumeHere(was);
        if (was.mac.id !== mac.id) void tellPause(was, false);
      }
      return;
    }
    call.changedAt = host.now();
    patch(call, { phase: 'live', startedAt: host.now(), now: host.now() });
    ticker ??= setInterval(tick, TICK_MS);
    poller ??= setInterval(readMacs, PROGRESS_POLL_MS);
    if (!takenAtStart.includes(call.key)) return;
    takenAtStart = [];
    pauseHere(call);
    void tellPause(call, true);
  }

  // ── What the Mac says ──────────────────────────────────────────────────────────────────────────────────────────

  function tick(): void {
    const c = current();
    if (c && isOpen(c)) patch(c, { now: host.now() });
    else draw();
  }

  let readingProgress = false;
  let readingList = false;

  /** What the call on screen is doing: the central's or session's state, its replies, what ＋ Add holds. */
  async function readProgress(call: PhoneCall): Promise<void> {
    if (!call.line || call.callId === null) return;
    const editsAtRead = call.edits;
    const rowEditsAtRead = call.rowEdits;
    const progress = await requestProgress(requester, call.line, call.callId);
    // A failed read keeps what the screen shows; the next one tries again.
    if (!progress || !up(call)) return;
    const merged = addCentralReplies(call.view.lines, call.seen, progress.replies);
    call.seen = merged.seen;
    if (progress.central?.cli) call.cli = progress.central.cli;
    // A spoken "pause the call" (Dec 15 2026): the Mac heard it, this phone holds the mic.
    if (progress.pause && isLive(call)) {
      call.holdUntil = host.now() + SPOKEN_PAUSE_HOLD_MS;
      pauseHere(call);
    }
    patch(call, {
      central: centralOnScreen(progress.central, host.now()), tasks: progress.tasks, lines: [...merged.lines], unsent: progress.unsent,
      // The Mac's list is the truth: the next question takes everything that waited (Nov 24 2026).
      ...(editsAtRead === call.edits ? { pending: progress.pending } : {}),
      ...(rowEditsAtRead === call.rowEdits ? { rows: progress.rows, ...(progress.rows.length === 0 ? { rowsNotice: null } : {}) } : {}),
    });
  }

  function applyList(mac: SavedMac, list: readonly VoiceCallSummary[], askedAt: number): void {
    // A switch moves two calls at once: while any request waits, the list may still show the old state.
    const switching = calls.some((c) => c.switching > 0) || starting();
    for (const call of calls.filter((c) => c.mac.id === mac.id && c.view.phase === 'live' && c.callId !== null)) {
      const seen = list.find((s) => s.callId === call.callId);
      if (!seen) {
        if (call.listed && call.changedAt < askedAt) over(call, 'ended', null);
        continue;
      }
      call.listed = true;
      call.waiting = seen.waiting;
      if (switching || call.changedAt >= askedAt || call.holdUntil > host.now()) continue;
      // Paused on the Mac for another device's call.
      if (seen.paused && !call.view.paused) pauseHere(call, host.now() - (seen.pausedForMs ?? 0));
      // The pause never reached the Mac: say it again. The mic never opens on the Mac's word.
      else if (!seen.paused && call.view.paused) void tellPause(call, true);
    }
    draw();
  }

  /** Each Mac's list of this phone's calls: what they wait on, and which ended or were paused there. */
  async function readLists(): Promise<void> {
    const macs = [...new Map(calls.filter((c) => c.view.phase === 'live').map((c) => [c.mac.id, c])).values()];
    await Promise.all(macs.map(async ({ mac, line }) => {
      if (!line) return;
      const askedAt = host.now();
      const list = await requestActiveCalls(requester, line);
      if (list) applyList(mac, list, askedAt);
    }));
  }

  function readMacs(): void {
    const c = current();
    if (!readingProgress && c && c.view.phase === 'live') {
      readingProgress = true;
      void readProgress(c).finally(() => { readingProgress = false; });
    }
    if (readingList) return;
    readingList = true;
    void readLists().finally(() => { readingList = false; });
  }

  // ── The system and the page over the call ──────────────────────────────────────────────────────────────────────

  // A phone call or an alarm took the audio: pause, as the person's own Pause does, so AASC doesn't talk over it or
  // wait for an answer it can't hear. Resume stays theirs: the call may have ended the conversation's thread.
  audio?.onInterruption((began) => {
    if (!began) return;
    takenAtStart = calls.filter((c) => c.view.phase === 'starting').map((c) => c.key);
    const call = live();
    if (!call) return;
    pauseHere(call);
    void tellPause(call, true);
  });
  // The ongoing-call notification's End: the call being spoken, even when another call's page is on screen.
  audio?.onEnd(() => {
    const talkingTo = live();
    if (!talkingTo || talkingTo.key === currentKey) endCall();
    else {
      drop(talkingTo);
      draw();
    }
  });

  host.nativeAudio?.onMicrophone((heard) => {
    micSilent = !heard;
    draw();
  });

  layer?.onExpand((url, asked) => {
    if (!floated) return;
    floated = false;
    minimized = false;
    remember(url);
    const c = current();
    const ask = asked ? parseCallRequest(new URL(asked).search) : null;
    // A call asked for on that page (Dec 24 2026): it is the Mac of the call it lies over.
    if (c && ask) void start(c.mac, ask.back, ask.session);
    else draw();
  });

  // ── The buttons ────────────────────────────────────────────────────────────────────────────────────────────────

  function endCall(): void {
    const call = current();
    if (!call) return;
    const wasStarting = call.view.phase === 'starting';
    drop(call);
    const next = live() ?? calls.at(-1);
    if (!next) {
      leave(call);
      return;
    }
    setCurrent(next);
    // The call it made way for stays paused; the Mac hears so, in case the ended one never got that far.
    if (wasStarting && next.view.paused) void tellPause(next, true);
  }

  async function handleCall(key: string): Promise<void> {
    const call = calls.find((c) => c.key === key);
    if (!call?.line || !call.view.session || !call.waiting || !layer || starting()) return;
    const c = current();
    if (!c || !up(c)) setCurrent(call);
    const path = deepLinkPath(call.view.session.id, tabForKind(call.waiting) ?? 'terminal');
    // A page still loaded would show where it was, not the session that asks.
    await layer.close().catch(() => null);
    page = { origin: call.line.origin, path };
    if (!(await float(call))) return;
    minimized = true;
    draw();
  }

  async function minimize(call: PhoneCall): Promise<void> {
    // Couldn't show the page: the compact bar, as without the layer.
    if (layer && call.view.phase === 'live') await float(call);
    if (!up(call)) return;
    minimized = true;
    draw();
  }

  async function expand(): Promise<void> {
    await sink();
    minimized = false;
    draw();
  }

  const talking = onScreen;

  return {
    start,
    actions: {
      openCallAdd: () => adds.open(),
      removeCallItem: adds.remove,
      fixCallLine: adds.fixLine,
      editCallRow: rowActions.edit,
      moveCallRow: rowActions.move,
      removeCallRow: rowActions.remove,
      sendCallRows: rowActions.send,
      endCall,
      switchCall: (key) => {
        const call = calls.find((c) => c.key === key);
        if (call && isOpen(call)) goTo(call);
      },
      handleCall: (key) => void handleCall(key),
      toggleMute: () => {
        const call = talking();
        if (!call) return;
        call.audio?.setMuted(!call.view.muted);
        patch(call, { muted: !call.view.muted });
      },
      retryMic: () => {
        micSilent = false;
        draw();
        void host.nativeAudio?.retry().catch(() => false).then((ok) => {
          if (ok) return;
          micSilent = calls.some(isOpen);
          draw();
        });
      },
      togglePause: () => {
        const call = talking();
        if (!call) return;
        if (call.view.paused) {
          goTo(call);
          return;
        }
        pauseHere(call);
        void tellPause(call, true);
      },
      toggleMinimize: () => {
        const call = current();
        if (!call || !isOpen(call)) return;
        if (minimized) void expand();
        else void minimize(call);
      },
      retryCall: () => {
        const call = current();
        const mac = call ? host.macs().find((m) => m.id === call.mac.id) : undefined;
        if (!call || !mac) return;
        drop(call);
        void start(mac, call.view.back, call.view.session);
      },
    },
    dispose: () => {
      for (const call of calls) drop(call);
      void sink();
      currentKey = null;
    },
  };
}
