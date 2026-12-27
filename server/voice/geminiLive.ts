// geminiLive.ts — a voice call's line to Google's Gemini Live API (Dec 20 2026; replaced OpenAI's GPT-Live).
//
// Gemini Live is one WebSocket per call (BidiGenerateContent): audio in and out, the transcript, and function calls
// all travel on it. There is no WebRTC endpoint and no second "sideband" socket, so the Mac holds that one socket and
// relays the device's audio over its own (callAudioRelay.ts). The key never leaves this Mac.
//
// voiceCall.ts drives a call through the `Sideband` interface (liveApi.ts), whose events keep GPT-Live's names. This
// file translates both ways, so the call logic (turnGate, delegation, spoken commands, attachments) is unchanged:
//
//   Gemini → call                                        call → Gemini
//   serverContent.inputTranscription  → input delta      session.commentary.append  → toolResponse for that ask_aasc
//   serverContent.outputTranscription → output delta                                   call, else a held user-turn note
//   toolCall ask_aasc                 → delegation       session.thinking.append    → the status aasc_status answers
//   toolCall aasc_status              → answered here                                  (a `notice`: silent context)
//   socket closed for good            → onClose          session.close              → close
//
// Session resumption: each `sessionResumptionUpdate` handle is kept; a `goAway`, a dropped socket or one that stopped
// answering pings (lineHealth.ts, Dec 27 2026) reconnects with the newest one for up to RECONNECT_GIVE_UP_MS. A handle
// Google no longer takes gives way to a fresh line told what was said so far. What the dead line did not get (the
// person's last 30 s of speech, an answer) is sent on the new one, and the device is told while the line is down. Shapes: aistudio.google.com/api-reference/live and
// docs/live-api/capabilities (read Dec 20 2026).
//
// Status in context (Dec 24 2026): the first digest of a line that starts with no memory (the call's first, or a fresh
// line after a pause) also goes in as a silent note, because the voice often answers before it calls aasc_status
// ("I can't see that session"). Later digests only change what aasc_status answers: a note per change would be
// re-billed on every turn as context.
//
// Pause (Dec 24 2026): suspend() closes the socket (nothing is billed: Gemini bills tokens, and keepalives stop) and
// keeps the handle; resume() reconnects on it, or opens a fresh line seeded with the call's own words when the handle
// is too old or refused. The object the audio relay holds stays the same throughout.

import log from '../logger.js';
import { REFUSED_TRIES, createLineHealth, LINE_PING_MS, refusalOf } from './lineHealth.js';
import { LiveApiError, type LiveEvent, type Sideband } from './liveApi.js';
import { ASK_TOOL, errorFailure, GEMINI_LIVE_URL, INPUT_AUDIO_MIME, setupFailure, setupMessage, STATUS_TOOL } from './geminiSetup.js';

export { ASK_TOOL, GEMINI_LIVE_MODEL, GEMINI_LIVE_URL, INPUT_AUDIO_MIME, setupFailure, setupMessage, STATUS_TOOL } from './geminiSetup.js';

/** How long the socket may take to answer `setupComplete` before the call is given up. */
export const SETUP_TIMEOUT_MS = 15_000;

/** Waits before each reconnect after a drop or a goAway; the last one repeats until RECONNECT_GIVE_UP_MS. */
export const RECONNECT_DELAYS_MS = [500, 1_500, 3_000, 5_000];

/** The line has been down this long: the call ends. */
export const RECONNECT_GIVE_UP_MS = 120_000;

/** A line up for less than this did not really come back: the give-up clock keeps running. */
const LINE_STABLE_MS = 10_000;

/** A planned reconnect (goAway) takes about a second: the device is told only when the line stays down longer. */
export const DOWN_NOTICE_MS = 2_000;

/** Gemini closes a socket that hears nothing for 120 s: a muted or paused call says "no audio" this often. */
export const KEEPALIVE_MS = 60_000;

