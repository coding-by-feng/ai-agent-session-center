// sessionBrain.ts — a voice call to one session (Dec 2 2026): what the person says goes to that session itself, not to
// the Voice central.
//
// The same brain as a Voice-central call (brain.ts: type the line through the shared prompt submitter, wait for the
// turn to end, read the reply from the transcript), with the session fixed and three rules of its own:
//   - a session waiting on a dialog is never typed into: the person answers it on a screen, never by voice;
//   - a session mid-turn (or still on this call's last question) is not typed into at once: the call says it is busy and
//     keeps the words, and what the person says next chooses: "after" (the CLI, or the last question's end, holds it),
//     "interrupt" (Esc, then sent), or one of ideaRoute.ts's places. Anything else joins the kept words (Dec 27 2026: it
//     used to replace them, so "Queue it. Queue it." lost what it was about); they go only when taken, or on "cancel that";
//   - only Claude Code and Codex sessions can be called: their replies are read from their transcripts.
// There is no central here, so none of the central's tools, ledger or confirm cards: the session does only what a
// typed prompt makes it do, which is what the caller may already do from its Send box.

import { SESSION_STATUS } from '../constants.js';
import { AT_DIALOG, BrainError, createBrain, IN_TURN, type AskOptions, type Brain, type BrainDeps, type BrainSession } from './brain.js';
import { addedToKept, busyOptions, leadingRoute, replyRoute, sessionAnswer, trailingReply, type IdeaRoute, type ReplyRoute } from './ideaRoute.js';

export type BusyChoice = 'after' | 'interrupt';

