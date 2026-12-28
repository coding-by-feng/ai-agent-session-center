// phonePushStatus.ts — the Mac's "Phone notifications" line (Dec 24 2026): what became of the last phone push.
//
// Shared by the server (push/pushStatus.ts keeps the status) and the User Center (account/DeviceList.tsx says it, in the person's language).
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
