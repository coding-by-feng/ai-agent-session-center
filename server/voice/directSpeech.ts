// directSpeech.ts — what the person says on a call to one session, handed over whole (Dec 27 2026).
//
// The voice asks for a hand-over as soon as it thinks a request is there, often in the middle of a sentence, and sometimes
// before the words themselves have been transcribed. So the words wait until the person has been quiet for a moment,
// every word goes over once (by its place in the transcript, never by the clock), and a request that came before its
// words waits for them.

import type { TranscriptLine } from './transcriptLog.js';
import { voiceCommand, type VoiceCommand } from './voiceCommand.js';

/** Just past the transcript's own turn pause (transcriptLog.ts PAUSE_MS), so what comes next starts a line of its own. */
export const DIRECT_QUIET_MS = 2_600;
/** …but never longer than this after the voice asked: a noisy room is not a sentence. */
export const DIRECT_WAIT_MAX_MS = 60_000;
/** How long a request waits for its words when none have been transcribed yet. */
export const LATE_TRANSCRIPT_MS = 5_000;
const LATE_POLL_MS = 250;

export interface DirectSpeechDeps {
  lines(): readonly TranscriptLine[];
  now(): number;
  /** How long the transcript gets to settle after a request. */
  settleMs: number;
  /** False when the caller has asked too often; the words then stay for the next request. */
  mayAsk(): boolean;
  /** The words, one line of the transcript per line. */
  ask(delegationId: string, request: string): void;
  command(delegationId: string, command: VoiceCommand): void;
  /** Closes a request that needs no answer of its own. */
  silent(delegationId: string, why: string): void;
  tell(delegationId: string, said: string): void;
}

export interface DirectSpeech {
  requested(delegationId: string): void;
  /** The person said something. */
  heard(): void;
  stop(): void;
}

export function createDirectSpeech(deps: DirectSpeechDeps): DirectSpeech {
  let ids: readonly string[] = [];
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heardAt = -Infinity;
  /** How much of the transcript has been handed over: its last line, and how many characters of it. */
  let handed = { seq: -1, chars: 0 };

  const mine = (): TranscriptLine[] => deps.lines().filter((l) => l.role === 'user');
  const newWords = (): string[] => mine()
    .filter((l) => l.seq >= handed.seq)
    .map((l) => (l.seq === handed.seq ? l.text.slice(handed.chars) : l.text).trim())
    .filter(Boolean);

  const later = (ms: number): void => {
    clearTimeout(timer);
    timer = setTimeout(handOver, ms);
  };

  function handOver(): void {
    if (ids.length === 0) return;
    const said = newWords();
    if (said.length === 0 && deps.now() - since < LATE_TRANSCRIPT_MS) {
      later(LATE_POLL_MS);
      return;
    }
    const commands = said.map(voiceCommand);
    const command = commands[commands.length - 1] ?? null;
    // "End the call" by itself is never held back, nor typed into a session.
    const onlyCommand = command !== null && commands.every((c) => c !== null);
    const quietIn = heardAt + DIRECT_QUIET_MS - deps.now();
    if (!onlyCommand && quietIn > 0 && deps.now() - since < DIRECT_WAIT_MAX_MS) {
      later(quietIn);
      return;
    }
    const id = ids[ids.length - 1];
    for (const joined of ids.slice(0, -1)) deps.silent(joined, 'Joined with what the user said next; one answer follows.');
    ids = [];
    const request = said.filter((_, i) => commands[i] === null).join('\n');
    if (request !== '' && !deps.mayAsk()) {
      deps.tell(id, 'That is a lot of requests in one minute. Wait a moment and ask me again: I still have what you said.');
      return;
    }
    const first = handed.seq < 0;
    const last = mine().at(-1);
    if (last) handed = { seq: last.seq, chars: last.text.length };
    if (command !== null && onlyCommand) deps.command(id, command);
    else if (request !== '') deps.ask(id, request);
    // Asked twice about the same words: they went over once already.
    else if (!first) deps.silent(id, 'Nothing new was said since the last request; its answer still follows.');
    else deps.tell(id, 'I did not catch that. Say it again?');
  }

  return {
    requested(delegationId) {
      if (ids.length === 0) since = deps.now();
      ids = [...ids, delegationId];
      later(deps.settleMs);
    },
    heard() { heardAt = deps.now(); },
    stop() {
      clearTimeout(timer);
      ids = [];
    },
  };
}
