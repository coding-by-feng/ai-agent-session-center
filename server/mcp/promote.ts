// promote.ts — may a session that already runs become a Global central, and how is its conversation brought along?
// (POST /api/sessions/:id/make-global-central, Jan 2 2027)
//
// A central's token reaches its agent only in the environment of the PTY it starts in (launch.ts), so a running
// agent cannot be given one: the session is relaunched in a fresh terminal on the same card (sessionRestart.ts).
// The relaunch stops the agent, so what would lose the conversation is refused here, before anything is touched:
// the CLI's own file of it must be on this disk, and it is resumed in the folder it is filed under.
//
// Who may ask (this Mac, never a central) is the route's to check, and `prepareCentralLaunch` checks the first again.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Session } from '../../src/types/session.js';
import { agentKindOfCommand, agentLabel } from '../../src/lib/agentKinds.js';
import { codexRolloutOnDisk, findCodexRollout } from '../codexRollout.js';
import { findTranscriptFile } from '../extractPreviousAnswer.js';
import { expandHome } from '../mobile/homeFolders.js';
import { bareCliCommand, centralCliOf } from './centralLaunch.js';

export type PromotionPlan =
  /** `workingDir`: where the conversation is resumed; absent for the folder a restart would use. */
  | { ok: true; resumeId: string; workingDir?: string }
  | { ok: false; status: 400 | 409; error: string };

export interface PromotionDeps {
  /** Is another card keyed by this conversation id? Every hook that names it goes to that card (sessionMatcher). */
  heldByAnotherCard: (resumeId: string) => boolean;
  isTerminalLive: (terminalId: string) => boolean;
  isLocalHost: (host: string) => boolean;
  /** restartGuard's `relaunchLosesNothing`: an agent with no conversation yet, for which a fresh start is the same. */
  losesNothing: (session: Session, line: string) => boolean;
  /** Whether the CLI can be asked for this conversation by id (an OpenCode id has a shape of its own). */
  canResumeById: (line: string, resumeId: string) => boolean;
}

/** A Claude or Codex conversation id, and nothing else. */
const CONVERSATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refuse = (status: 400 | 409, error: string): PromotionPlan => ({ ok: false, status, error });

/** The card's launch line, whatever kept it. */
export const launchLineOf = (session: Pick<Session, 'startupCommand' | 'sshCommand' | 'sshConfig'>): string =>
  session.startupCommand || session.sshCommand || session.sshConfig?.command || '';

/**
 * `resumeId`: the session's own conversation, or null for a fork whose own is not known (`forkParentIdOf`): its
 * agent reports under the id it was forked from, and resuming that would put two agents on its origin's transcript.
 */
export async function planPromotion(session: Session, resumeId: string | null, deps: PromotionDeps): Promise<PromotionPlan> {
  if (session.central) {
    return refuse(409, session.central.kind === 'global'
      ? 'This session is already a Global central'
      : `This session is already a central (${session.central.kind}), and stays one`);
  }
  if (session.isFloating) return refuse(409, 'A popup can’t be a central. Start from the session it belongs to');
  const host = session.sshConfig?.host;
  if (host && !deps.isLocalHost(host)) {
    return refuse(400, 'A central session runs on this Mac only, and this session is on a remote host');
  }
  if (!session.terminalId || !deps.isTerminalLive(session.terminalId)) {
    return refuse(409, session.status === 'ended'
      ? 'This session has ended. Resume it first, then make it a Global central'
      : 'This session has no terminal in AASC. Close it where it runs and resume it here first');
  }
  const line = bareCliCommand(launchLineOf(session));
  const cli = centralCliOf(line);
  if (cli === null) return refuse(400, 'Only a Claude, Codex or OpenCode session can be a central');
  if (resumeId === null) {
    return refuse(409, 'This fork has no conversation id of its own yet, so it can’t be resumed by itself');
  }
  if (deps.heldByAnotherCard(resumeId)) {
    return refuse(409, 'This session’s conversation belongs to another card in AASC, so the two would be mixed up. Close that card first');
  }

  if (deps.losesNothing(session, line)) return { ok: true, resumeId };
  const gone = refuse(409, `This session’s saved ${agentLabel(agentKindOfCommand(line) ?? 'claude')} conversation was not found on this Mac, so a relaunch could lose it. If it is new, send it a message first`);
  if (cli === 'opencode') return deps.canResumeById(line, resumeId) ? { ok: true, resumeId } : gone;
  if (!CONVERSATION_ID_RE.test(resumeId)) return gone;
  if (cli === 'codex') {
    return codexRolloutOnDisk(resumeId) || (await findCodexRollout(resumeId)) !== null ? { ok: true, resumeId } : gone;
  }
  // `claude --resume` looks in the folder it starts in: the card's (where the agent is now), else where it was launched.
  // One that is gone would start it in the home folder, where the conversation is not.
  const folders = [session.projectPath, session.sshConfig?.workingDir]
    .filter((dir): dir is string => !!dir)
    .map((dir) => expandHome(dir, homedir()));
  const workingDir = folders.find((dir) => existsSync(dir) && findTranscriptFile(resumeId, dir) !== null);
  return workingDir === undefined ? gone : { ok: true, resumeId, workingDir };
}
