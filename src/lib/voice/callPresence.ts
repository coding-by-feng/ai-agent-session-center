// callPresence.ts — how a desktop call shows outside its own panel (Dec 24 2026, voice-ui-spec Parts 3 and 4): the 📞
// mark on a session card, a row of the rail's CALLS section, and the rail heading's 📞N. Pure: the components pass in
// the calls, the sessions and the alert level outputs.
//
// A waiting call follows its session's alert level (lib/attention.ts): a level that lists nothing in the bell
// (`hint: false`, Silent) shows text only, no colour; one that glows (Loud, Urgent) flashes; the rest are amber. The
// call UI never sounds, pushes or opens anything on its own: the session's own alerts already do that.
import { formatDuration } from '../../../mobile/shell/src/voiceCall';
import type { AlertLevelOutputs } from '@/lib/attention';
import type { CallsByKey, DesktopCall } from '@/stores/voiceCallStore';
import type { Session } from '@/types';

/** How long an ended call keeps its row in the rail's CALLS. */
export const ENDED_ROW_MS = 4_000;

export type CallMarkTone = 'live' | 'paused' | 'waiting' | 'plain';

export interface CallMark {
  tone: CallMarkTone;
  /** Loud and Urgent: the amber mark glows on and off (still under prefers-reduced-motion). */
  flash: boolean;
  /** The accessible name and tooltip. */
  label: string;
}

const WAITING_WORDS = { approval: 'needs your OK', input: 'waiting for you' } as const;

export function callMarkOf(call: DesktopCall, outputs: AlertLevelOutputs | null): CallMark {
  if (call.waiting) {
    const shown = outputs?.hint !== false;
    return {
      tone: shown ? 'waiting' : 'plain',
      flash: shown && outputs?.card === 'robot',
      label: `Call: ${WAITING_WORDS[call.waiting]}. Click to go to the call.`,
    };
  }
  if (call.paused) return { tone: 'paused', flash: false, label: 'Call paused. Click to resume it.' };
  if (call.phase === 'starting') return { tone: 'live', flash: false, label: 'Calling… Click to go to the call.' };
  return { tone: 'live', flash: false, label: 'On a call (live). Click to go to it.' };
}

const isOpenCall = (c: DesktopCall) => c.phase === 'starting' || c.phase === 'live';

/** The open call a session's card carries: its own, or (a central's card) the Call AASC call that central answers. */
export function cardCallOf(calls: CallsByKey, session: Pick<Session, 'sessionId' | 'central' | 'status'>): DesktopCall | undefined {
  const open = Object.values(calls).filter(isOpenCall);
  return open.find((c) => c.target.sessionId === session.sessionId)
    ?? (session.central && session.status !== 'ended'
      ? open.find((c) => c.target.sessionId === null && c.centralId === session.central?.centralId)
      : undefined);
}

/**
 * The call's state in a card's accessible description (Dec 24 2026): the 📞 mark itself is decorative, so a screen
 * reader hears the state here, after the card's name. Its keyboard path to the call is the rail's CALLS frame.
 */
export function cardCallDescription(call: Pick<DesktopCall, 'phase' | 'paused' | 'waiting'>): string {
  if (call.waiting === 'approval') return 'call needs your OK';
  if (call.waiting === 'input') return 'call waiting for you';
  if (call.paused) return 'call paused';
  if (call.phase === 'starting') return 'calling';
  return 'in a call';
}

/**
 * The card a call shows on: its session's, or for a Voice-central (Call AASC) call the answering central's card
 * (`cardOfCentral` finds it, as `centralCard` does), or none while no central is named.
 */
export function callSessionId(call: DesktopCall, cardOfCentral: (centralId: string) => string | undefined): string | null {
  if (call.target.sessionId) return call.target.sessionId;
  return call.centralId ? cardOfCentral(call.centralId) ?? null : null;
}

export type CallRowKind = 'live' | 'paused' | 'approval' | 'input' | 'starting' | 'ended' | 'failed';

export function callRowState(call: DesktopCall, now: number): { kind: CallRowKind; text: string } {
  if (call.phase === 'ended') return { kind: 'ended', text: 'Ended' };
  if (call.phase === 'failed') return { kind: 'failed', text: 'Call failed' };
  if (call.phase === 'starting') return { kind: 'starting', text: 'Calling…' };
  if (call.waiting === 'approval') return { kind: 'approval', text: 'Needs your OK' };
  if (call.waiting === 'input') return { kind: 'input', text: 'Waiting for you' };
  if (call.paused) {
    const min = Math.floor((now - (call.pausedAt ?? now)) / 60_000);
    return { kind: 'paused', text: min >= 1 ? `⏸ paused ${min} min` : '⏸ paused' };
  }
  if (call.lineDown) return { kind: 'live', text: 'Reconnecting' };
  return { kind: 'live', text: `● ${formatDuration(now - (call.startedAt ?? now))}` };
}

const isOpen = (c: DesktopCall) => c.phase === 'starting' || c.phase === 'live';

/** The rail's CALLS rows: every open call, oldest first, and one that ended for ENDED_ROW_MS more. */
export function railCalls(calls: CallsByKey, now: number): DesktopCall[] {
  return Object.values(calls).filter((c) => isOpen(c) || (c.endedAt !== null && now - c.endedAt < ENDED_ROW_MS));
}

/** The CALLS frame lists at most this many rows before it folds its plain paused calls into "+N paused". */
export const RAIL_CALLS_MAX_ROWS = 4;

const rank = (c: DesktopCall): number => {
  if (c.phase === 'live' && !c.paused) return 0;
  if (c.phase === 'starting') return 1;
  if (c.waiting && isOpen(c)) return 2;
  if (!isOpen(c)) return 3; // ended or failed, for its last few seconds
  return 4; // paused, waiting on nothing
};

/**
 * The CALLS frame's rows (Dec 24 2026; no cap on calls: one live, any number paused): the live call, then the waiting
 * ones, a just-ended one, then the paused. With more rows than RAIL_CALLS_MAX_ROWS (and two or more plain paused
 * calls, so the fold saves a row) the plain paused calls fold into one "+N paused", unless the person opened it.
 */
export function railCallRows(calls: CallsByKey, now: number, expanded: boolean): { rows: DesktopCall[]; folded: number } {
  const all = railCalls(calls, now)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map((x) => x.c);
  const plainPaused = all.filter((c) => rank(c) === 4).length;
  if (expanded || all.length <= RAIL_CALLS_MAX_ROWS || plainPaused < 2) return { rows: all, folded: 0 };
  return { rows: all.filter((c) => rank(c) !== 4), folded: plainPaused };
}

/** The 📞N badge's text: nothing for none, up to 9, then "9+" so it never outgrows the 28px button. */
export const callCountBadge = (n: number): string => (n <= 0 ? '' : n > 9 ? '9+' : String(n));

/** A session waits on the person: a tool to approve, a question, or a structured request. */
export function sessionWaits(s: Pick<Session, 'status' | 'pendingRequest'>): boolean {
  return s.status === 'approval' || s.status === 'input' || !!s.pendingRequest;
}

export type HeadingTone = 'waiting' | 'calls' | 'none';

/** The rail heading's 📞N: amber while a call or a pinned session waits; plain with calls; grey with none. */
export function headingTone(open: readonly DesktopCall[], pinned: readonly Pick<Session, 'status' | 'pendingRequest'>[]): HeadingTone {
  if (open.some((c) => c.waiting) || pinned.some(sessionWaits)) return 'waiting';
  return open.length > 0 ? 'calls' : 'none';
}
