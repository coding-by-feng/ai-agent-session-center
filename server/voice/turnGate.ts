// turnGate.ts — no spoken update over the person (Nov 22 2026).
//
// Everything the Mac makes the voice say goes out as `session.commentary.append`: the Voice central's answer to a
// question, and "X finished" / "X needs you". Sent the moment it was ready, it could cut into a sentence the person
// was still saying. The gate holds it while the person's turn goes on and lets it out once they have been quiet for
// QUIET_MS, judged from the input-transcript deltas (the only sign of speech the sideband gives).
//
//   heard(at)        the person said something (an input-transcript delta arrived)
//   push(update, at) an update is ready: back at once when the person is quiet, else held
//   due(at)          what may be said now: held answers first, in order, each for its own delegation, then one
//                    status line merged from every held change (each title once, its newest state), then held notes
//                    (a finished session's result, a confirmed setting), in order
//
// QUIET_MS is the transcript's own turn pause (transcriptLog.ts PAUSE_MS): a hesitation shorter than that stays
// one turn. Nothing held is ever dropped by time; only clear() (the call ended) drops it. Pure: the call owns the timer.
//
// Dec 24 2026: a status for an Urgent session (`urgent`, voiceCall.ts from the alert level) is said first, ahead of
// held answers; it still waits for the person to stop. take() hands everything held to a call being paused, and
// catchUpNote() turns what a paused call held into the one line said when it resumes.

import { PAUSE_MS } from './transcriptLog.js';

/** How long the person must be quiet before a held update is said. */
export const QUIET_MS = PAUSE_MS;

export type TurnUpdate =
  /** `command`: the voice confirming a spoken "pause the call" / "end the call"; moot once the call is paused. */
  | { kind: 'answer'; delegationId: string; content: string; command?: boolean }
  /** Something AASC tells without being asked: a finished session's result, a setting the CLI confirmed. */
  | { kind: 'note'; content: string }
  | { kind: 'status'; finished: readonly string[]; needsUser: readonly string[]; urgent?: boolean };

export interface SaidUpdate {
  delegationId: string | null;
  content: string;
}

export interface TurnGate {
  heard(at: number): void;
  push(update: TurnUpdate, at: number): SaidUpdate[];
  due(at: number): SaidUpdate[];
  /** When the held updates may next be due; null when nothing is held. */
  nextCheckAt(): number | null;
  pending(): number;
  /** Everything held, oldest first, and forgets it (a call being paused keeps it for its catch-up). */
  take(): TurnUpdate[];
  clear(): void;
}

/** The longest catch-up line (voiceText.ts SPEAKABLE_MAX: one spoken turn). */
export const CATCH_UP_MAX = 1_600;

const quoted = (titles: readonly string[]): string => titles.map((t) => `"${t}"`).join(', ');

/** '"a" has finished. "b" needs the user's answer.'; '' when there is nothing to say. */
function statusSentence(finished: readonly string[], needsUser: readonly string[]): string {
  const said: string[] = [];
  if (finished.length > 0) said.push(`${quoted(finished)} ${finished.length === 1 ? 'has' : 'have'} finished.`);
  if (needsUser.length > 0) said.push(`${quoted(needsUser)} ${needsUser.length === 1 ? 'needs' : 'need'} the user's answer.`);
  return said.join(' ');
}

/** The spoken status line ("AASC update: …"); '' when there is nothing to say. */
export function statusLine(finished: readonly string[], needsUser: readonly string[]): string {
  const sentence = statusSentence(finished, needsUser);
  return sentence ? `AASC update: ${sentence}` : '';
}

type StatusUpdate = Extract<TurnUpdate, { kind: 'status' }>;

/** Every held change as one sentence: each title once, its newest state; '' when there is none. */
function mergedSentence(statuses: readonly StatusUpdate[]): string {
  // Map keeps first-seen order; a later state replaces an earlier one for the same title.
  const latest = new Map<string, 'finished' | 'needs'>();
  for (const s of statuses) {
    for (const t of s.finished) { latest.delete(t); latest.set(t, 'finished'); }
    for (const t of s.needsUser) { latest.delete(t); latest.set(t, 'needs'); }
  }
  const entries = [...latest.entries()];
  return statusSentence(entries.filter(([, v]) => v === 'finished').map(([t]) => t), entries.filter(([, v]) => v === 'needs').map(([t]) => t));
}

