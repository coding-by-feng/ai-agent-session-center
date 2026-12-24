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
// Session resumption: each `sessionResumptionUpdate` handle is kept; a `goAway` or a dropped socket reconnects with
// the newest one (RECONNECT_DELAYS_MS), invisibly to the call. Shapes: aistudio.google.com/api-reference/live and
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
import { LiveApiError, type LiveEvent, type LiveFailure, type Sideband } from './liveApi.js';

/** The Live model calls use: BidiGenerateContent only (Google recommends gemini-live-1 for new work; one-line swap). */
export const GEMINI_LIVE_MODEL = 'gemini-4-live';

export const GEMINI_LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** What the device sends: raw 16-bit little-endian mono PCM at 16 kHz. Gemini answers 24 kHz PCM. */
export const INPUT_AUDIO_MIME = 'audio/pcm;rate=16000';

/** The voice hands every AASC request to the Voice central (or the called session) through this function. */
export const ASK_TOOL = 'ask_aasc';
/** Answered at once on the Mac with the latest status digest, so "what's running?" needs no central. */
export const STATUS_TOOL = 'aasc_status';

/** How long the socket may take to answer `setupComplete` before the call is given up. */
export const SETUP_TIMEOUT_MS = 15_000;

/** Waits before each reconnect after a drop or a goAway; after the last one fails the call ends. */
export const RECONNECT_DELAYS_MS = [500, 1_500, 3_000];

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
/** Device audio is dropped while this much is still waiting to go to Google (~30 s of audio): a device can't grow it. */
export const LINE_BUFFER_MAX = 1024 * 1024;

const OPEN = 1;

/** The part of a `ws` WebSocket used here (tests pass a fake). */
export interface LiveSocketLike {
  readonly readyState: number;
  /** Bytes queued and not yet sent (ws's own); absent counts as nothing queued. */
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number): void;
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
  /** Base64 16 kHz PCM from the device; dropped before setup, while reconnecting and after close. */
  sendAudio(base64: string): void;
  /** Base64 24 kHz PCM for the device. */
  onAudio(listener: (base64: string) => void): () => void;
  /** The person spoke over the voice: the device drops what it has queued to play. */
  onInterrupted(listener: () => void): () => void;
}

const ASK_DECLARATION = {
  name: ASK_TOOL,
  description:
    'Pass the user\'s request to AASC, which acts on their AI coding sessions and answers. Use it for anything about their sessions, agents, projects, queue, agenda, notes, files, or research. The answer arrives later as this function\'s result: say it to the user then.',
  parameters: {
    type: 'OBJECT',
    properties: { request: { type: 'STRING', description: 'What the user asked, in their own words.' } },
    required: ['request'],
  },
  behavior: 'NON_BLOCKING',
};

const STATUS_DECLARATION = {
  name: STATUS_TOOL,
  description: 'The current state of the user\'s AI coding sessions in AASC (which are working, waiting, or need them). Instant; use it to answer a quick status question yourself.',
};

