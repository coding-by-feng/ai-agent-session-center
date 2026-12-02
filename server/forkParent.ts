// forkParent.ts — which conversation a fork of a card continues from (Dec 1 2026).
//
// A fork's agent reports its hooks under the session id it was forked FROM, so the fork's card stays keyed by its
// terminal (`term-…`, see sessionMatcher's fork routing). Forking that card fell back to `claude --continue
// --fork-session` (`codex fork --last`), which takes the newest conversation in the folder: often the origin's,
// or another session's. The card's own conversation is known only when its transcript is named after an id other
// than the one it was forked from; otherwise there is nothing safe to fork and the answer is null.
import { existsSync } from 'fs';
import type { Session } from '../src/types/session.js';

type ForkSource = Pick<Session, 'sessionId' | 'launchResumeId' | 'isFork' | 'transcriptPath' | 'startupCommand' | 'sshCommand' | 'sshConfig'>;

const SYNTHETIC_ID = /^(?:term|pty)-/;
/** `<uuid>.jsonl` (Claude) or `rollout-<time>-<uuid>.jsonl` (Codex). */
const TRANSCRIPT_ID = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i;
/** The id a fork line names: `claude --resume '<id>' … --fork-session`, `codex … fork '<id>'`. */
const FORKED_FROM = /(?:--resume|-r|\bfork)[\s=]+['"]?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/gi;
const FORK_LINE = /--fork-session\b|\bcodex\b.*\sfork\s/;

const isRemote = (host: string | undefined): boolean => !!host && host !== 'localhost' && host !== '127.0.0.1';

/** The id to fork this card by, or null when its own conversation is not known. */
export function forkParentIdOf(session: ForkSource, exists: (path: string) => boolean = existsSync): string | null {
  // resumableIdOf (sessionStore.ts), which cannot be imported here without opening the database.
  const id = SYNTHETIC_ID.test(session.sessionId) && session.launchResumeId ? session.launchResumeId : session.sessionId;
  if (!session.isFork) return id;
  const lines = [session.startupCommand, session.sshCommand, session.sshConfig?.command].filter((line): line is string => !!line);
  const forked = lines.some((line) => FORK_LINE.test(line));
  const origins = lines.flatMap((line) => [...line.matchAll(FORKED_FROM)].map((match) => match[1].toLowerCase()));
  // The id the line forked from is the origin's, even on the fork's own card: with the origin's card gone, the matcher
  // re-keys the fork to it. A line that names no id (`--continue`) says nothing about which id is the fork's own.
  const isOwn = (candidate: string): boolean => !forked || (origins.length > 0 && !origins.includes(candidate.toLowerCase()));
  if (!SYNTHETIC_ID.test(id) && isOwn(id)) return id;
  const own = TRANSCRIPT_ID.exec(session.transcriptPath ?? '')?.[1].toLowerCase();
  if (!own || !isOwn(own)) return null;
  return isRemote(session.sshConfig?.host) || exists(session.transcriptPath ?? '') ? own : null;
}
