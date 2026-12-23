// phonePushStatus.ts — the Mac's "Phone notifications" line (Dec 24 2026): what became of the last phone push.
//
// Shared by the server (push/pushStatus.ts keeps the status) and the devices panel (PhonePairing.tsx shows it).
// A refused push used to reach only the log; a backend without push keys refused every one for days unseen.

export type PushState = 'on' | 'no_phones' | 'phones_off' | 'unconfigured' | 'not_connected' | 'error';
export type PushStatusKind = 'approval' | 'input' | 'finished' | 'interrupted';

export interface PushStatus {
  state: PushState;
  /** When that push was tried (ms). */
  at: number;
  kind?: PushStatusKind;
}

const STATES: ReadonlySet<string> = new Set(['on', 'no_phones', 'phones_off', 'unconfigured', 'not_connected', 'error']);
const KINDS: ReadonlySet<string> = new Set(['approval', 'input', 'finished', 'interrupted']);

/** The status as read off GET /api/mobile/devices; anything malformed is null. */
export function readPushStatus(raw: unknown): PushStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const { state, at, kind } = raw as { state?: unknown; at?: unknown; kind?: unknown };
  if (typeof state !== 'string' || !STATES.has(state)) return null;
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  return typeof kind === 'string' && KINDS.has(kind)
    ? { state: state as PushState, at, kind: kind as PushStatusKind }
    : { state: state as PushState, at };
}

const KIND_WORDS: Record<PushStatusKind, string> = {
  approval: 'needs approval',
  input: 'needs you',
  finished: 'finished',
  interrupted: 'stopped',
};

/** "00:41", the time of day of the last try. */
function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export interface PushLine {
  /** One short sentence for the panel. */
  text: string;
  /** Something is wrong: the line is set apart (warning colour + glyph). */
  warn: boolean;
}

/** The panel's one line. Null status: nothing was due yet, so only the rule line shows. */
export function pushLine(status: PushStatus | null): PushLine | null {
  if (!status) return null;
  const when = clock(status.at);
  const what = status.kind ? ` (${KIND_WORDS[status.kind]})` : '';
  switch (status.state) {
    case 'on':
      return { text: `On · last sent ${when}${what}`, warn: false };
    case 'no_phones':
      return { text: 'No phone has allowed notifications yet: open the AASC app and allow them', warn: true };
    case 'phones_off':
      return { text: 'Your phones have notifications off for AASC', warn: true };
    case 'unconfigured':
      return { text: 'Off: AASC Cloud has no push keys yet', warn: true };
    case 'not_connected':
      return { text: 'Off: this computer isn’t connected to AASC Cloud', warn: true };
    case 'error':
      return { text: `The last one couldn’t be delivered (${when})`, warn: true };
  }
}

/** Which pushes are sent at all: the same rule the server applies (pushNotifier canNotify + level push). */
export const PUSH_RULE = 'Sent for sessions shared with your phones, at Normal alert level or louder';