/**
 * How long after a suspend the newest resumption handle is still tried. Google: "resumption handle tokens are valid for
 * 2 hours after the last session's termination on `gemini-4-live` and earlier models" (gemini-live-1: the session is
 * evicted after 1 hour with no connected client), aistudio.google.com/docs/live-api/session-management, read Dec 24
 * 2026. Ten minutes are kept back for clock and network slack; swapping GEMINI_LIVE_MODEL to gemini-live-1 needs 50 min.
 */
export const HANDLE_VALID_MS = 2 * 60 * 60_000 - 10 * 60_000;

/** What aasc_status answers when no status can be built at all (never "No status yet": the voice would believe it). */
export const STATUS_UNAVAILABLE = 'AASC could not read the sessions just now. Ask AASC with ask_aasc instead of guessing.';

/** The longest base64 audio chunk passed on from a device (~1.5 s of 16 kHz PCM). */
export const AUDIO_CHUNK_MAX = 64 * 1024;
/** Speech waits in the outbox (lineHealth.ts) while this much is still on its way to Google (~0.7 s of audio), so a ping
 * is never stuck behind it on a slow uplink. */
export const LINE_BUFFER_MAX = 32 * 1024;
/** How soon a waiting chunk is tried again. */
const PUMP_MS = 50;

/** goAway: how long the old line may take to say what it got before the call moves to the next one. */
export const HANDOVER_MS = 1_500;

/** A resume with no network keeps trying this long before its last try (callManager.ts SWITCH_TIMEOUT_MS waits 35 s). */
export const RESUME_TRY_MS = 15_000;
/** …and is over by this time, its last try included, so it never outlives the switch that asked for it. */
export const RESUME_END_MS = 32_000;

/** The most one failed try adds to an outage: a Mac that slept did not spend that time trying. */
const TRY_COUNTS_MS = SETUP_TIMEOUT_MS + 5_000;

const OPEN = 1;

/** The part of a `ws` WebSocket used here (tests pass a fake). */
export interface LiveSocketLike {
  readonly readyState: number;
  /** Bytes queued and not yet sent (ws's own); absent counts as nothing queued. */
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number): void;
  /** A WebSocket ping (ws); Google answers it with the same payload. */
  ping?(data: string): void;
  /** Drops the socket without waiting for the other side (ws). */
  terminate?(): void;
  on(event: 'pong', listener: (data: Buffer | string) => void): unknown;
  on(event: 'open', listener: () => void): unknown;
  on(event: 'message', listener: (data: Buffer | string) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer | string) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type LiveConnect = (url: string) => LiveSocketLike;

export interface GeminiCallInput {
  apiKey: string;
  instructions: string;
  /** A Gemini prebuilt voice name (voiceSettings.ts). */
  voice: string;
  connect: LiveConnect;
  now?: () => number;
  /** Test seams. */
  reconnectDelaysMs?: readonly number[];
  setupTimeoutMs?: number;
  keepaliveMs?: number;
}

/** A call's Gemini line: the `Sideband` the call logic drives, plus the audio the relay carries. */
export interface GeminiCall extends Sideband {
  /** Base64 16 kHz PCM from the device; dropped before setup, while paused and after close; kept while reconnecting. */
  sendAudio(base64: string): void;
  /** Base64 24 kHz PCM for the device. */
  onAudio(listener: (base64: string) => void): () => void;
  /** The person spoke over the voice: the device drops what it has queued to play. */
  onInterrupted(listener: () => void): () => void;
  /** The line to Google went down (false) or is back (true): while down, nothing the person says is heard yet. */
  onLineState(listener: (up: boolean) => void): () => void;
}

/** A user-turn note (`turnComplete`) or silent context for the voice; `digest`: status or seed, replaced on a fresh line. */
interface Held { text: string; turnComplete: boolean; digest?: true }