/** Held updates in the order they are said: urgent status, answers, other status, notes. */
function ordered(held: readonly TurnUpdate[]): { urgent: string; answers: SaidUpdate[]; status: string; notes: string[] } {
  const statuses = held.filter((u): u is StatusUpdate => u.kind === 'status');
  return {
    urgent: mergedSentence(statuses.filter((u) => u.urgent === true)),
    answers: held.flatMap((u) => (u.kind === 'answer' ? [{ delegationId: u.delegationId, content: u.content }] : [])),
    status: mergedSentence(statuses.filter((u) => u.urgent !== true)),
    notes: held.flatMap((u) => (u.kind === 'note' ? [u.content] : [])),
  };
}

function release(held: readonly TurnUpdate[]): SaidUpdate[] {
  const { urgent, answers, status, notes } = ordered(held);
  const line = (sentence: string): SaidUpdate[] => (sentence ? [{ delegationId: null, content: `AASC update: ${sentence}` }] : []);
  return [...line(urgent), ...answers, ...line(status), ...notes.map((content) => ({ delegationId: null, content }))];
}

/** What a paused call held, as the one line said when it resumes ("While paused: …"); '' when it held nothing. */
/** The newest answers and notes a paused call keeps for its catch-up; older ones would be clipped from it anyway. */
export const PAUSED_NOTES_KEPT = 8;

/**
 * Adds an update to what a paused call holds, keeping it bounded (any number of calls may wait paused for hours): the
 * status updates fold into one urgent and one other, the newest state per session, in the order sessions last changed
 * (as mergedSentence would say them); answers and notes keep the newest PAUSED_NOTES_KEPT.
 */
export function holdWhilePaused(held: readonly TurnUpdate[], update: TurnUpdate): TurnUpdate[] {
  const all = [...held, update];
  const statuses = all.filter((u): u is StatusUpdate => u.kind === 'status');
  const folded = (urgent: boolean): StatusUpdate[] => {
    const latest = new Map<string, 'finished' | 'needs'>();
    for (const s of statuses.filter((u) => (u.urgent === true) === urgent)) {
      for (const t of s.finished) { latest.delete(t); latest.set(t, 'finished'); }
      for (const t of s.needsUser) { latest.delete(t); latest.set(t, 'needs'); }
    }
    if (latest.size === 0) return [];
    const of = (v: 'finished' | 'needs'): string[] => [...latest].filter(([, x]) => x === v).map(([t]) => t);
    return [{ kind: 'status', finished: of('finished'), needsUser: of('needs'), ...(urgent ? { urgent: true } : {}) }];
  };
  const others = all.filter((u) => u.kind !== 'status').slice(-PAUSED_NOTES_KEPT);
  return [...folded(true), ...folded(false), ...others];
}

export function catchUpNote(held: readonly TurnUpdate[]): string {
  const { urgent, answers, status, notes } = ordered(held);
  const parts = [urgent, ...answers.map((a) => a.content), status, ...notes].map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const line = `While paused: ${parts.join(' ')}`;
  return line.length <= CATCH_UP_MAX ? line : `${line.slice(0, CATCH_UP_MAX - 1)}…`;
}

export function createTurnGate(quietMs: number = QUIET_MS): TurnGate {
  let lastHeard: number | null = null;
  let held: TurnUpdate[] = [];
  const talking = (at: number): boolean => lastHeard !== null && at - lastHeard < quietMs;

  const due = (at: number): SaidUpdate[] => {
    if (held.length === 0 || talking(at)) return [];
    const out = release(held);
    held = [];
    return out;
  };

  return {
    heard(at) {
      lastHeard = lastHeard === null ? at : Math.max(lastHeard, at);
    },
    push(update, at) {
      held = [...held, update];
      return due(at);
    },
    due,
    nextCheckAt: () => (held.length === 0 ? null : (lastHeard ?? 0) + quietMs),
    pending: () => held.length,
    take() {
      const out = held;
      held = [];
      return out;
    },
    clear() {
      held = [];
    },
  };
}