/** The first message on every socket: the model, the voice, the instructions, both tools and both transcripts. */
export function setupMessage(input: { instructions: string; voice: string; handle: string | null }): Record<string, unknown> {
  return {
    setup: {
      model: `models/${GEMINI_LIVE_MODEL}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice } } },
      },
      systemInstruction: { parts: [{ text: input.instructions }] },
      tools: [{ functionDeclarations: [ASK_DECLARATION, STATUS_DECLARATION] }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      sessionResumption: input.handle ? { handle: input.handle } : {},
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}

/** Why a socket that never reached `setupComplete` closed, from its close code and reason. */
export function setupFailure(code: number, reason: string): LiveFailure {
  const r = reason.toLowerCase();
  if (/api key|api_key|unauthenticated|permission_denied.*key/.test(r)) return 'key';
  if (code === 1008) return /quota|exhausted|rate/.test(r) ? 'rate' : 'access';
  if (code === 1007) return 'bad_request';
  if (code === 1011 && /quota|exhausted|429|rate/.test(r)) return 'rate';
  if (code === 1006) return 'network';
  return 'upstream';
}

/** A `ws` error before the socket opened: "Unexpected server response: 403" or a network failure. */
function errorFailure(err: Error): LiveFailure {
  const status = /Unexpected server response: (\d{3})/.exec(err.message)?.[1];
  if (status === '400') return 'key'; // Google answers a bad key on the upgrade with 400
  if (status === '401') return 'key';
  if (status === '403') return 'access';
  if (status === '429') return 'rate';
  if (status) return 'upstream';
  return 'network';
}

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

  let socket: LiveSocketLike | null = null;
  /** The current socket has answered setupComplete. */
  let live = false;
  /** The call is over for good (closed by us, or reconnecting gave up). */
  let closed = false;
  let everLive = false;
  let handle: string | null = null;
  let reconnectTries = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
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
  } | null = null;
  /** ask_aasc calls on the current session waiting for their answer, id → name. */
  const asks = new Map<string, string>();
  /** User-turn notes and silent notices held while the voice speaks (a clientContent would cut it off). */
  let held: Array<{ text: string; turnComplete: boolean; digest?: true }> = [];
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
    if (speaking || !live) return;
    const out = held;
    held = [];
    for (const h of out) raw({ clientContent: { turns: [{ role: 'user', parts: [{ text: h.text }] }], turnComplete: h.turnComplete } });
  }

  /** Something AASC tells the voice to say, outside an answer (a finished session, a setting change). */
  function note(content: string): void {
    held.push({ text: `[AASC update. Say this to the user now, in your own words, adding nothing: ${content}]`, turnComplete: true });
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
      everLive = true;
      reconnectTries = 0;
      lastClientAt = now();
      settle(true);
      if (lineHandle === null && resuming) seedFresh(resuming.context);
      const done = resuming;
      resuming = null;
      done?.resolve(lineHandle === null ? 'fresh' : 'resumed');
      sendHeld();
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
      lose();
    }
  }

  /**
   * A fresh session after a pause knows nothing: the call's own recent words, then the latest status, go in first as
   * silent context (ahead of anything held meanwhile).
   */
  function seedFresh(callContext: () => string): void {
    let earlier = '';
    try { earlier = callContext(); } catch { /* the transcript is only a help */ }
    const digest = currentStatus();
    seeded = digest !== '';
    const seed = [earlier, digest].filter(Boolean).map((t) => ({ text: `[AASC context, no reply needed: ${t}]`, turnComplete: false }));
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
    held = [];
    asks.clear();
    const waiting = resuming;
    resuming = null;
    waiting?.reject(new LiveApiError('upstream', 0, 'Gemini did not take the call back'));
    for (const l of [...closes]) l();
  }

  /**
   * A resume's line did not open: a refused or stale handle gets ONE fresh try per resume; when that fails too (or the
   * resume began fresh), the resume rejects and the call ends. Counted per resume, never from lineHandle: a connect()
   * that throws never sets it, which once retried forever (review, Dec 24 2026).
   */
  function loseWhileResuming(): void {
    const r = resuming;
    if (r && !r.freshTried) {
      resuming = { ...r, freshTried: true };
      handle = null;
      reconnectTimer = setTimeout(connect, reconnectDelays[0] ?? 0);
      return;
    }
    finish();
  }

  /** The current socket is gone (dropped, timed out, or told to go): reconnect with the newest handle, or end. */
  function lose(): void {
    if (closed || suspended) return;
    const old = socket;
    socket = null;
    live = false;
    speaking = false;
    clearTimeout(setupTimer);
    // Calls of the old session can't be answered on the new one: their answers become notes.
    asks.clear();
    try { old?.close(1000); } catch { /* already gone */ }
    if (resuming) {
      loseWhileResuming();
      return;
    }
    if (!everLive || handle === null || reconnectTries >= reconnectDelays.length) {
      finish();
      return;
    }
    const delay = reconnectDelays[reconnectTries];
    reconnectTries += 1;
    log.warn('voice', `Gemini line lost; reconnecting (try ${reconnectTries})`);
    reconnectTimer = setTimeout(connect, delay);
  }

  function connect(): void {
    if (closed) return;
    let s: LiveSocketLike;
    lineHandle = handle;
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
    }, input.setupTimeoutMs ?? SETUP_TIMEOUT_MS);
    s.on('open', () => {
      if (socket !== s) return;
      s.send(JSON.stringify(setupMessage({ instructions: input.instructions, voice: input.voice, handle: lineHandle })));
    });
    s.on('message', (data) => {
      if (socket === s) onMessage(data);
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
          if (id !== null && asks.has(id)) {
            asks.delete(id);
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
      if (handle !== null && now() - suspendedAt >= HANDLE_VALID_MS) handle = null;
      return new Promise<'resumed' | 'fresh'>((resolve, reject) => {
        resuming = { context: callContext, resolve, reject, freshTried: handle === null };
        connect();
      });
    },
    setStatusSource(build) {
      statusSource = build;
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
      if (!live || closed || !base64 || base64.length > AUDIO_CHUNK_MAX) return;
      if ((socket?.bufferedAmount ?? 0) > LINE_BUFFER_MAX) return;
      raw({ realtimeInput: { audio: { mimeType: INPUT_AUDIO_MIME, data: base64 } } });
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
