// sessionBrain.ts — a voice call to one session (Dec 2 2026): what the person says goes to that session itself, not to
// the Voice central.
//
// The same brain as a Voice-central call (brain.ts: type the line through the shared prompt submitter, wait for the
// turn to end, read the reply from the transcript), with the session fixed and three rules of its own:
//   - a session waiting on a dialog is never typed into: the person answers it on a screen, never by voice;
//   - a session mid-turn (or still on this call's last question) is not typed into at once: the call says it is busy and
//     keeps the words as a row (callRows.ts, Jan 2 2027), each thing said its own, with what was added for it. The call
//     screen edits, reorders and deletes them; by button or voice they go to the session's Queue panel ("queue it") or
//     straight to the session ("send it"). "Interrupt" (Esc, then sent) and ideaRoute.ts's other places still work;
//   - a question about the rows or the queue ("have you queued it?") is answered here and never kept;
//   - only Claude Code and Codex sessions can be called: their replies are read from their transcripts.
// There is no central here, so none of the central's tools, ledger or confirm cards: the session does only what a
// typed prompt makes it do, which is what the caller may already do from its Send box.

import { SESSION_STATUS } from '../constants.js';
import { AT_DIALOG, BrainError, createBrain, IN_TURN, type AskOptions, type Brain, type BrainDeps, type BrainSession } from './brain.js';
import { filesOf, inOrderOf, messageOf, putBackRows, ROW_TEXT_MAX, withFiles, wordsOf, type CallRow } from './callRows.js';
import type { CallAttachment } from './callAttach.js';
import { aascQuestion, addedToKept, busyOptions, leadingRoute, replyRoute, sessionAnswer, trailingReply, type AascQuestion, type IdeaRoute, type ReplyRoute } from './ideaRoute.js';
import { SESSION_REQUEST_MAX } from './voiceText.js';

export type BusyChoice = 'send' | 'interrupt';

