// ideaActions.ts — carrying out where a new idea said on a call goes (ideaRoute.ts, Dec 15 2026), and the line the
// call says back. A remote caller (the phone) reaches only the sessions it may see, as everywhere else; a new session
// opens in the called session's own folder with its own agent, filed into its room or sub-room.

import { typedText, wordsOf, type CallRow } from './callRows.js';
import type { IdeaRoute } from './ideaRoute.js';

/** What the actions read of a session. */
export interface IdeaSession {
  sessionId: string;
  terminalId: string | null;
  title: string;
  status: string;
  projectPath: string;
  cli: 'claude' | 'codex' | null;
  roomId: string | null;
}

export type FileOutcome = 'filed' | 'later' | 'failed';

export interface IdeaActionDeps {
  /** Every live session this caller may see (shared ones for a remote caller). */
  visibleSessions(isLocal: boolean): IdeaSession[];
  /** One prompt in a session's queue, paused. */
  queue(sessionId: string, text: string): Promise<boolean>;
  /** The call's rows at the end of a session's queue, switched on, all or none; `held`: that queue sends nothing now. */
  queueRows(sessionId: string, rows: readonly CallRow[]): Promise<{ ok: boolean; held: boolean }>;
  note(sessionId: string, text: string): Promise<boolean>;
  agenda(title: string, description: string | null): Promise<boolean>;
  /** Type it into an idle session now. */
  type(session: IdeaSession, text: string): Promise<boolean>;
  /**
   * A new session in `from`'s folder with its agent; its terminal id, or null when AASC refused. A remote caller is held
   * to the phone's own launch rule (a folder under home, not agent config).
   */
  open(from: IdeaSession, title: string, isLocal: boolean): Promise<string | null>;
  file(terminalId: string, roomId: string): Promise<FileOutcome>;
  /** Types `text` into the new session once it has started (in the background), else queues it there. */
  whenStarted(terminalId: string, text: string): void;
  roomLabel(roomId: string): string | null;
  /** Told when the idea went nowhere, so the call keeps its words (Dec 27 2026). */
  notTaken?(): void;
}

/** Statuses where a session takes a prompt at once. */
const READY: ReadonlySet<string> = new Set(['idle', 'waiting']);

/** The longest title a new session or agenda task gets from the idea's words. */
export const IDEA_TITLE_MAX = 60;

export function ideaTitle(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= IDEA_TITLE_MAX) return flat;
  const head = flat.slice(0, IDEA_TITLE_MAX - 1);
  const space = head.lastIndexOf(' ');
  return `${space > 20 ? head.slice(0, space) : head}…`;
}

/** Sessions whose title matches what was said: an exact title first, else those that contain it. */
export function matchSessions(sessions: readonly IdeaSession[], name: string): IdeaSession[] {
  const want = name.toLowerCase().trim();
  if (want === '') return [];
  const exact = sessions.filter((s) => s.title.toLowerCase() === want);
  if (exact.length > 0) return exact;
  return sessions.filter((s) => s.title.toLowerCase().includes(want));
}

const said = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;

/**
 * Sends the rows where `route` says, from the called session `from`. Answers what the call says. Never throws: a
 * failure is said too. `send` and `interrupt` are the session brain's own and never reach here.
 */
export async function runIdea(route: IdeaRoute, rows: readonly CallRow[], from: IdeaSession, isLocal: boolean, deps: IdeaActionDeps): Promise<string> {
  const no = (said: string): string => { deps.notTaken?.(); return said; };
  // A note and the agenda take the words alone; a prompt elsewhere also names the files.
  const words = wordsOf(rows);
  const text = rows.map((r) => typedText(r)).join(' ');
  try {
    switch (route.kind) {
      case 'queue': {
        const { ok, held } = await deps.queueRows(from.sessionId, rows);
        if (!ok) return no(`I could not add that to ${from.title}'s queue.`);
        const many = rows.length > 1;
        const what = many ? `${rows.length} prompts are` : 'It is';
        if (held) return `${what} in ${from.title}'s Queue panel. That queue is paused, so nothing is sent until you resume it.`;
        return `${what} in ${from.title}'s Queue panel. ${many ? 'They go one after another, each when a turn ends.' : 'It goes when the turn ends.'}`;
      }
      case 'note':
        return (await deps.note(from.sessionId, words)) ? `Noted on ${from.title}.` : no(`I could not save that note.`);
      case 'agenda':
        return (await deps.agenda(ideaTitle(words), words.length > IDEA_TITLE_MAX ? words : null))
          ? 'Added to your agenda.'
          : no('I could not add that to your agenda.');
      case 'send-to': {
        const others = deps.visibleSessions(isLocal).filter((s) => s.sessionId !== from.sessionId && s.status !== 'ended');
        const found = matchSessions(others, route.target);
        if (found.length === 0) return no(`I can't find a session called ${route.target}. Nothing was sent.`);
        if (found.length > 1) return no(`Which one: ${said(found.slice(0, 3).map((s) => s.title))}? Nothing was sent.`);
        const to = found[0];
        if (to.terminalId !== null && READY.has(to.status) && (await deps.type(to, text))) return `Sent to ${to.title}.`;
        return (await deps.queue(to.sessionId, text))
          ? `${to.title} is busy, so I queued it there, paused.`
          : no(`I could not send that to ${to.title}.`);
      }
      case 'new-session': {
        if (from.cli === null || from.projectPath === '') return no(`I can only start a new session beside a Claude Code or Codex session.`);
        const terminalId = await deps.open(from, ideaTitle(words), isLocal);
        if (terminalId === null) return no('AASC did not start a new session. Nothing was sent.');
        deps.whenStarted(terminalId, text);
        if (from.roomId === null) return 'Started a new session for it. It gets the idea once it is up.';
        const filed = await deps.file(terminalId, from.roomId);
        const where = deps.roomLabel(from.roomId) ?? 'its room';
        if (filed === 'filed') return `Started a new session in ${where}. It gets the idea once it is up.`;
        if (filed === 'later') return `Started a new session. It goes into ${where} once AASC's window is open, and gets the idea once it is up.`;
        return 'Started a new session for it, but I could not file it into the room. It gets the idea once it is up.';
      }
      default:
        return no('I did not catch where that should go.');
    }
  } catch {
    return no('Something went wrong, so that was not sent.');
  }
}
