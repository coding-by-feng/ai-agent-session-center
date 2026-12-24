// digest.ts — the AASC status a voice call knows without asking: which sessions need the person, which are working,
// which finished recently. Sent to the voice as silent context (`session.thinking.append`, at most 500 tokens), so
// "is anything waiting?" is answered at once instead of costing a Voice-central turn.
//
// The caller passes only the sessions the calling device may see (sessionVisibility.ts): a phone hears only shared
// sessions, the same rule as every other remote read.

/**
 * Whether a call says a change of this session aloud (Dec 24 2026, from its alert level, alertSpeech.ts): never (a
 * hint on screen only), at the next pause in the person's speech (turnGate.ts), or first among what is held.
 */
export type SpokenRule = 'never' | 'pause' | 'first';

/** What the digest reads of a session. */
export interface DigestSession {
  sessionId: string;
  title: string;
  status: string;
  lastActivityAt: number;
  /** Central sessions (the Voice central among them) are left out: they are the backend, not the work. */
  isCentral: boolean;
  /** How a call announces its changes; absent is 'pause' (every change said once the person stops). */
  spoken?: SpokenRule;
}

/** The longest digest (a `session.thinking.append` holds at most 500 tokens). */
export const DIGEST_MAX = 1_500;

/** A session that stopped this recently counts as "finished recently"; older ones are idle. */
export const RECENT_MS = 30 * 60_000;

const TITLE_MAX = 40;
const BUSY = new Set(['working', 'prompting']);
const NEEDS_USER = new Set(['approval', 'input']);

const short = (title: string): string => (title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX - 1)}…`);
const minutes = (ms: number): number => Math.max(0, Math.round(ms / 60_000));

/** Up to `room` characters of items, then "and N more". */
function listWithin(items: readonly string[], room: number): string {
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < items.length; i += 1) {
    const rest = items.length - i - 1;
    const tail = rest > 0 ? ` and ${rest} more` : '';
    if (used + items[i].length + 2 + tail.length > room && out.length > 0) {
      return `${out.join(', ')} and ${items.length - i} more`;
    }
    out.push(items[i]);
    used += items[i].length + 2;
  }
  return out.join(', ');
}

export function buildDigest(sessions: readonly DigestSession[], now: number): string {
  const open = sessions.filter((s) => s.status !== 'ended' && !s.isCentral);
  if (open.length === 0) return 'AASC status: no sessions are open.';

  const needs = open.filter((s) => NEEDS_USER.has(s.status));
  const working = open.filter((s) => BUSY.has(s.status) || s.status === 'connecting');
  const finished = open
    .filter((s) => s.status === 'waiting' && now - s.lastActivityAt <= RECENT_MS)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const idle = open.length - needs.length - working.length - finished.length;

  const head = `AASC status: ${open.length} session${open.length === 1 ? '' : 's'}.`;
  const sections: Array<[string, string[]]> = [
    ['Needs the user', needs.map((s) => `"${short(s.title)}" (${s.status === 'approval' ? 'approval' : 'question'})`)],
    ['Working', working.map((s) => `"${short(s.title)}" (${s.status === 'connecting' ? 'starting' : `${minutes(now - s.lastActivityAt)} min`})`)],
    ['Finished recently', finished.map((s) => `"${short(s.title)}" (${minutes(now - s.lastActivityAt)} min ago)`)],
  ];
  const tail = idle > 0 ? ` Idle: ${idle}.` : '';
  let text = head;
  const filled = sections.filter(([, items]) => items.length > 0);
  filled.forEach(([label, items], i) => {
    const sectionsLeft = filled.length - i;
    const room = Math.floor((DIGEST_MAX - text.length - tail.length) / sectionsLeft) - label.length - 4;
    text += ` ${label}: ${listWithin(items, Math.max(room, 20))}.`;
  });
  return (text + tail).slice(0, DIGEST_MAX);
}

export interface StatusChanges {
  /** Titles of sessions that went from working to finished. */
  finished: string[];
  /** Their session ids, in the same order. */
  finishedIds: string[];
  /** Titles of sessions that now wait on an approval or a question. */
  needsUser: string[];
  /** Their session ids, in the same order. */
  needsUserIds: string[];
}

/** What changed since `prev` (session id → status) worth saying aloud. Sessions not in `prev` are skipped. */
export function statusChanges(prev: ReadonlyMap<string, string>, next: readonly DigestSession[]): StatusChanges {
  const finished: string[] = [];
  const finishedIds: string[] = [];
  const needsUser: string[] = [];
  const needsUserIds: string[] = [];
  for (const s of next) {
    if (s.isCentral) continue;
    const before = prev.get(s.sessionId);
    if (before === undefined || before === s.status) continue;
    if (NEEDS_USER.has(s.status) && !NEEDS_USER.has(before)) {
      needsUser.push(s.title);
      needsUserIds.push(s.sessionId);
    } else if (s.status === 'waiting' && BUSY.has(before)) {
      finished.push(s.title);
      finishedIds.push(s.sessionId);
    }
  }
  return { finished, finishedIds, needsUser, needsUserIds };
}

/** The longest "other sessions" line a session call's digest carries. */
export const OTHERS_MAX = 300;

/**
 * A session call's one line about the rest (Dec 24 2026): how many other sessions the caller can see are open,
 * working, and need them (named). Read-only context, so "is anything else waiting?" is answered without a central;
 * the call still works only with its own session. '' when no other session is open.
 */
export function othersLine(sessions: readonly DigestSession[], calledId: string): string {
  const open = sessions.filter((s) => s.sessionId !== calledId && s.status !== 'ended' && !s.isCentral);
  if (open.length === 0) return '';
  const working = open.filter((s) => BUSY.has(s.status) || s.status === 'connecting').length;
  const needs = open.filter((s) => NEEDS_USER.has(s.status)).map((s) => `"${short(s.title)}"`);
  const head = 'Other sessions (for reference; this call works only with its own session): ';
  const counts = [`${open.length} open`, ...(working > 0 ? [`${working} working`] : [])];
  const needsPart = needs.length > 0 ? `, ${needs.length} ${needs.length === 1 ? 'needs' : 'need'} the user: ` : '';
  const room = OTHERS_MAX - head.length - counts.join(', ').length - needsPart.length - 1;
  return `${head}${counts.join(', ')}${needsPart}${needs.length > 0 ? listWithin(needs, Math.max(room, 20)) : ''}.`.slice(0, OTHERS_MAX);
}