/** The person's answer to "it is busy", in their own words; null when they said something else. */
export function busyChoice(said: string): BusyChoice | null {
  const t = said.toLowerCase();
  if (/\b(interrupt|stop (it|that|the turn)|cancel (it|that)|right now|ask (it )?now)\b/.test(t)) return 'interrupt';
  if (/\b(after|afterwards|wait|queue|later|when (it'?s|it is) (done|finished)|send it anyway)\b/.test(t)) return 'after';
  return null;
}

export interface SessionTarget {
  sessionId: string;
  title: string;
}

/**
 * A called session that keeps up with its id (Dec 29 2026): a Codex session gets its real id at its first prompt, often
 * the first thing said on the call, and `/clear` or a resume gives either CLI a new one. It goes on from the last id
 * found, never back to the first: that one can be a card of its own again (`--resume` elsewhere), or be forgotten.
 */
export function followTarget(target: SessionTarget, currentId: (id: string) => string | null): SessionTarget {
  let id = target.sessionId;
  return {
    title: target.title,
    get sessionId() {
      id = currentId(id) ?? id;
      return id;
    },
  };
}

type PlaceRoute = Exclude<IdeaRoute, { kind: 'after' | 'interrupt' }>;

/** What became of an idea: `done` false when it went nowhere, so the call keeps its words. */
export interface IdeaAnswer {
  said: string;
  done: boolean;
}

/** A session call's brain also says what has not reached the session yet. */
export interface SessionBrain extends Brain {
  /** The person's words still waiting, joined; '' when there are none. */
  waiting(): string;
}

export interface SessionBrainDeps extends Omit<BrainDeps, 'centrals' | 'preferredCentralId' | 'sessionOfCentral'> {
  /** The session now, or null once it is gone. */
  session(sessionId: string): BrainSession | null;
  /**
   * A new idea's other routes (Dec 15 2026, ideaRoute.ts): queue, new session, send to another session, note, agenda.
   * Answers what the call says. Absent: only "after" and "interrupt", as before.
   */
  idea?(route: PlaceRoute, text: string, sessionId: string, isLocal: boolean): Promise<IdeaAnswer>;
  /** Is there another session the caller may reach that a spoken name fits? */
  named?(name: string, isLocal: boolean): boolean;
}

/** The words a failure is said with on a call to `title`. */
function spokenFor(title: string): Partial<Record<string, string>> {
  return {
    not_running: `${title} is not running any more, so I cannot ask it.`,
    not_shared: `${title} is no longer shared with this phone, so I cannot ask it.`,
    not_taken: `${title} did not take that. It may be waiting on something on the screen.`,
    timeout: `${title} is still working on that. I will tell you when it finishes.`,
    no_answer: `${title} finished, but I could not read its answer.`,
    cancelled: 'The call ended before the session was asked.',
    busy: `${title} is still working on its turn. Say "after" to send this when it finishes, or "interrupt" to stop its turn and ask now.`,
    busy_routes: busyOptions(title),
    at_dialog: `${title} is waiting on a question on the screen. Answer it there, then say "send it" for what you just said.`,
  };
}

/** Two things said, as one: a full stop between them unless the first already ends. */
function joinSaid(a: string, b: string): string {
  const first = a.trim();
  if (first === '' || b.trim() === '') return first || b.trim();
  return `${first}${/[.!?。！？…]$/.test(first) ? '' : '.'} ${b.trim()}`;
}

const flat = (said: string): string => said.replace(/\s+/g, ' ').trim();

/** The same answer said again this soon, with nothing new kept, is about what was just done. */
const SAID_AGAIN_MS = 60_000;

/**
 * A question of this call: `waiting` behind another, being `typed`, `queued` in the CLI behind a running turn, or
 * `started`: the session works on it.
 */
interface Flight {
  id: number;
  stop: AbortController;
  words: string;
  state: 'waiting' | 'typed' | 'queued' | 'started';
  /** Its photos and files are wanted again. */
  back?: () => void;
}

export function createSessionBrain(deps: SessionBrainDeps, target: SessionTarget, opts: { turnTimeoutMs?: number } = {}): SessionBrain {
  const spoken = spokenFor(target.title);
  const newLine = (): Brain => createBrain({
    ...deps,
    centrals: () => [],
    preferredCentralId: () => null,
    sessionOfCentral: () => null,
  }, {
    ...opts,
    spoken,
    find: () => {
      const s = deps.session(target.sessionId);
      if (!s || !s.terminalId || s.status === SESSION_STATUS.ENDED) return { problem: 'not_running' };
      return { centralId: '', session: s };
    },
  });
  let line = newLine();
  // The person's words are always in exactly one of these three until something took them, or they said "cancel that".
  /** Kept until they choose where they go. */
  let held = '';
  /** On their way to an idea route (another session, the queue, a note…). */
  let placing: readonly string[] = [];
  let flights: readonly Flight[] = [];
  let flightSeq = 0;
  /** "Send it to…" with no name, or a name that fits none or several, was answered "which session?". */
  let asking = false;
  /** The last answer carried out, until the session speaks again. */
  let done: { reply: string; at: number } | null = null;
  const { idea } = deps;

  const refuse = (code: 'busy' | 'at_dialog', said: string | undefined): Promise<never> => Promise.reject(new BrainError(code, undefined, said));

  /** Types the words: now, or once the question before them is over. Words that were not taken are kept again. */
  async function type(words: string, ask: AskOptions, mode: 'now' | 'interrupt'): Promise<string> {
    flightSeq += 1;
    const id = flightSeq;
    const stop = new AbortController();
    flights = [...flights, { id, stop, words, state: 'waiting', back: ask.onTakenBack }];
    const now = (state: Flight['state']): void => { flights = flights.map((f) => (f.id === id ? { ...f, state } : f)); };
    const compose = ask.composeFor as NonNullable<AskOptions['composeFor']>;
    try {
      const answer = await line.ask((tag) => {
        now('typed');
        return compose(words, tag);
      }, {
        ...ask,
        mode,
        onTaken: now,
        // Given up for "interrupt" while it was being typed, and then not taken: it never ran, so it is kept.
        onNotTaken: (typed) => {
          if (!stop.signal.aborted || typed) return;
          ask.onTakenBack?.();
          held = joinSaid(words, held);
          ask.onAccepted?.(`${target.title} did not take what you said before that. I kept it.`);
        },
        signal: ask.signal ? AbortSignal.any([ask.signal, stop.signal]) : stop.signal,
      });
      done = null;
      return answer;
    } catch (err) {
      if (!(err instanceof BrainError) || err.code === 'cancelled') throw err;
      const untyped = flights.some((f) => f.id === id && f.state === 'waiting');
      if (err.code === 'not_taken' && err.typed) {
        throw new BrainError(err.code, err.detail, `That is in ${target.title}'s input box, but I can't tell whether it was sent. Check its screen.`, true);
      }
      if (!untyped && err.code !== 'not_taken') throw err;
      held = joinSaid(words, held);
      throw new BrainError(err.code, err.detail, `${err.spoken} I kept what you said: say "send it" to try again.`);
    } finally {
      flights = flights.filter((f) => f.id !== id);
    }
  }

  /** Takes back the words of the questions in these states, in the order they were said. */
  function pull(...states: Flight['state'][]): string {
    const taken = flights.filter((f) => states.includes(f.state));
    flights = flights.filter((f) => !taken.includes(f));
    for (const f of taken) {
      f.stop.abort();
      f.back?.();
    }
    return taken.reduce((sum, f) => joinSaid(sum, f.words), '');
  }

  async function place(route: PlaceRoute, words: string, ask: AskOptions): Promise<string> {
    placing = [...placing, words];
    let answer: IdeaAnswer;
    try {
      answer = await (idea as NonNullable<typeof idea>)(route, words, target.sessionId, ask.isLocal);
    } catch {
      answer = { said: 'Something went wrong, so that was not sent.', done: false };
    }
    const at = placing.indexOf(words);
    placing = placing.filter((_, i) => i !== at);
    if (answer.done) {
      done = { reply: JSON.stringify(route), at: Date.now() };
      return answer.said;
    }
    held = joinSaid(words, held);
    asking = route.kind === 'send-to';
    return `${answer.said} I still have what you said.`;
  }

  /** An answer with nothing kept for it to be about; null: it is the person's words to the session after all. */
  function aboutNothing(reply: ReplyRoute, status: string, busy: boolean): Promise<string> | string | null {
    if (placing.length > 0) return reply.kind === 'cancel' ? 'It is already on its way, so I can not stop it.' : 'I am passing that on now. One moment.';
    if (done && done.reply === JSON.stringify(reply) && Date.now() - done.at < SAID_AGAIN_MS) return 'That is already done.';
    if (AT_DIALOG.has(status)) return refuse('at_dialog', spoken.at_dialog);
    if (!busy) return null;
    return `Nothing you said is waiting, so I did nothing.${reply.kind === 'interrupt' ? ` To stop ${target.title}, press Escape on its screen.` : ''}`;
  }

  function carryOut(reply: ReplyRoute, ask: AskOptions, status: string, busy: boolean): Promise<string> | string {
    if (reply.kind === 'which') {
      asking = true;
      return 'Which session? Say "send it to" and its name, or "this session". I still have what you said.';
    }
    if ((reply.kind === 'after' || reply.kind === 'interrupt') && AT_DIALOG.has(status)) return refuse('at_dialog', spoken.at_dialog);
    asking = false;
    const words = held;
    held = '';
    if (reply.kind !== 'cancel' && reply.kind !== 'after' && reply.kind !== 'interrupt') return place(reply, words, ask);
    done = { reply: JSON.stringify(reply), at: Date.now() };
    if (reply.kind === 'cancel') return placing.length > 0 ? 'Dropped. What you said before that is already on its way.' : 'Dropped. Nothing was sent.';
    if (reply.kind === 'after') {
      if (busy) ask.onAccepted?.(`I will send that when ${target.title} finishes.`);
      return type(words, ask, 'now');
    }
    // Esc and the words now: a question of this call still with the session is given up for them.
    // What the CLI had only queued behind the turn goes along: Esc takes it out of there.
    const all = joinSaid(pull('waiting', 'queued'), words);
    for (const f of flights) f.stop.abort();
    flights = [];
    line = newLine();
    return type(all, ask, 'interrupt');
  }

  /** What was said, as an answer about kept words: `before` is what came first in the same breath. */
  function readReply(request: string, ask: AskOptions, trailing: boolean): { before: string; reply: ReplyRoute } | null {
    if (!idea) {
      const choice = held !== '' ? busyChoice(request) : null;
      return choice ? { before: '', reply: { kind: choice } } : null;
    }
    if (asking && held !== '') {
      const named = sessionAnswer(request);
      if (named && 'here' in named) return { before: '', reply: { kind: 'after' } };
      if (named && isTarget(named.name)) return { before: '', reply: { kind: 'after' } };
      if (named && deps.named?.(named.name, ask.isLocal)) return { before: '', reply: { kind: 'send-to', target: named.name } };
    }
    const whole = replyRoute(request);
    const read = whole ? { before: '', reply: whole } : trailing ? trailingReply(request) : null;
    // "Send it to <this very session>".
    return read?.reply.kind === 'send-to' && isTarget(read.reply.target) ? { ...read, reply: { kind: 'after' } } : read;
  }

  const isTarget = (name: string): boolean => name.toLowerCase() === target.title.trim().toLowerCase();

  async function ask(compose: (tag: string) => string, given: AskOptions): Promise<string> {
    const opts_: AskOptions = { ...given, composeFor: given.composeFor ?? ((_words, tag) => compose(tag)) };
    const request = given.request ?? '';
    const s = deps.session(target.sessionId);
    const problem = !s || !s.terminalId || s.status === SESSION_STATUS.ENDED ? 'not_running' as const
      : !given.isLocal && !s.remoteVisible ? 'not_shared' as const : null;
    const status = s?.status ?? '';
    const busy = flights.length > 0 || IN_TURN.has(status);
    const read = readReply(request, opts_, held !== '' || busy);
    if (problem) {
      // A restart takes the session away for a moment: the words wait for it.
      held = joinSaid(held, flat(read ? read.before : request));
      throw new BrainError(problem, undefined, held === '' ? spoken[problem] : `${spoken[problem]} I kept what you said.`);
    }
    if (read) {
      held = joinSaid(held, flat(read.before));
      if (held === '' && read.reply.kind === 'after' && flights.some((f) => f.state === 'waiting')) return `It goes when ${target.title} finishes.`;
      if (held === '') held = pull('waiting');
      const nothing = held === '' ? aboutNothing(read.reply, status, busy) : null;
      if (nothing !== null) return nothing;
      if (held !== '') return carryOut(read.reply, opts_, status, busy);
    }
    // A route said first ("queue, check the logs") goes there whatever the session is doing.
    const lead = idea ? leadingRoute(flat(request)) : null;
    if (lead && lead.route.kind !== 'after' && lead.route.kind !== 'interrupt') return place(lead.route, lead.text, opts_);
    asking = false;
    const had = held !== '';
    const words = joinSaid(held, flat(request));
    if (AT_DIALOG.has(status)) {
      held = words;
      return refuse('at_dialog', spoken.at_dialog);
    }
    if (busy) {
      held = words;
      return refuse('busy', !idea ? spoken.busy : had ? addedToKept(target.title) : spoken.busy_routes);
    }
    held = '';
    return type(words, opts_, 'now');
  }

  return {
    waiting: () => [...flights.filter((f) => f.state === 'waiting').map((f) => f.words), ...placing, held].reduce(joinSaid, ''),
    ask,
  };
}
