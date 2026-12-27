// lineHealth.ts — is a call's line to Google still there, and what did it not get? (Dec 27 2026)
//
// A Mac whose internet drops for a moment keeps an open-looking socket: nothing closes, nothing arrives, and a call said
// "Live" for minutes while nobody heard it. So the line is pinged. Google answers each ping with its own payload
// (checked against the real endpoint, Dec 27 2026), and a WebSocket keeps order, so an answered ping also proves that
// everything sent before it arrived. What no answered ping covers is sent again on the next line, except speech Google
// has already acted on (acted()): said twice, it could run a request twice.
//
// It is also the speech's outbox: geminiLive.ts puts every chunk in and takes them out as the socket has room, so a slow
// uplink never hides a ping behind half a minute of audio. A chunk keeps the time it was said, however often it is sent.

/** How often the line is pinged. */
export const LINE_PING_MS = 5_000;
/** This many pings unanswered, with nothing else heard either: the line is dead (10–15 s after it died). */
export const DEAD_AFTER_PINGS = 2;
/** What is kept for the next line; older speech is dropped. */
export const KEPT_SPEECH_MS = 30_000;
/** …and never more than this (30 s is ~1.3 MB of base64): a device can't grow it. */
export const KEPT_BYTES = 2 * 1024 * 1024;
/** What one kept chunk costs besides its audio, so a flood of tiny ones is bounded too. */
const ENTRY_BYTES = 128;
/** Refusals of one handle ("already connected", or a reason not known here) before a new line is opened instead. */
export const REFUSED_TRIES = 3;

/** The person's audio, or words for the voice (`T` is geminiLive's held note). `seq` 0: not on this line yet. */
type Entry<T> = { seq: number; at: number } & ({ audio: string } | { words: T });

export interface LineHealth<T> {
  /** Speech to send, now or when the line is back. */
  audio(base64: string): void;
  /** The next chunk to put on the line, oldest first; null when there is none. */
  nextAudio(): string | null;
  /** Words just put on the line. */
  words(words: T): void;
  /** Time for a ping: its payload, or null when the line has stopped answering. */
  ping(): string | null;
  /** A ping came back. */
  pong(payload: string): void;
  /** Anything arrived from Google. */
  heard(): void;
  /** Google acted on the speech sent so far (a request, or the voice's answer): it is never sent again. */
  acted(): void;
  /** Everything sent so far is known to have arrived. */
  settled(): boolean;
  /** A ping is out and nothing has been heard since: the line may be dead already. */
  doubtful(): boolean;
  /** This call's line has answered a ping, so its silence means something. */
  answersPings(): boolean;
  /** The line is gone: the words it may not have got. Speech it may not have got waits for the next line. */
  lost(): T[];
  clear(): void;
}

export function createLineHealth<T>(now: () => number = Date.now): LineHealth<T> {
  let entries: Array<Entry<T>> = [];
  let bytes = 0;
  let seq = 0;
  let unanswered = 0;
  let answers = false;

  const cost = (e: Entry<T>): number => ('audio' in e ? e.audio.length + ENTRY_BYTES : ENTRY_BYTES);
  const keep = (want: (e: Entry<T>) => boolean): void => {
    entries = entries.filter(want);
    bytes = entries.reduce((sum, e) => sum + cost(e), 0);
  };

  function add(entry: Entry<T>): void {
    // Oldest first: past the time or the size limit, the oldest goes.
    const next = [...entries, entry];
    let total = bytes + cost(entry);
    let from = 0;
    while (from < next.length - 1 && (now() - next[from].at > KEPT_SPEECH_MS || total > KEPT_BYTES)) {
      total -= cost(next[from]);
      from += 1;
    }
    entries = next.slice(from);
    bytes = total;
  }

  return {
    audio: (base64) => add({ seq: 0, at: now(), audio: base64 }),
    nextAudio() {
      const i = entries.findIndex((e) => 'audio' in e && e.seq === 0 && now() - e.at <= KEPT_SPEECH_MS);
      if (i < 0) return null;
      const found = entries[i];
      seq += 1;
      entries = entries.map((e, n) => (n === i ? { ...e, seq } : e));
      return 'audio' in found ? found.audio : null;
    },
    words: (words) => add({ seq: (seq += 1), at: now(), words }),
    ping() {
      if (answers && unanswered >= DEAD_AFTER_PINGS) return null;
      unanswered += 1;
      return String(seq);
    },
    pong(payload) {
      answers = true;
      unanswered = 0;
      const upTo = Number(payload);
      if (Number.isFinite(upTo)) keep((e) => e.seq === 0 || e.seq > upTo);
    },
    heard() { unanswered = 0; },
    acted: () => keep((e) => 'words' in e || e.seq === 0),
    settled: () => entries.every((e) => e.seq === 0),
    doubtful: () => answers && unanswered > 0,
    answersPings: () => answers,
    lost() {
      unanswered = 0;
      // Never answered a ping: no telling what arrived, so nothing already sent is repeated. What was still waiting is.
      if (!answers) keep((e) => e.seq === 0);
      const words = entries.flatMap((e) => ('words' in e ? [e.words] : []));
      keep((e) => 'audio' in e);
      entries = entries.map((e) => ({ ...e, seq: 0 }));
      return words;
    },
    clear() {
      entries = [];
      bytes = 0;
      unanswered = 0;
    },
  };
}

/** Why Google refused a resumption handle: gone for good, still held by the line that died, or something else. */
export function refusalOf(reason: string): 'gone' | 'attached' | 'other' {
  if (/already connected/i.test(reason)) return 'attached';
  if (/not found|expired/i.test(reason)) return 'gone';
  return 'other';
}
