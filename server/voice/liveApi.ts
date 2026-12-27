// liveApi.ts — what every live voice line shares: the `Sideband` a call is driven through (voiceCall.ts), its event
// shape, and the error a refused setup throws.
//
// Calls ran on OpenAI's GPT-Live (WebRTC + a sideband socket) until Dec 20 2026 and now run on Gemini Live
// (geminiLive.ts), which implements the same `Sideband` and translates its own messages to these GPT-Live event names
// so the call logic did not change. Dictation (dictation.ts) still uses OpenAI and the two helpers at the bottom.

/** Why a live line or an OpenAI request was refused. */
export type LiveFailure = 'key' | 'access' | 'rate' | 'bad_request' | 'upstream' | 'network';

export class LiveApiError extends Error {
  constructor(readonly reason: LiveFailure, readonly status: number, message: string) {
    super(message);
    this.name = 'LiveApiError';
  }
}

/** One event on a call's line, sent or received (GPT-Live's names; see geminiLive.ts for the translation). */
export type LiveEvent = { type: string; [key: string]: unknown };

export interface Sideband {
  /** Settles when the line is up; rejects when it closes first. */
  readonly ready: Promise<void>;
  /** Sends now, or once the line is up. Dropped after close. */
  send(event: LiveEvent): void;
  onEvent(listener: (event: LiveEvent) => void): () => void;
  /** Told once, when the line closes for good. */
  onClose(listener: () => void): () => void;
  close(): void;
  /**
   * Pause (Dec 24 2026): drops the line to Google so nothing is billed, keeping what resumes it. Not a close: onClose
   * is not told. A line without it can't pause (the call then only holds its updates).
   */
  suspend?(): void;
  /**
   * Opens the line again after suspend(): on the newest resumption handle ('resumed', the voice remembers the call),
   * or a fresh session ('fresh') seeded silently with `freshContext()`. Rejects, and closes for good, when neither opens.
   */
  resume?(freshContext: () => string): Promise<'resumed' | 'fresh'>;
  /** How the line builds the status digest at once when it is asked before one arrived (aasc_status). */
  setStatusSource?(build: () => string): void;
  /** What a fresh line opened mid-call is told of the call so far (Dec 27 2026). */
  setContextSource?(build: () => string): void;
}

/** An OpenAI HTTP status as a failure (dictation.ts). */
export function failureOf(status: number): LiveFailure {
  if (status === 401) return 'key';
  if (status === 403) return 'access';
  if (status === 429) return 'rate';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'upstream';
}

/** OpenAI's own error message, short and with the key taken out (dictation.ts). */
export async function upstreamMessage(res: Response, apiKey: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    const message = typeof body.error?.message === 'string' ? body.error.message : `HTTP ${res.status}`;
    return message.split(apiKey).join('***').slice(0, 300);
  } catch {
    return `HTTP ${res.status}`;
  }
}