/** The person's answer to "it is busy", in their own words; null when they said something else. */
export function busyChoice(said: string): BusyChoice | null {
  const t = said.toLowerCase();
  if (/\b(interrupt|stop (it|that|the turn)|cancel (it|that)|right now|ask (it )?now)\b/.test(t)) return 'interrupt';
  if (/\b(send (it|that|them|now)|after|afterwards|wait|queue|later|when (it'?s|it is) (done|finished))\b/.test(t)) return 'send';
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

type PlaceRoute = Exclude<IdeaRoute, { kind: 'send' | 'interrupt' }>;

/** What became of an idea: `done` false when it went nowhere, so the call keeps its words. */
export interface IdeaAnswer {
  said: string;
  done: boolean;
}

/** A session call's brain also says what has not reached the session yet. */
export interface SessionBrain extends Brain {
  /** The person's words still waiting, joined; '' when there are none. */
  waiting(): string;
  /** The same as rows, in the order they go; `sending`: on their way, so no longer theirs to change. */
  rows(): readonly (CallRow & { sending: boolean })[];
  /** New words for a row; false when it is gone. */
  edit(id: string, text: string): boolean;
  /** Takes a row out and answers it; null when it is gone. */
  remove(id: string): CallRow | null;
  reorder(ids: readonly string[]): void;
  /** How many things were said so far; with `addTo`, a slow upload finds the words it was begun for. */
  said(): number;
  /** Puts a file on the first thing said after `since`, if it is still kept here; false: it waits for the next words. */
  addTo(since: number, file: CallAttachment): boolean;
  /** Why the rows can't go there now, as the call would say it; null when they can. */
  refusal(to: RowsTo, isLocal: boolean): string | null;
  /** Every row, sent as "queue it" or "send it" would; answers what the call says. Throws BrainError. */
  sendRows(to: RowsTo, ask: AskOptions): Promise<string>;
}

/** The two things to do with the rows: the session's Queue panel, or the session itself. */
export type RowsTo = 'queue' | 'session';

export interface SessionBrainDeps extends Omit<BrainDeps, 'centrals' | 'preferredCentralId' | 'sessionOfCentral'> {
  /** The session now, or null once it is gone. */
  session(sessionId: string): BrainSession | null;
  /**
   * A new idea's other routes (Dec 15 2026, ideaRoute.ts): queue, new session, send to another session, note, agenda.
   * Answers what the call says. Absent: only "send it" and "interrupt".
   */
  idea?(route: PlaceRoute, rows: readonly CallRow[], sessionId: string, isLocal: boolean): Promise<IdeaAnswer>;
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
    busy: `${title} is still working on its turn. Say "send it" to send this now, or "interrupt" to stop its turn first.`,
    busy_routes: busyOptions(title),
    at_dialog: `${title} is waiting on a question on the screen. Answer it there, then say "send it" for what you just said.`,
  };
}

/** One line, no control characters: a row is typed into a terminal. */
const flat = (said: string): string => said.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();

const TOO_LONG = 'That is too long for one message.';

/** The same answer said again this soon, with nothing new kept, is about what was just done. */
const SAID_AGAIN_MS = 60_000;

/**
 * A question of this call: `waiting` behind another, being `typed`, `queued` in the CLI behind a running turn, or
 * `started`: the session works on it.
 */
interface Flight {
  id: number;
  stop: AbortController;
  rows: readonly CallRow[];
  state: 'waiting' | 'typed' | 'queued' | 'started';
}

const NO_ROWS: readonly CallRow[] = [];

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
  let held = NO_ROWS;
  /** On their way to an idea route (another session, the queue, a note…). */
  let placing: readonly (readonly CallRow[])[] = [];
  let flights: readonly Flight[] = [];
  let flightSeq = 0;
  let rowSeq = 0;
  /** "Send it to…" with no name, or a name that fits none or several, was answered "which session?". */
  let asking = false;
  /** The last answer carried out, until the session speaks again. */
  let done: { reply: ReplyRoute; said: string; at: number } | null = null;
  const { idea } = deps;

  const refuse = (code: 'busy' | 'at_dialog', said: string | undefined): Promise<never> => Promise.reject(new BrainError(code, undefined, said));

  /** The words said now as a row, with what was added on the call screen for them; none for no words. */
  function rowsFor(text: string, ask: AskOptions): readonly CallRow[] {
    if (text === '') return NO_ROWS;
    rowSeq += 1;
    return [{ id: `row${rowSeq}`, text, files: ask.takeFiles?.() ?? [] }];
  }

  /** Types the rows as one message: now, or once the question before them is over. Rows not taken are kept again. */
  async function type(rows: readonly CallRow[], ask: AskOptions, mode: 'now' | 'interrupt'): Promise<string> {
    flightSeq += 1;
    const id = flightSeq;
    const stop = new AbortController();
    flights = [...flights, { id, stop, rows, state: 'waiting' }];
    const now = (state: Flight['state']): void => { flights = flights.map((f) => (f.id === id ? { ...f, state } : f)); };
    const compose = ask.composeFor as NonNullable<AskOptions['composeFor']>;
    try {
      const answer = await line.ask((tag) => {
        now('typed');
        return compose(messageOf(rows), tag, filesOf(rows));
      }, {
        ...ask,
        mode,
        // It can wait behind another prompt for a while: a session no longer shared with this caller stops it.
        mayDrive: () => ask.isLocal || deps.session(target.sessionId)?.remoteVisible === true,
        onTaken: now,
        // Given up for "interrupt" while it was being typed, and then not taken: it never ran, so it is kept.
        onNotTaken: (typed) => {
          if (!stop.signal.aborted || typed) return;
          held = putBackRows(held, rows);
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
      held = putBackRows(held, rows);
      throw new BrainError(err.code, err.detail, `${err.spoken} I kept what you said: say "send it" to try again.`);
    } finally {
      flights = flights.filter((f) => f.id !== id);
    }
  }

  /** Takes back the rows of the questions in these states, in the order they were said. */
  function pull(...states: Flight['state'][]): readonly CallRow[] {
    const taken = flights.filter((f) => states.includes(f.state));
    flights = flights.filter((f) => !taken.includes(f));
    for (const f of taken) f.stop.abort();
    return taken.flatMap((f) => f.rows);
  }

  async function place(route: PlaceRoute, rows: readonly CallRow[], ask: AskOptions): Promise<string> {
    placing = [...placing, rows];
    let answer: IdeaAnswer;
    try {
      answer = await (idea as NonNullable<typeof idea>)(route, rows, target.sessionId, ask.isLocal);
    } catch {
      answer = { said: 'Something went wrong, so that was not sent.', done: false };
    }
    placing = placing.filter((p) => p !== rows);
    if (answer.done) {
      // A note or an agenda task holds no files: they wait for the next thing said.
      if (route.kind === 'note' || route.kind === 'agenda') ask.putBackFiles?.(filesOf(rows));
      done = { reply: route, said: answer.said, at: Date.now() };
      return answer.said;
    }
    held = putBackRows(held, rows);
    asking = route.kind === 'send-to';
    return `${answer.said} I still have what you said.`;
  }

  /** An answer with nothing kept for it to be about; null: it is the person's words to the session after all. */
  function aboutNothing(reply: ReplyRoute, status: string, busy: boolean): Promise<string> | string | null {
    if (placing.length > 0) return reply.kind === 'cancel' ? 'It is already on its way, so I can not stop it.' : 'I am passing that on now. One moment.';
    if (done && JSON.stringify(done.reply) === JSON.stringify(reply) && Date.now() - done.at < SAID_AGAIN_MS) return 'That is already done.';
    if (AT_DIALOG.has(status)) return refuse('at_dialog', spoken.at_dialog);
    if (!busy) return null;
    return `Nothing you said is waiting, so I did nothing.${reply.kind === 'interrupt' ? ` To stop ${target.title}, press Escape on its screen.` : ''}`;
  }

  function carryOut(reply: ReplyRoute, ask: AskOptions, status: string, busy: boolean): Promise<string> | string {
    if (reply.kind === 'which') {
      asking = true;
      return 'Which session? Say "send it to" and its name, or "this session". I still have what you said.';
    }
    if ((reply.kind === 'send' || reply.kind === 'interrupt') && AT_DIALOG.has(status)) return refuse('at_dialog', spoken.at_dialog);
    if (reply.kind === 'send' && tooLong()) return `${TOO_LONG} Say "queue it" instead.`;
    asking = false;
    // Added after the last thing said: it goes with that one.
    const rows = reply.kind === 'cancel' ? held : withFiles(held, ask.takeFiles?.() ?? []);
    held = NO_ROWS;
    if (reply.kind !== 'cancel' && reply.kind !== 'send' && reply.kind !== 'interrupt') return place(reply, rows, ask);
    done = { reply, said: '', at: Date.now() };
    if (reply.kind === 'cancel') return placing.length > 0 ? 'Dropped. What you said before that is already on its way.' : 'Dropped. Nothing was sent.';
    if (reply.kind === 'send') {
      if (busy) ask.onAccepted?.(`I am sending that to ${target.title}. It gets to it after what it is doing now.`);
      // The CLI holds it behind the turn it is in, so this call's own question needs no waiting for.
      if (IN_TURN.has(status) && flights.length > 0 && flights.every((f) => f.state === 'queued' || f.state === 'started')) line = newLine();
      return type(rows, ask, 'now');
    }
    // Esc and the words now: a question of this call still with the session is given up for them.
    // What the CLI had only queued behind the turn goes along: Esc takes it out of there.
    const all = [...pull('waiting', 'queued'), ...rows];
    for (const f of flights) f.stop.abort();
    flights = [];
    line = newLine();
    return type(all, ask, 'interrupt');
  }

  const tooLong = (): boolean => messageOf(held).length > SESSION_REQUEST_MAX;

  /** What was said, as an answer about kept words: `before` is what came first in the same breath. */
  function readReply(request: string, ask: AskOptions, trailing: boolean): { before: string; reply: ReplyRoute } | null {
    if (!idea) {
      const choice = held.length > 0 ? busyChoice(request) : null;
      return choice ? { before: '', reply: { kind: choice } } : null;
    }
    if (asking && held.length > 0) {
      const named = sessionAnswer(request);
      if (named && 'here' in named) return { before: '', reply: { kind: 'send' } };
      if (named && isTarget(named.name)) return { before: '', reply: { kind: 'send' } };
      if (named && deps.named?.(named.name, ask.isLocal)) return { before: '', reply: { kind: 'send-to', target: named.name } };
    }
    const whole = replyRoute(request);
    const read = whole ? { before: '', reply: whole } : trailing ? trailingReply(request) : null;
    // "Send it to <this very session>".
    return read?.reply.kind === 'send-to' && isTarget(read.reply.target) ? { ...read, reply: { kind: 'send' } } : read;
  }

  const isTarget = (name: string): boolean => name.toLowerCase() === target.title.trim().toLowerCase();

  /** The session now, and why it can't be reached at all. */
  function look(isLocal: boolean): { status: string; busy: boolean; problem: 'not_running' | 'not_shared' | null } {
    const s = deps.session(target.sessionId);
    const status = s?.status ?? '';
    return {
      status,
      busy: flights.length > 0 || IN_TURN.has(status),
      // Shared first: whether a session this caller may not see still runs is not theirs to know.
      problem: s && !isLocal && !s.remoteVisible ? 'not_shared'
        : !s || !s.terminalId || s.status === SESSION_STATUS.ENDED ? 'not_running' : null,
    };
  }

  /** Answers a question about the rows or the queue, from what this call knows. */
  function answerQuestion(asked: AascQuestion): string {
    const n = held.length;
    const waitingHere = n === 0 ? 'Nothing you said is waiting on this call.'
      : `${n === 1 ? 'One thing is' : `${n} things are`} waiting on the call screen, under "Not sent yet". Say "queue it" or "send it".`;
    if (asked === 'where') return `${target.title}'s queue is the Queue panel on its session page. ${waitingHere}`;
    if (asked === 'waiting') return waitingHere;
    if (placing.length > 0) return 'I am passing it on now. One moment.';
    const last = done && done.reply.kind !== 'cancel' ? done : null;
    if (n > 0) return `Not yet. ${waitingHere}`;
    if (!last) return waitingHere;
    return last.said === '' ? `Yes, I sent it to ${target.title}.` : `Yes. ${last.said}`;
  }

  async function ask(compose: (tag: string) => string, given: AskOptions): Promise<string> {
    const opts_: AskOptions = { ...given, composeFor: given.composeFor ?? ((_words, tag) => compose(tag)) };
    const request = given.request ?? '';
    const { status, busy, problem } = look(given.isLocal);
    const asked = idea && (held.length > 0 || busy || (done && Date.now() - done.at < SAID_AGAIN_MS)) ? aascQuestion(request) : null;
    if (asked) return answerQuestion(asked);
    const read = readReply(request, opts_, held.length > 0 || busy);
    if (problem) {
      // A restart takes the session away for a moment: the words wait for it.
      held = [...held, ...rowsFor(flat(read ? read.before : request), opts_)];
      throw new BrainError(problem, undefined, held.length === 0 ? spoken[problem] : `${spoken[problem]} I kept what you said.`);
    }
    if (read) {
      held = [...held, ...rowsFor(flat(read.before), opts_)];
      if (held.length === 0 && read.reply.kind === 'send' && flights.some((f) => f.state === 'waiting')) return `It goes as soon as ${target.title} can take it.`;
      if (held.length === 0) held = pull('waiting');
      const nothing = held.length === 0 ? aboutNothing(read.reply, status, busy) : null;
      if (nothing !== null) return nothing;
      if (held.length > 0) return carryOut(read.reply, opts_, status, busy);
    }
    // A route said first ("queue, check the logs") goes there whatever the session is doing.
    const lead = idea ? leadingRoute(flat(request)) : null;
    if (lead && lead.route.kind !== 'send' && lead.route.kind !== 'interrupt') return place(lead.route, rowsFor(lead.text, opts_), opts_);
    asking = false;
    const had = held.length;
    const rows = [...held, ...rowsFor(flat(request), opts_)];
    if (AT_DIALOG.has(status)) {
      held = rows;
      return refuse('at_dialog', spoken.at_dialog);
    }
    if (busy) {
      held = rows;
      return refuse('busy', !idea ? spoken.busy : had > 0 ? addedToKept(rows.length) : spoken.busy_routes);
    }
    held = NO_ROWS;
    return type(rows, opts_, 'now');
  }

  const shown = (rows: readonly CallRow[], sending: boolean): (CallRow & { sending: boolean })[] => rows.map((r) => ({ ...r, sending }));

  return {
    waiting: () => wordsOf([...flights.filter((f) => f.state === 'waiting').flatMap((f) => f.rows), ...placing.flat(), ...held]),
    rows: () => [
      ...shown(flights.filter((f) => f.state === 'waiting' || f.state === 'typed').flatMap((f) => f.rows), true),
      ...shown(placing.flat(), true),
      ...shown(held, false),
    ],
    edit(id, text) {
      const words = flat(text).slice(0, ROW_TEXT_MAX);
      if (words === '' || !held.some((r) => r.id === id)) return false;
      held = held.map((r) => (r.id === id ? { ...r, text: words } : r));
      return true;
    },
    remove(id) {
      const row = held.find((r) => r.id === id) ?? null;
      held = held.filter((r) => r.id !== id);
      return row;
    },
    reorder(ids) { held = inOrderOf(held, ids); },
    said: () => rowSeq,
    addTo(since, file) {
      const id = `row${since + 1}`;
      if (!held.some((r) => r.id === id)) return false;
      held = held.map((r) => (r.id === id ? { ...r, files: [...r.files, file] } : r));
      return true;
    },
    refusal(to, isLocal) {
      const { status, problem } = look(isLocal);
      if (problem) return spoken[problem] ?? null;
      if (held.length === 0) return 'Nothing is waiting.';
      if (to === 'session' && tooLong()) return `${TOO_LONG} Use Queue all, or delete some.`;
      return to === 'session' && AT_DIALOG.has(status) ? `${target.title} is waiting on a question on the screen. Answer it there first.` : null;
    },
    async sendRows(to, given) {
      const { status, busy, problem } = look(given.isLocal);
      if (problem) throw new BrainError(problem, undefined, spoken[problem]);
      if (held.length === 0) return 'Nothing is waiting.';
      return carryOut({ kind: to === 'queue' ? 'queue' : 'send' }, given, status, busy);
    },
    ask,
  };
}