const text = (data: Buffer | string): string => (typeof data === 'string' ? data : data.toString('utf8'));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function openGeminiCall(input: GeminiCallInput): GeminiCall {
  const now = input.now ?? Date.now;
  const reconnectDelays = input.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
  const url = `${GEMINI_LIVE_URL}?key=${encodeURIComponent(input.apiKey)}`;
  const startedAt = now();

  const events = new Set<(e: LiveEvent) => void>();
  const closes = new Set<() => void>();
  const audios = new Set<(b64: string) => void>();
  const interrupts = new Set<() => void>();
  const lineStates = new Set<(up: boolean) => void>();

  let socket: LiveSocketLike | null = null;
  /** The current socket has answered setupComplete. */
  let live = false;
  /** The call is over for good (closed by us, or reconnecting gave up). */
  let closed = false;
  let everLive = false;
  let handle: string | null = null;
  let reconnectTries = 0;
  /** When this outage began, kept across lines that came up and went at once; null before the first one. */
  let downSince: number | null = null;
  let upSince = 0;
  /** "Already connected" refusals of the current handle. */
  let refusedTries = 0;
  /** Why Google closed the socket this try opened; null: it never got that far (no network). */
  let refusedAs: ReturnType<typeof refusalOf> | null = null;
  /** The device was told the line is down. */
  let toldDown = false;
  let downTimer: ReturnType<typeof setTimeout> | undefined;
  /** What a fresh line is told of the call so far (setContextSource). */
  let contextSource: () => string = () => '';
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  /** goAway: waiting for this line to confirm what it got; nothing new goes on it. */
  let leaving: ReturnType<typeof setTimeout> | null = null;
  /** This line has answered a ping of its own. */
  let proved = false;
  /** How long the outage has lasted, counted in tries (TRY_COUNTS_MS), and when the last try failed. */
  let downMs = 0;
  let setupTimer: ReturnType<typeof setTimeout> | undefined;
  let lastClientAt = now();
  let speaking = false;
  /** The status digest aasc_status answers with (the call's latest `session.thinking.append`). */
  let status = '';
  /** Builds the digest at once (setStatusSource); preferred, being always current. */
  let statusSource: (() => string) | null = null;
  /** The current Gemini session has had a digest put into its context. */
  let seeded = false;
  /** suspend(): the socket is closed on purpose and nothing reconnects until resume(). */
  let suspended = false;
  let suspendedAt = 0;
  /** The handle the current socket was set up with (null: a fresh session with no memory). */
  let lineHandle: string | null = null;
  /** A resume() waiting for its line. */
  let resuming: {
    context: () => string;
    resolve: (how: 'resumed' | 'fresh') => void;
    reject: (err: Error) => void;
    /** A fresh line was already tried for this resume: one more failure ends the call. */
    freshTried: boolean;
    startedAt: number;
  } | null = null;
  /** ask_aasc calls on the current session waiting for their answer, id → name. */
  const asks = new Map<string, string>();
  /** User-turn notes and silent notices held while the voice speaks (a clientContent would cut it off). */
  let held: Held[] = [];
  const health = createLineHealth<Held>(now);
  let localIds = 0;

  let settle: (ok: boolean, err?: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    settle = (ok, err) => {
      settle = () => {};
      if (ok) resolve();
      else reject(err ?? new LiveApiError('upstream', 0, 'Gemini closed before the call started'));
    };
  });
  ready.catch(() => {}); // a caller that never awaits it must not see an unhandled rejection

  const keepalive = setInterval(() => {
    if (live && now() - lastClientAt >= (input.keepaliveMs ?? KEEPALIVE_MS)) raw({ realtimeInput: { audioStreamEnd: true } });
  }, Math.max(1_000, Math.floor((input.keepaliveMs ?? KEEPALIVE_MS) / 2)));
  (keepalive as { unref?: () => void }).unref?.();

  const pinger = setInterval(() => {
    const s = socket;
    if (!s?.ping || !live || leaving || s.readyState !== OPEN) return;
    const payload = health.ping();
    if (payload !== null) { s.ping(payload); return; }
    log.warn('voice', 'The Gemini line stopped answering');
    lose(true);
  }, LINE_PING_MS);
  (pinger as { unref?: () => void }).unref?.();

  function tellLine(up: boolean): void {
    clearTimeout(downTimer);
    if (toldDown === !up) return;
    toldDown = !up;
    for (const l of [...lineStates]) l(up);
  }

  function raw(message: Record<string, unknown>): void {
    const s = socket;
    if (!s || !live || s.readyState !== OPEN) return;
    lastClientAt = now();
    s.send(JSON.stringify(message));
  }

  function emit(event: LiveEvent): void {
    for (const l of [...events]) {
      try {
        l(event);
      } catch (err) {
        log.error('voice', `Gemini listener failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  function offsetMs(): number {
    return Math.max(0, now() - startedAt);
  }

  function sendHeld(): void {
    if (speaking || !live || leaving) return;
    const out = held;
    held = [];
    for (const h of out) sendTurn(h);
  }

  function sendTurn(h: Held): void {
    health.words(h);
    raw({ clientContent: { turns: [{ role: 'user', parts: [{ text: h.text }] }], turnComplete: h.turnComplete } });
  }

  /** On a line that just opened: silent context, then the speech the last line did not get, then what AASC has to say. */
  function catchUp(): void {
    const spoken = held.filter((h) => h.turnComplete);
    held = held.filter((h) => !h.turnComplete);
    sendHeld();
    pump();
    held = spoken;
    sendHeld();
  }

  /** Puts waiting speech on the line while it has room, and comes back for the rest. */
  function pump(): void {
    clearTimeout(pumpTimer);
    if (!live || leaving || socket?.readyState !== OPEN) return;
    while ((socket?.bufferedAmount ?? 0) <= LINE_BUFFER_MAX) {
      const data = health.nextAudio();
      if (data === null) return;
      raw({ realtimeInput: { audio: { mimeType: INPUT_AUDIO_MIME, data } } });
    }
    pumpTimer = setTimeout(pump, PUMP_MS);
  }

  /** Google asked the call to move: first learn what this line got, so nothing it heard is said to the next one again. */
  function handOver(): void {
    const s = socket;
    if (leaving || !live) return;
    if (!s?.ping || health.settled()) { lose(); return; }
    clearTimeout(pumpTimer);
    leaving = setTimeout(() => lose(), HANDOVER_MS);
    const payload = health.ping();
    if (payload === null) lose(true);
    else s.ping(payload);
  }

  const noteOf = (content: string): Held => (
    { text: `[AASC update. Say this to the user now, in your own words, adding nothing: ${content}]`, turnComplete: true });

  /** Something AASC tells the voice to say, outside an answer (a finished session, a setting change). */
  function note(content: string): void {
    held.push(noteOf(content));
    sendHeld();
  }

  /** Silent context for the voice: no turn of its own. */
  function context(content: string): void {
    if (!content) return;
    held.push({ text: `[AASC context, no reply needed: ${content}]`, turnComplete: false });
    sendHeld();
  }

  /** The status now: built at once when the call gave a source, else the latest digest; '' when there is none. */
  function currentStatus(): string {
    if (statusSource) {
      try {
        const built = statusSource();
        if (built) return built;
      } catch (err) {
        log.warn('voice', `Building the call's status failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return status;
  }

  /** A digest arrived: aasc_status answers it; a session with no digest in its context also gets it, once. */
  function onDigest(content: string): void {
    status = content;
    if (seeded || !content) return;
    seeded = true;
    held.push({ text: `[AASC context, no reply needed: ${content}]`, turnComplete: false, digest: true });
    sendHeld();
  }

  function onToolCall(call: Record<string, unknown>): void {
    const calls = Array.isArray(call.functionCalls) ? call.functionCalls : [];
    // Asked for out of what the person said so far: sending that speech again could run it twice.
    health.acted();
    for (const c of calls) {
      if (!isObj(c) || typeof c.name !== 'string') continue;
      const id = typeof c.id === 'string' && c.id ? c.id : `local_${(localIds += 1)}`;
      if (c.name === STATUS_TOOL) {
        raw({ toolResponse: { functionResponses: [{ id, name: STATUS_TOOL, response: { result: currentStatus() || STATUS_UNAVAILABLE } }] } });
      } else if (c.name === ASK_TOOL) {
        asks.set(id, ASK_TOOL);
        emit({ type: 'session.delegation.created', delegation: { id, target: 'client' }, offset_ms: offsetMs() });
      } else {
        raw({ toolResponse: { functionResponses: [{ id, name: c.name, response: { error: 'No such function.' } }] } });
      }
    }
  }

  function onServerContent(sc: Record<string, unknown>): void {
    const tr = (v: unknown): string | null => (isObj(v) && typeof v.text === 'string' && v.text ? v.text : null);
    const heard = tr(sc.inputTranscription);
    if (heard !== null) {
      const at = offsetMs();
      emit({ type: 'session.input_transcript.delta', delta: heard, start_ms: at, end_ms: at });
    }
    const said = tr(sc.outputTranscription);
    if (said !== null) {
      const at = offsetMs();
      emit({ type: 'session.output_transcript.delta', delta: said, start_ms: at, end_ms: at });
    }
    const turn = sc.modelTurn;
    if (isObj(turn) && Array.isArray(turn.parts)) {
      for (const p of turn.parts) {
        const data = isObj(p) && isObj(p.inlineData) ? p.inlineData.data : null;
        if (typeof data === 'string' && data) {
          if (!speaking) health.acted();
          speaking = true;
          for (const l of [...audios]) l(data);
        }
      }
    }
    if (sc.interrupted === true) {
      for (const l of [...interrupts]) l();
    }
    if (sc.turnComplete === true || sc.interrupted === true) {
      speaking = false;
      sendHeld();
    }
  }

  function onMessage(data: Buffer | string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(text(data));
    } catch {
      return;
    }
    if (!isObj(msg)) return;
    if ('setupComplete' in msg) {
      clearTimeout(setupTimer);
      live = true;
      const reopened = everLive;
      everLive = true;
      upSince = now();
      proved = false;
      lastClientAt = now();
      settle(true);
      if (lineHandle === null && (reopened || resuming)) seedFresh(resuming?.context ?? contextSource);
      if (downSince !== null && !resuming) log.info('voice', lineHandle === null ? 'Gemini line back (a new one)' : 'Gemini line back');
      const done = resuming;
      resuming = null;
      done?.resolve(lineHandle === null ? 'fresh' : 'resumed');
      catchUp();
      tellLine(true);
      return;
    }
    if (isObj(msg.serverContent)) onServerContent(msg.serverContent);
    if (isObj(msg.toolCall)) onToolCall(msg.toolCall);
    if (isObj(msg.toolCallCancellation) && Array.isArray(msg.toolCallCancellation.ids)) {
      // The voice was interrupted: the work goes on, and its answer is said as a note instead (see send()).
      for (const id of msg.toolCallCancellation.ids) if (typeof id === 'string') asks.delete(id);
    }
    if (isObj(msg.sessionResumptionUpdate)) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable === true && typeof u.newHandle === 'string' && u.newHandle) handle = u.newHandle;
    }
    if (isObj(msg.goAway)) {
      log.info('voice', 'Gemini asked the call to reconnect (goAway)');
      handOver();
    }
  }

  /**
   * A fresh session (after a pause, or a handle Google no longer takes) knows nothing: the call's own recent words, then the latest status, go in first as
   * silent context (ahead of anything held meanwhile).
   */
  function seedFresh(callContext: () => string): void {
    let earlier = '';
    try { earlier = callContext(); } catch { /* the transcript is only a help */ }
    const digest = currentStatus();
    seeded = digest !== '';
    const seed = [earlier, digest].filter(Boolean).map((t) => ({ text: `[AASC context, no reply needed: ${t}]`, turnComplete: false, digest: true as const }));
    // A digest held while suspended is replaced by the newest one above: the status goes in exactly once.
    held = [...seed, ...held.filter((h) => h.digest !== true)];
  }

  function finish(): void {
    if (closed) return;
    closed = true;
    live = false;
    suspended = false;
    clearTimeout(reconnectTimer);
    clearTimeout(setupTimer);
    clearInterval(keepalive);
    clearInterval(pinger);
    clearTimeout(downTimer);
    clearTimeout(pumpTimer);
    if (leaving) clearTimeout(leaving);
    leaving = null;
    health.clear();
    held = [];
    asks.clear();
    const waiting = resuming;
    resuming = null;
    waiting?.reject(new LiveApiError('upstream', 0, 'Gemini did not take the call back'));
    for (const l of [...closes]) l();
  }

  /**
   * A resume's line did not open. With no network it keeps trying, handle and all, for RESUME_TRY_MS; so does a handle a
   * dead line still holds, for REFUSED_TRIES. Then, as for a refused or stale handle, ONE fresh try per resume, over by
   * RESUME_END_MS; when that fails too (or the resume began fresh), the resume rejects and the call ends. Counted per resume, never from lineHandle: a connect()
   * that throws never sets it, which once retried forever (review, Dec 24 2026).
   */
  function loseWhileResuming(): void {
    const r = resuming;
    const again = handle !== null || (r !== null && r.freshTried && refusedAs === null);
    if (r && again && refusedAs !== 'gone' && refusedAs !== 'other' && refusedTries < REFUSED_TRIES && now() - r.startedAt < RESUME_TRY_MS) {
      const delay = reconnectDelays[Math.min(reconnectTries, reconnectDelays.length - 1)] ?? 0;
      reconnectTries += 1;
      reconnectTimer = setTimeout(connect, delay);
      return;
    }
    if (r && !r.freshTried) {
      resuming = { ...r, freshTried: true };
      handle = null;
      reconnectTimer = setTimeout(connect, reconnectDelays[0] ?? 0);
      return;
    }
    finish();
  }

  /**
   * The current socket is gone (dropped, timed out, told to go, or `dead`: it stopped answering): reconnect with the
   * newest handle, or a fresh line without one, until the line has been down for RECONNECT_GIVE_UP_MS.
   */
  function lose(dead = false): void {
    if (closed || suspended) return;
    const old = socket;
    const wasUp = live;
    socket = null;
    live = false;
    speaking = false;
    clearTimeout(setupTimer);
    clearTimeout(pumpTimer);
    if (leaving) clearTimeout(leaving);
    leaving = null;
    // Calls of the old session can't be answered on the new one: their answers become notes.
    asks.clear();
    held = [...health.lost(), ...held];
    // A dead line never answers the closing handshake either.
    try { if (dead && old?.terminate) old.terminate(); else old?.close(1000); } catch { /* already gone */ }
    if (resuming) {
      loseWhileResuming();
      return;
    }
    if (!everLive) {
      finish();
      return;
    }
    const at = now();
    // Back for good: up a while, and it answered a ping of its own (one that never answers any is judged by time alone).
    const recovered = wasUp && at - upSince >= LINE_STABLE_MS && (proved || !health.answersPings());
    if (downSince === null || recovered) {
      downMs = 0;
      reconnectTries = 0;
      refusedTries = 0;
    } else {
      downMs += Math.min(at - downSince, TRY_COUNTS_MS);
    }
    downSince = at;
    if (downMs >= RECONNECT_GIVE_UP_MS) {
      log.warn('voice', 'The Gemini line did not come back; ending the call');
      finish();
      return;
    }
    if (dead) tellLine(false);
    else if (wasUp) {
      clearTimeout(downTimer);
      downTimer = setTimeout(() => tellLine(false), DOWN_NOTICE_MS);
    }
    const delay = reconnectDelays[Math.min(reconnectTries, reconnectDelays.length - 1)] ?? 0;
    reconnectTries += 1;
    log.warn('voice', `Gemini line lost; reconnecting (try ${reconnectTries})`);
    reconnectTimer = setTimeout(connect, delay);
  }

  /** Google refused the handle a reconnect came with: drop one that is gone, or refused too often. */
  function onRefused(reason: string): void {
    const why = refusalOf(reason);
    refusedAs = why;
    if (why !== 'gone') refusedTries += 1;
    // A resume counts its own tries and drops the handle itself (loseWhileResuming).
    if (resuming) return;
    if (why === 'gone' || refusedTries >= REFUSED_TRIES) {
      handle = null;
      refusedTries = 0;
    }
  }

  /** How long one try of a resume may take (a try with the handle leaves time for the fresh one after it). */
  function resumeLeft(): number {
    if (!resuming) return Infinity;
    return Math.max(1_000, resuming.startedAt + (resuming.freshTried ? RESUME_END_MS : RESUME_TRY_MS) - now());
  }

  function connect(): void {
    if (closed) return;
    let s: LiveSocketLike;
    lineHandle = handle;
    refusedAs = null;
    try {
      s = input.connect(url);
    } catch (err) {
      settle(false, new LiveApiError('network', 0, `Could not reach Gemini: ${err instanceof Error ? err.message : String(err)}`));
      lose();
      return;
    }
    socket = s;
    setupTimer = setTimeout(() => {
      if (socket !== s || live) return;
      settle(false, new LiveApiError('upstream', 0, 'Gemini did not answer the call setup'));
      lose();
    }, Math.min(input.setupTimeoutMs ?? SETUP_TIMEOUT_MS, resumeLeft()));
    s.on('open', () => {
      if (socket !== s) return;
      s.send(JSON.stringify(setupMessage({ instructions: input.instructions, voice: input.voice, handle: lineHandle })));
    });
    s.on('message', (data) => {
      if (socket !== s) return;
      health.heard();
      onMessage(data);
    });
    s.on('pong', (data) => {
      if (socket !== s) return;
      health.pong(text(data));
      proved = true;
      if (leaving && health.settled()) lose();
    });
    s.on('error', (err) => {
      if (socket !== s) return;
      // Never log the URL: it carries the key.
      log.warn('voice', `Gemini socket error: ${err.message.split(input.apiKey).join('***').slice(0, 200)}`);
      if (!live) settle(false, new LiveApiError(errorFailure(err), 0, err.message.split(input.apiKey).join('***').slice(0, 300)));
    });
    s.on('close', (code, reason) => {
      if (socket !== s) return;
      const why = text(reason).split(input.apiKey).join('***').slice(0, 300);
      if (!everLive) {
        settle(false, new LiveApiError(setupFailure(code, why), code, why || `Gemini closed the socket (${code})`));
      } else if (code !== 1000) {
        log.warn('voice', `Gemini closed the call socket (${code}${why ? `: ${why}` : ''})`);
      }
      // 1006: the network dropped it, Google said nothing.
      if (everLive && !live && code !== 1006) onRefused(why);
      lose();
    });
  }

  connect();

  return {
    ready,
    send(event) {
      if (closed) return;
      switch (event.type) {
        case 'session.commentary.append': {
          const content = typeof event.content === 'string' ? event.content : '';
          if (!content) return;
          const id = typeof event.delegation_id === 'string' ? event.delegation_id : null;
          // Nothing to say: the call was joined with another, or dropped (voiceCall.ts, Dec 27 2026).
          if (event.silent === true) {
            if (id !== null && asks.delete(id)) raw({ toolResponse: { functionResponses: [{ id, name: ASK_TOOL, response: { result: content }, scheduling: 'SILENT' }] } });
            return;
          }
          if (id !== null && asks.has(id) && !leaving) {
            asks.delete(id);
            // Said again as a note if this line turns out to be dead.
            health.words(noteOf(content));
            raw({ toolResponse: { functionResponses: [{ id, name: ASK_TOOL, response: { result: content }, scheduling: 'WHEN_IDLE' }] } });
          } else {
            note(content);
          }
          return;
        }
        case 'session.thinking.append': {
          const content = typeof event.content === 'string' ? event.content : '';
          // A notice is silent context (something added on the call screen); anything else is the status digest.
          if (event.notice === true) context(content);
          else onDigest(content);
          return;
        }
        case 'session.close':
          try { socket?.close(1000); } catch { /* already gone */ }
          finish();
          return;
        default:
      }
    },
    suspend() {
      if (closed || suspended) return;
      suspended = true;
      suspendedAt = now();
      const old = socket;
      socket = null;
      live = false;
      speaking = false;
      clearTimeout(reconnectTimer);
      clearTimeout(setupTimer);
      // A pause during an outage starts clean: nothing said before it is sent after it, and the screen says Paused.
      // An answer put on a line that may be dead already is said after the pause instead.
      if (health.doubtful()) held = [...health.lost(), ...held];
      health.clear();
      clearTimeout(pumpTimer);
      if (leaving) clearTimeout(leaving);
      leaving = null;
      downSince = null;
      tellLine(true);
      // Their answers become notes on whichever line comes back.
      asks.clear();
      try { old?.close(1000); } catch { /* already gone */ }
    },
    resume(callContext) {
      if (closed) return Promise.reject(new LiveApiError('upstream', 0, 'The call is over'));
      // A second resume while the first is still connecting waits for the same line.
      if (resuming) {
        const first = resuming;
        return new Promise<'resumed' | 'fresh'>((resolve, reject) => {
          resuming = {
            ...first,
            resolve: (how) => { first.resolve(how); resolve(how); },
            reject: (err) => { first.reject(err); reject(err); },
          };
        });
      }
      if (!suspended) return Promise.resolve('resumed' as const);
      suspended = false;
      reconnectTries = 0;
      refusedTries = 0;
      if (handle !== null && now() - suspendedAt >= HANDLE_VALID_MS) handle = null;
      return new Promise<'resumed' | 'fresh'>((resolve, reject) => {
        resuming = { context: callContext, resolve, reject, freshTried: handle === null, startedAt: now() };
        connect();
      });
    },
    setStatusSource(build) {
      statusSource = build;
    },
    setContextSource(build) {
      contextSource = build;
    },
    onLineState(listener) {
      lineStates.add(listener);
      // A device that joins during an outage hears of it too.
      if (toldDown) listener(false);
      return () => lineStates.delete(listener);
    },
    onEvent(listener) {
      events.add(listener);
      return () => events.delete(listener);
    },
    onClose(listener) {
      closes.add(listener);
      return () => closes.delete(listener);
    },
    close() {
      try { socket?.close(1000); } catch { /* already gone */ }
      finish();
    },
    sendAudio(base64) {
      if (closed || !base64 || base64.length > AUDIO_CHUNK_MAX) return;
      // Paused, or not up yet: dropped. Reconnecting: kept for the line that comes back.
      if (!live && (!everLive || suspended || resuming)) return;
      health.audio(base64);
      pump();
    },
    onAudio(listener) {
      audios.add(listener);
      return () => audios.delete(listener);
    },
    onInterrupted(listener) {
      interrupts.add(listener);
      return () => interrupts.delete(listener);
    },
  };
}
