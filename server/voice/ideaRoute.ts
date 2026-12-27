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

/**
 * What an answer about kept words can say besides a route (Dec 27 2026): forget them, or "send it to" with no name.
 */
export type ReplyRoute = IdeaRoute | { kind: 'cancel' } | { kind: 'which' };

/** A reply longer than this is a new request, not an answer to "it is busy". */
export const REPLY_MAX_WORDS = 8;

const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** Lower case, curly quotes straightened, end punctuation and filler dropped. */
function tidy(said: string): string {
  return said
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.!?,;\s]+$/g, '')
    .replace(/^(?:(?:ok(?:ay)?|um+|uh+|so|no|yes|yeah|well|then|actually|please|just)[, ]+)+/g, '')
    .replace(/(?:[, ]+(?:please|thanks|thank you))+$/g, '')
    .trim();
}

/** Said around an answer, never one by itself when there is another part. */
const FILLER = /^(?:ok(?:ay)?|um+|uh+|so|no|yes|yeah|well|please|just|wait|now|right|thanks?|thank you|not\s+(?:this|that)(?:\s+(?:one|session))?)$/;

const partsOf = (said: string): string[] => said.split(/[.!?,;\n]+/).map(tidy).filter(Boolean);

/** The called session itself: "this session", "the current feature that we are calling in". */
const THIS_SESSION = /^(?:this|current|same)(?:\s+(?:one|session|feature|chat|call|card))?(?:\s+(?:that|which|we|i)\b.*)?$|^here$/;

/** "the website session" → "website". */
function targetName(raw: string): string {
  return raw
    .trim()
    .replace(/^(the|my)\s+/, '')
    .replace(/\s+(session|one|card)$/, '')
    .replace(/[.!?,;:]+$/g, '')
    .trim();
}

/**
 * The route a short reply to "it is busy" names; null when it names none (then it is more of the request). Said again
 * because nothing seemed to happen ("Queue it. Queue it.Queue it.", Dec 27 2026) it is still one answer; corrected
 * ("queue it, no, cancel that") the last word counts.
 */
export function replyRoute(said: string): ReplyRoute | null {
  const parts = partsOf(said);
  const real = parts.filter((p) => !FILLER.test(p));
  const routes = (real.length > 0 ? real : parts).map((p) => oneRoute(p.replace(/^(.+?)(?:\s+\1)+$/, '$1')));
  if (routes.length > 0 && routes.every((x) => x !== null)) return routes.filter((x) => x?.kind !== 'which').at(-1) ?? { kind: 'which' };
  return oneRoute(tidy(said));
}

/** Said after a request, only these can't be part of it ("validate the job. Put it in the queue." can). */
const QUEUE_IT = /^(?:queue\s+(?:it|that|this)(?:\s+(?:up|for\s+later))?|add\s+(?:it|that|this)\s+to\s+(?:your|its)\s+queue)$/;

/**
 * "Fix the footer. Queue it.": the request, and the answer after it; null when it doesn't end with one. Only the queue:
 * "Write the email. Don't send it." and "Format the report. Send it to the website." end the request itself.
 */
export function trailingReply(said: string): { before: string; reply: ReplyRoute } | null {
  let before = said.trim();
  for (;;) {
    const m = /^(.*[.!?\n])\s*([^.!?\n]+)[.!?\s]*$/s.exec(before);
    if (!m || !QUEUE_IT.test(tidy(m[2]).replace(/^(.+?)(?:\s+\1)+$/, '$1'))) break;
    before = m[1].trim();
  }
  return before !== said.trim() && before !== '' ? { before, reply: { kind: 'queue' } } : null;
}

