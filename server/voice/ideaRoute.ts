// ideaRoute.ts — where a new idea said on a call to one session goes (Dec 15 2026). Pure.
//
// Two ways to say it:
//   - as the reply to "it is still working": a short answer naming a route ("queue it", "new session", "send it to
//     the website session", "note it", "add it to my agenda", "after", "interrupt"); the idea is the request the call
//     kept while the session was busy;
//   - at any time, leading what is said, with a pause after it (transcribed as a comma, full stop or colon): "queue,
//     check the logs", "new session. Try the Rust parser", "send to website, update the footer", "note, rename the
//     flag", "agenda, book the dentist".
// A route word inside a longer sentence never counts, so "note it down that the build failed" stays a request.

export type IdeaRoute =
  | { kind: 'after' }
  | { kind: 'interrupt' }
  | { kind: 'queue' }
  | { kind: 'new-session' }
  | { kind: 'send-to'; target: string }
  | { kind: 'note' }
  | { kind: 'agenda' };

export type IdeaKind = IdeaRoute['kind'];

/** A reply longer than this is a new request, not an answer to "it is busy". */
export const REPLY_MAX_WORDS = 8;

const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** Lower case, curly quotes straightened, end punctuation and filler dropped. */
function tidy(said: string): string {
  return said
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?,;]+$/g, '')
    .replace(/^(ok(ay)?|um+|uh+|so|yes|yeah|please|just)[, ]+/g, '')
    .replace(/[, ]+please$/g, '')
    .trim();
}

/** "the website session" → "website". */
function targetName(raw: string): string {
  return raw
    .trim()
    .replace(/^(the|my)\s+/, '')
    .replace(/\s+(session|one|card)$/, '')
    .replace(/[.!?,;:]+$/g, '')
    .trim();
}

/** The route a short reply to "it is busy" names; null when it names none (then it is a new request). */
export function replyRoute(said: string): IdeaRoute | null {
  const t = tidy(said);
  if (t === '' || words(t) > REPLY_MAX_WORDS) return null;
  const sendTo = /^(?:send|give|pass|hand)\s+(?:it|that|this)\s+(?:over\s+)?to\s+(.+)$/.exec(t);
  if (sendTo) {
    const target = targetName(sendTo[1]);
    return target === '' ? null : { kind: 'send-to', target };
  }
  if (/^(?:(?:start|open|make)\s+(?:a\s+)?new\s+session(?:\s+for\s+(?:it|that|this))?|new\s+session|spin\s+(?:it|that|this)\s+off)$/.test(t)) return { kind: 'new-session' };
  if (/^(?:add\s+(?:it|that|this)\s+to\s+my\s+agenda|(?:put\s+(?:it|that|this)\s+)?on\s+my\s+agenda|agenda(?:\s+it)?)$/.test(t)) return { kind: 'agenda' };
  if (/^(?:note\s+(?:it|that|this)|make\s+a\s+note(?:\s+of\s+(?:it|that|this))?|note)$/.test(t)) return { kind: 'note' };
  if (/^(?:queue\s+(?:it|that|this)(?:\s+up)?|queue|later|save\s+(?:it|that|this)\s+for\s+later|park\s+(?:it|that|this)|keep\s+(?:it|that|this)\s+for\s+later)$/.test(t)) return { kind: 'queue' };
  if (/^(?:interrupt(?:\s+it)?|stop\s+(?:it|that|the\s+turn)|cancel\s+(?:it|that)|right\s+now|ask\s+(?:it\s+)?now)$/.test(t)) return { kind: 'interrupt' };
  if (/^(?:after|afterwards|(?:send\s+it\s+)?when\s+(?:it'?s|it\s+is)\s+(?:done|finished)|wait|send\s+it\s+anyway|after\s+(?:it|that)\s+finishes)$/.test(t)) return { kind: 'after' };
  return null;
}

/** A route leading what was said, with the idea after it; null when it does not start with one. */
export function leadingRoute(said: string): { route: IdeaRoute; text: string } | null {
  const raw = said.trim();
  // Speech is transcribed with a comma or a full stop where a pause was, never a colon: any of them ends the head.
  const m = /^\s*(queue|later|park|new session|spin off|note|agenda|add to my agenda|send to ([^:,.;—–]{1,60}))\s*[:,.;—–-]\s*(.+)$/is.exec(raw);
  if (!m) return null;
  const head = m[1].toLowerCase();
  const text = m[3].trim();
  if (text === '') return null;
  if (m[2] !== undefined) {
    const target = targetName(m[2].toLowerCase());
    return target === '' ? null : { route: { kind: 'send-to', target }, text };
  }
  if (head === 'queue' || head === 'later' || head === 'park') return { route: { kind: 'queue' }, text };
  if (head === 'new session' || head === 'spin off') return { route: { kind: 'new-session' }, text };
  if (head === 'note') return { route: { kind: 'note' }, text };
  return { route: { kind: 'agenda' }, text };
}

/** What the call says when the session is busy: the routes there are. */
export function busyOptions(title: string): string {
  return `${title} is still working on its turn. Say "queue it", "after", "interrupt", "new session", ` +
    `"send it to" and a session's name, or "note it".`;
}
