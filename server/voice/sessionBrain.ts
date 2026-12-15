// sessionBrain.ts — a voice call to one session (Dec 2 2026): what the person says goes to that session itself, not to
// the Voice central.
//
// The same brain as a Voice-central call (brain.ts: type the line through the shared prompt submitter, wait for the
// turn to end, read the reply from the transcript), with the session fixed and three rules of its own:
//   - a session waiting on a dialog is never typed into: the person answers it on a screen, never by voice;
//   - a session mid-turn is not typed into at once: the call says it is busy and keeps the request, and the person's
//     next words choose: "after" (sent now; the CLI holds it until its turn ends) or "interrupt" (Esc, then sent);
//     anything else drops the kept request and is a new one;
//   - only Claude Code and Codex sessions can be called: their replies are read from their transcripts.
// There is no central here, so none of the central's tools, ledger or confirm cards: the session does only what a
// typed prompt makes it do, which is what the caller may already do from its Send box.

import { SESSION_STATUS } from '../constants.js';
import { BrainError, createBrain, type AskOptions, type Brain, type BrainDeps, type BrainSession } from './brain.js';
import { busyOptions, leadingRoute, replyRoute, type IdeaRoute } from './ideaRoute.js';

/** Statuses that mean the session is in its turn: a new line would cut into it, or wait behind it. */
const IN_TURN: ReadonlySet<string> = new Set([SESSION_STATUS.WORKING, SESSION_STATUS.PROMPTING]);

/** Statuses where the CLI shows a question: an Enter would answer it. */
const AT_DIALOG: ReadonlySet<string> = new Set([SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT]);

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

export interface SessionBrainDeps extends Omit<BrainDeps, 'centrals' | 'preferredCentralId' | 'sessionOfCentral'> {
  /** The session now, or null once it is gone. */
  session(sessionId: string): BrainSession | null;
  /**
   * A new idea's other routes (Dec 15 2026, ideaRoute.ts): queue, new session, send to another session, note, agenda.
   * Answers what the call says. Absent: only "after" and "interrupt", as before.
   */
  idea?(route: Exclude<IdeaRoute, { kind: 'after' | 'interrupt' }>, text: string, sessionId: string, isLocal: boolean): Promise<string>;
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
    at_dialog: `${title} is waiting on a question on the screen. Answer it there, then ask me again.`,
  };
}

export function createSessionBrain(deps: SessionBrainDeps, target: SessionTarget, opts: { turnTimeoutMs?: number } = {}): Brain {
  const spoken = spokenFor(target.title);
  const inner = createBrain({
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
  /** The request kept while the session was busy, waiting for the person's choice of where it goes. */
  let held: { compose: (tag: string) => string; request: string } | null = null;
  const idea = deps.idea;

  return {
    ask(compose, ask: AskOptions) {
      const s = deps.session(target.sessionId);
      if (!s || !s.terminalId || s.status === SESSION_STATUS.ENDED) {
        held = null;
        return Promise.reject(new BrainError('not_running', undefined, spoken.not_running));
      }
      if (!ask.isLocal && !s.remoteVisible) {
        held = null;
        return Promise.reject(new BrainError('not_shared', undefined, spoken.not_shared));
      }
      const kept = held;
      held = null;
      if (idea) {
        // The reply to "it is busy" names where the kept request goes; anything else is a new request.
        const reply = kept && ask.request ? replyRoute(ask.request) : null;
        if (kept && reply) {
          if (reply.kind === 'after' || reply.kind === 'interrupt') {
            return inner.ask(kept.compose, { ...ask, mode: reply.kind === 'interrupt' ? 'interrupt' : 'now' });
          }
          return idea(reply, kept.request, target.sessionId, ask.isLocal);
        }
        // A route said first ("queue, check the logs") goes there whatever the session is doing.
        const lead = ask.request ? leadingRoute(ask.request) : null;
        if (lead && lead.route.kind !== 'after' && lead.route.kind !== 'interrupt') return idea(lead.route, lead.text, target.sessionId, ask.isLocal);
      } else {
        const choice = kept && ask.request ? busyChoice(ask.request) : null;
        if (kept && choice) return inner.ask(kept.compose, { ...ask, mode: choice === 'interrupt' ? 'interrupt' : 'now' });
      }
      if (AT_DIALOG.has(s.status)) return Promise.reject(new BrainError('at_dialog', undefined, spoken.at_dialog));
      if (IN_TURN.has(s.status)) {
        held = { compose, request: ask.request ?? '' };
        return Promise.reject(new BrainError('busy', undefined, idea && ask.request ? spoken.busy_routes : spoken.busy));
      }
      return inner.ask(compose, ask);
    },
  };
}