function oneRoute(t: string): ReplyRoute | null {
  if (t === '') return null;
  const sendTo = /^(?:send|give|pass|hand)\s+(?:it|that|this)\s+(?:over\s+)?to\s+(.+)$/.exec(t);
  // "Send it to this session": the one being called takes it when it is free.
  if (sendTo && THIS_SESSION.test(targetName(sendTo[1]))) return { kind: 'after' };
  if (words(t) > REPLY_MAX_WORDS) return null;
  if (sendTo) {
    const target = targetName(sendTo[1]);
    return target === '' ? null : { kind: 'send-to', target };
  }
  if (/^(?:send|give|pass|hand)\s+(?:it|that|this)\s+(?:over\s+)?to$/.test(t)) return { kind: 'which' };
  if (/^cancel$|^(?:cancel|drop|forget|scrap)\s+(?:it|that|this|all\s+of\s+(?:it|that)|everything)$|^(?:do\s+not|don't)\s+send\s+(?:it|that|this)$|^never\s*mind$/.test(t)) return { kind: 'cancel' };
  if (/^(?:(?:start|open|make)\s+(?:a\s+)?new\s+session(?:\s+for\s+(?:it|that|this))?|new\s+session|spin\s+(?:it|that|this)\s+off)$/.test(t)) return { kind: 'new-session' };
  if (/^(?:add\s+(?:it|that|this)\s+to\s+my\s+agenda|(?:put\s+(?:it|that|this)\s+)?on\s+my\s+agenda|agenda(?:\s+it)?)$/.test(t)) return { kind: 'agenda' };
  if (/^(?:note\s+(?:it|that|this)|make\s+a\s+note(?:\s+of\s+(?:it|that|this))?|note)$/.test(t)) return { kind: 'note' };
  if (/^(?:queue\s+(?:it|that|this)(?:\s+(?:up|for\s+later))?|(?:add|put)\s+(?:it|that|this)\s+(?:in|into|on|to)\s+(?:the|its|my|your)\s+queue|queue|later|save\s+(?:it|that|this)\s+for\s+later|park\s+(?:it|that|this)|keep\s+(?:it|that|this)\s+for\s+later)$/.test(t)) return { kind: 'queue' };
  if (/^(?:interrupt(?:\s+it)?|stop\s+(?:it|that|the\s+turn)|right\s+now|ask\s+(?:it\s+)?now)$/.test(t)) return { kind: 'interrupt' };
  if (/^(?:after|afterwards|(?:send\s+it\s+)?when\s+(?:it'?s|it\s+is)\s+(?:done|finished)|wait|send\s+(?:it|that)(?:\s+(?:now|here|after|afterwards|anyway))?|after\s+(?:it|that)\s+finishes)$/.test(t)) return { kind: 'after' };
  return null;
}

/** The answer to "which session?": the called one, or a name (the caller checks there is such a session); null: neither. */
export function sessionAnswer(said: string): { here: true } | { name: string } | null {
  const real = partsOf(said).filter((p) => !FILLER.test(p));
  if (real.length !== 1) return null;
  const name = targetName(real[0].replace(/^(?:to|in|into)\s+/, ''));
  if (THIS_SESSION.test(name)) return { here: true };
  return name !== '' && words(name) <= REPLY_MAX_WORDS ? { name } : null;
}

/** A route leading what was said, with the idea after it; null when it does not start with one. */
export function leadingRoute(said: string): { route: IdeaRoute; text: string } | null {
  const raw = said.trim();
  // Speech is transcribed with a comma or a full stop where a pause was, never a colon: any of them ends the head.
  const m = /^\s*(queue|later|park|new session|spin off|note|agenda|add to my agenda|send to ([^:,.;—–]{1,60}))\s*[:,.;—–-]\s*(.+)$/is.exec(raw);
  if (!m) return null;
  const head = m[1].toLowerCase();
  const text = m[3].trim();
  // "Queue. Queue it." is an answer said twice, not an idea called "queue it".
  if (text === '' || replyRoute(text) !== null) return null;
  if (m[2] !== undefined) {
    const target = targetName(m[2].toLowerCase());
    return target === '' ? null : { route: { kind: 'send-to', target }, text };
  }
  if (head === 'queue' || head === 'later' || head === 'park') return { route: { kind: 'queue' }, text };
  if (head === 'new session' || head === 'spin off') return { route: { kind: 'new-session' }, text };
  if (head === 'note') return { route: { kind: 'note' }, text };
  return { route: { kind: 'agenda' }, text };
}

/** What the call says when the session is busy: the words are kept, and the routes there are. */
export function busyOptions(title: string): string {
  return `${title} is still working on its turn, so I kept what you said. Say "queue it", "after", "interrupt", "new session", ` +
    `"send it to" and a session's name, "note it", or "cancel that".`;
}

/** Said when more words joined the kept ones. */
export function addedToKept(title: string): string {
  return `Added to what I kept. ${title} is still working: say "queue it" or "after" to send it all.`;
}
