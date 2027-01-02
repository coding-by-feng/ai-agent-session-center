/**
 * @module sessionMatcher
 * 5-priority session matching system that maps incoming hook events to existing sessions.
 * Priorities: pendingResume > agent_terminal_id > workDir link > path scan > PID
 * fallback > terminal adoption.
 * Also detects hook source (terminal type) from environment variables.
 */
import { tryLinkByWorkDir, getTerminalByPtyChild, consumePendingLink } from './sshManager.js';
import { hookCliOf, isOtherAgent } from './agentCli.js';
import { EVENT_TYPES, SESSION_STATUS, ANIMATION_STATE } from './constants.js';
import log from './logger.js';
import { toArchivedSession } from './sessionTrim.js';
import { forgetSubagentSession } from './subagentTracker.js';
import { withoutContext } from './sessionRuntime.js';
import type { Session, SessionSource, SshConfig, PendingResume } from '../src/types/session.js';
import type { HookPayloadBase } from '../src/types/hook.js';
import { isShareNewSessionsOn } from './shareDefault.js';

/**
 * Detect where a hook-only session originated from environment variables.
 */
export function detectHookSource(hookData: HookPayloadBase): SessionSource | string {
  if (hookData.vscode_pid) return 'vscode';
  const tp = (hookData.term_program || '').toLowerCase();
  if (tp.includes('vscode') || tp.includes('code')) return 'vscode';
  if (tp.includes('jetbrains') || tp.includes('intellij') || tp.includes('idea') || tp.includes('webstorm') || tp.includes('pycharm') || tp.includes('goland') || tp.includes('clion') || tp.includes('phpstorm') || tp.includes('rider') || tp.includes('rubymine') || tp.includes('datagrip')) return 'jetbrains';
  if (tp.includes('iterm')) return 'iterm';
  if (tp.includes('warp')) return 'warp';
  if (tp.includes('kitty')) return 'kitty';
  if (tp.includes('ghostty') || hookData.is_ghostty) return 'ghostty';
  if (tp.includes('alacritty')) return 'alacritty';
  if (tp.includes('wezterm') || hookData.wezterm_pane) return 'wezterm';
  if (tp.includes('hyper')) return 'hyper';
  if (tp.includes('apple_terminal') || tp === 'apple_terminal') return 'terminal';
  if (hookData.tmux) return 'tmux';
  if (tp) return tp;
  return 'terminal';
}

/**
 * Re-key a resumed session: transfer from old sessionId to new, reset state for fresh session.
 * Note: previousSessions is intentionally preserved (not reset) to maintain history chain.
 */
export function reKeyResumedSession(
  sessions: Map<string, Session>,
  oldSession: Session,
  newSessionId: string,
  oldSessionId: string,
  pidToSession?: Map<number, string>,
): Session {
  sessions.delete(oldSessionId);

  // Clear stale PID mapping — next hook will re-cache with the new session ID
  if (pidToSession && oldSession.cachedPid) {
    pidToSession.delete(oldSession.cachedPid);
    oldSession.cachedPid = null;
  }

  // Archive the old session data into previousSessions before resetting.
  // Check dedup: resumeSession() already archives before calling this function,
  // so only archive if the last entry doesn't match the old session ID.
  // A process-scan discovered card carries only a synthetic SessionDiscovered
  // event (no prompts/tools) — upgrading it must NOT archive a phantom previous
  // session, so treat an empty external card as having no real data.
  const isEmptyDiscovered =
    !!oldSession.isExternal &&
    oldSession.promptHistory.length === 0 &&
    !(oldSession.toolLog?.length) &&
    !(oldSession.responseLog?.length);
  const hasData =
    !isEmptyDiscovered &&
    (oldSession.promptHistory.length > 0 || oldSession.toolLog?.length > 0 || oldSession.events?.length > 0);
  if (hasData) {
    const lastPrev = oldSession.previousSessions?.[oldSession.previousSessions.length - 1];
    if (!lastPrev || lastPrev.sessionId !== oldSessionId) {
      if (!oldSession.previousSessions) oldSession.previousSessions = [];
      // Archived under the OLD id — this is a re-key, so the session's own
      // `sessionId` has not been rewritten to `oldSessionId`.
      oldSession.previousSessions.push({
        ...toArchivedSession(oldSession),
        sessionId: oldSessionId,
      });
      if (oldSession.previousSessions.length > 5) oldSession.previousSessions.shift();
    }
  }

  // If the target session ID already exists in the map (e.g. restored from
  // server snapshot on a second restart), preserve its accumulated data
  // (promptHistory, toolLog, etc.) rather than overwriting with the fresh
  // term-* session's empty state.  Archive the new terminal's data (if any)
  // into previousSessions of the existing session, then just update the
  // terminal linkage fields.
  const existing = sessions.get(newSessionId);
  if (existing && existing.sessionId === newSessionId) {
    sessions.delete(oldSessionId);
    // Transfer terminal binding from the new terminal to the existing session
    if (oldSession.terminalId) {
      existing.terminalId = oldSession.terminalId;
      // A central's marker goes with its terminal, and so does its absence (server/mcp): the merged card is
      // the central that terminal was launched as, or no central when it was launched plain (Ruling 16).
      existing.central = oldSession.central;
    }
    // Hands-off (server/mcp) is a protection, so a merge only ever adds it: the merged card is hands-off when
    // either card was, never freed by a card that did not know.
    if (oldSession.handsOff) existing.handsOff = true;
    // Who opened it (sessionFamily.ts) is a fact of the session, kept from whichever card knew it.
    if (oldSession.openedBy && !existing.openedBy) existing.openedBy = oldSession.openedBy;
    if (oldSession.opsTerminalId) existing.opsTerminalId = oldSession.opsTerminalId;
    if (oldSession.sshConfig) existing.sshConfig = oldSession.sshConfig;
    if (oldSession.sshHost) existing.sshHost = oldSession.sshHost;
    if (oldSession.sshCommand) existing.sshCommand = oldSession.sshCommand;
    existing.replacesId = oldSessionId;
    existing.status = SESSION_STATUS.IDLE;
    existing.animationState = ANIMATION_STATE.IDLE;
    existing.emote = null;
    existing.endedAt = null;
    existing.isHistorical = false;
    existing.isExternal = false; // adopted onto a dashboard terminal — no longer external
    existing.currentPrompt = '';
    if (existing.runtime) existing.runtime = withoutContext(existing.runtime);
    existing.events = [...(existing.events || []), { type: 'SessionResumed', timestamp: Date.now(), detail: `Resumed from ${oldSessionId?.slice(0, 8)} (existing session merged)` }];
    log.info('session', `Re-key merged into existing session ${newSessionId?.slice(0, 8)} — promptHistory preserved (${existing.promptHistory.length} entries)`);
    return existing;
  }

  oldSession.replacesId = oldSessionId;
  oldSession.sessionId = newSessionId;
  oldSession.status = SESSION_STATUS.IDLE;
  oldSession.animationState = ANIMATION_STATE.IDLE;
  oldSession.emote = null;
  oldSession.startedAt = Date.now();
  oldSession.endedAt = null;
  oldSession.isHistorical = false;
  oldSession.isExternal = false; // adopted onto a dashboard terminal — no longer external
  oldSession.currentPrompt = '';
  // Model and effort carry over; the context-window share belonged to the old conversation.
  if (oldSession.runtime) oldSession.runtime = withoutContext(oldSession.runtime);
  oldSession.totalToolCalls = 0;
  oldSession.toolUsage = {};
  oldSession.promptHistory = [];
  oldSession.toolLog = [];
  oldSession.subagents = [];
  forgetSubagentSession(oldSessionId);
  oldSession.responseLog = [];
  oldSession.events = [{ type: 'SessionResumed', timestamp: Date.now(), detail: `Resumed from ${oldSessionId?.slice(0, 8)}` }];
  sessions.set(newSessionId, oldSession);
  return oldSession;
}

/**
 * Create a default session object.
 */
function createDefaultSession(
  session_id: string,
  cwd: string | undefined,
  hookData: HookPayloadBase,
  source: string,
  terminalId: string | null,
  sshConfig?: SshConfig | null,
): Session {
  const session: Session = {
    // A session first seen through its hooks (an outside terminal): the "share new sessions" default.
    ...(isShareNewSessionsOn() ? { remoteVisible: true } : {}),
    sessionId: session_id,
    projectPath: cwd || '',
    projectName: cwd ? cwd.split('/').filter(Boolean).pop() || 'Unknown' : 'Unknown',
    title: '',
    status: SESSION_STATUS.IDLE,
    animationState: ANIMATION_STATE.IDLE,
    emote: null,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    endedAt: null,
    currentPrompt: '',
    promptHistory: [],
    toolUsage: {},
    totalToolCalls: 0,
    model: hookData.model || '',
    cliSource: hookData.cli_source,
    subagentCount: 0,
    toolLog: [],
    responseLog: [],
    events: [],
    archived: 0,
    source,
    pendingTool: null,
    waitingDetail: null,
    cachedPid: null,
    queueCount: 0,
    terminalId: terminalId || null,
  };
  if (sshConfig) session.sshConfig = { ...sshConfig };
  return session;
}

/**
 * Find the sshConfig from any existing session that shares the given terminalId or projectPath.
 * Used to propagate SSH config when creating new sessions in already-known SSH terminals.
 */
function findSshConfig(
  sessions: Map<string, Session>,
  terminalId: string | undefined,
  cwd: string | undefined,
): SshConfig | null {
  // Prefer exact terminal match first
  if (terminalId) {
    for (const s of sessions.values()) {
      if (s.sshConfig && (s.terminalId === terminalId || s.lastTerminalId === terminalId)) {
        return s.sshConfig;
      }
    }
  }
  // Fallback: match by projectPath + source=ssh
  if (cwd) {
    const normalizedCwd = cwd.replace(/\/$/, '');
    for (const s of sessions.values()) {
      if (s.sshConfig && s.source === 'ssh' && s.projectPath?.replace(/\/$/, '') === normalizedCwd) {
        return s.sshConfig;
      }
    }
  }
  return null;
}

/**
 * True when a hook names a dashboard terminal but its process has no controlling tty, so
 * the terminal id can only have come from a parent's environment, not from the agent
 * living in that PTY. Only an explicit `tty_path: null` counts (dashboard-hook.sh and
 * dashboard-hook-codex.sh send it when no tty was found); a payload that omits the key —
 * the Windows hook, an older install — makes no claim either way and keeps matching.
 *
 * The claim is still honoured when the hook is provably the card's own process: its
 * `claude_pid` is already bound (`pidToSession`) to a card owning that terminal. That is a
 * real agent whose hook lost its tty to a race, or a new session id in the same process.
 * Session ids prove nothing: a headless process can reuse one (claude-mem keeps resuming a
 * single observer session), so a card stored under the hook's own id gets no exemption.
 */
export function isInheritedTerminalClaim(
  hookData: HookPayloadBase,
  sessions: ReadonlyMap<string, Session>,
  pidToSession: ReadonlyMap<number, string>,
): boolean {
  const termId = hookData.agent_terminal_id;
  if (!termId || hookData.tty_path !== null) return false;
  const pid = Number(hookData.claude_pid);
  const owner = pid > 0 ? sessions.get(pidToSession.get(pid) ?? '') : undefined;
  return !(owner && (owner.terminalId === termId || owner.lastTerminalId === termId));
}

/**
 * Match an incoming hook event to an existing session, or create a new one.
 * Implements a priority fallback system:
 *   Priority 0: pendingResume + terminal ID / workDir matching
 *   Priority 1: agent_terminal_id matching
 *   Priority 2: tryLinkByWorkDir matching
 *   Priority 3: scan pre-created sessions by path
 *   Priority 4: PID parent check
 *   Priority 4.5: terminal adoption — re-key the sole owner of agent_terminal_id
 *              on ANY event, covering a lost SessionStart. Without it a single
 *              dropped startup hook splits one session into two cards.
 *   Priority 5: external fallback — a real session the dashboard didn't launch.
 *              Previously dropped ("SSH-only mode"); now surfaced as an external
 *              card so every live session is traced.
 */
/** What the person set on a card, or its launch gave it: kept when a split pair rejoins. */
const CARD_IDENTITY_KEYS = [
  'title', 'remark', 'accentColor', 'characterModel', 'colorIndex', 'muted', 'pinned', 'pinOrder', 'alerted', 'alertLevel', 'cardEffectOff',
  'remoteVisible', 'aiPopupEnabled', 'central', 'handsOff', 'hookLevel', 'effortLevel', 'queueCount',
  'terminalId', 'opsTerminalId', 'hadOpsTerminal', 'sshHost', 'sshCommand', 'sshConfig',
  'startupCommand', 'source', 'projectName', 'projectPath', 'previousSessions', 'agentHistory',
] as const satisfies readonly (keyof Session)[];

/**
 * Rejoin a split pair (Oct 30 2026). A card stays keyed by its terminal id until its first
 * hook; when that hook is lost (a torn MQ line), Priority 5 used to mint a twin on the same
 * terminal under the real session id. The twin then took every hook by direct id lookup, so
 * the card holding the queue read idle while its Codex worked, and its queue typed into the
 * running turn.
 *
 * When the hook's own card (S) is found and a different card (P) is still keyed by the hook's
 * terminal id, bound to it and never re-keyed, they become one card under S: P's identity
 * (title, pin, launch config, queue via `replacesId`) over S's activity (status, prompts,
 * tools, transcript). Only when S is bound to that same terminal; not on SessionEnd, and not
 * for a subagent's hook or a fork.
 */
function rejoinSplitCard(hookData: HookPayloadBase, twin: Session, sessions: Map<string, Session>): Session {
  const termId = hookData.agent_terminal_id;
  if (!termId || hookData.hook_event_name === EVENT_TYPES.SESSION_END) return twin;
  if (hookData.parent_session_id || hookData.agent_name) return twin;
  const card = sessions.get(termId);
  if (card && bringsBack(card, twin)) {
    const back = foldBroughtBack(card, twin, termId);
    sessions.delete(termId);
    sessions.set(twin.sessionId, back);
    log.info('session', `BROUGHT BACK ${twin.sessionId?.slice(0, 8)}: terminal ${twin.terminalId ?? 'none'} -> ${termId} (event=${hookData.hook_event_name})`);
    return back;
  }
  if (!card || card === twin || card.sessionId !== termId || card.terminalId !== termId || card.isFork) return twin;
  // Both bound to this terminal: the unambiguous split. A card with no terminal (a historical
  // origin a fork or clone resumes from) is left alone, and a restart never keeps a twin: the
  // workspace import's clear-all wipes the server's cards first.
  if (twin.terminalId !== termId) return twin;

  const merged = foldSplitPair(card, twin, termId);
  sessions.delete(termId);
  sessions.set(twin.sessionId, merged);
  log.info('session', `REJOINED split card: ${termId} + ${twin.sessionId?.slice(0, 8)} -> one card ${twin.sessionId?.slice(0, 8)} (event=${hookData.hook_event_name})`);
  return merged;
}

/**
 * Was the card keyed by this terminal opened to bring `ended` back (a pinned respawn, a restore)? The server typed
 * its resume line (`launchResumeId`) and the hook names that very conversation, so they are one session. The ended
 * card is found first, by id: without this it came back to life on the terminal its dead agent had left, while the
 * card on the new one waited in `connecting` for good (Jan 2 2027). A fork brings back only itself: one that merely
 * started from `ended` is a session of its own.
 */
function bringsBack(card: Session, ended: Session): boolean {
  return card !== ended
    && ended.status === SESSION_STATUS.ENDED
    && card.launchResumeId === ended.sessionId
    && card.terminalId === card.sessionId
    && !!card.isFork === !!ended.isFork;
}

/**
 * The ended card on its new terminal. What the person set on the new card meanwhile wins (a Codex can wait hours for
 * its first prompt). Whether it is a central is the new terminal's to say: only that one can hold a token. Who may
 * see it stays as it was, unless it was narrowed meanwhile: the device that reopened it cannot widen it.
 */
function foldBroughtBack(card: Session, ended: Session, termId: string): Session {
  const folded = foldSplitPair(card, ended, termId);
  return {
    ...folded,
    central: card.central,
    pinned: card.pinned,
    remoteVisible: card.remoteVisible === false ? false : ended.remoteVisible,
    groupPrivate: card.groupPrivate || ended.groupPrivate,
    handsOff: card.handsOff || ended.handsOff,
    opsTerminalId: card.opsTerminalId ?? ended.opsTerminalId,
    hadOpsTerminal: card.hadOpsTerminal || ended.hadOpsTerminal,
  };
}

/**
 * One card from a split pair: the card's identity over the twin's activity, under the twin's
 * real id, with `replacesId` set to the card's key. The launch line is the twin's when it has
 * one: it was read off the process that runs the thread (`codex … resume <id>`), where the
 * card's may be a fresh launch that never knew the thread.
 */
export function foldSplitPair(card: Session, twin: Session, lastTerminalId: string | null): Session {
  const identity: Partial<Session> = {};
  for (const key of CARD_IDENTITY_KEYS) {
    if (card[key] !== undefined) (identity as Record<string, unknown>)[key] = card[key];
  }
  if (!card.title) delete identity.title;
  if (twin.startupCommand) identity.startupCommand = twin.startupCommand;
  return {
    ...twin,
    ...identity,
    sessionId: twin.sessionId,
    replacesId: card.sessionId,
    isExternal: false,
    isHistorical: false,
    lastTerminalId,
  };
}

/**
 * The twin of a card still keyed by a terminal id, when exactly one exists: a top-level card
 * under a real session id, bound to the card's own terminal (its key, or the terminal it runs
 * in now). Used before a relaunch (Resume, Reconnect): a split card's own launch line has no
 * thread in it, so relaunching it alone starts a fresh CLI. Seen Oct 30 2026: sleep closed the
 * twin's terminal, the card's Reconnect then opened a new Codex instead of thread 01a18661.
 */
export function findSplitTwin(card: Session, sessions: Map<string, Session>): Session | null {
  if (!SYNTHETIC_ID_RE.test(card.sessionId) || card.isFork) return null;
  const terminals = new Set([card.sessionId, card.terminalId, card.lastTerminalId].filter(Boolean));
  const twins = [...sessions.values()].filter((s) =>
    s !== card
    && !SYNTHETIC_ID_RE.test(s.sessionId)
    && !s.isFork
    && !s.parentSessionId
    && !!s.terminalId && terminals.has(s.terminalId));
  return twins.length === 1 ? twins[0] : null;
}

const SYNTHETIC_ID_RE = /^(?:term|pty)-/;

export function matchSession(
  hookData: HookPayloadBase,
  sessions: Map<string, Session>,
  pendingResume: Map<string, PendingResume>,
  pidToSession: Map<number, string>,
  projectSessionCounters: Map<string, number>,
): Session | null {
  const { session_id, hook_event_name, cwd } = hookData;
  let session = sessions.get(session_id);

  // AASC-10: an inherited terminal id is not ownership. A process with no controlling
  // tty is not the agent in a dashboard PTY, so its `agent_terminal_id` came from a
  // parent's environment (claude-mem's observer daemon, a `claude -p` run from a tool
  // call). It must claim nothing and touch nothing: no PID cache (below), no re-key
  // (P0/P1/P1b/P4.5), no workDir/path link (P0.5/P2/P3), and no event on a card that
  // happens to share its session id. Priority 5 would drop such a hook anyway; this
  // stops everything above it from getting there first.
  if (isInheritedTerminalClaim(hookData, sessions, pidToSession)) {
    log.debug('session', `Ignored ${hook_event_name} ${session_id?.slice(0, 8)}: headless hook inherited terminal ${hookData.agent_terminal_id?.slice(0, 12)}`);
    return null;
  }

  // AASC-59: the same reasoning for the directory-based priorities (0's path fallback, 0.5,
  // 2, 3). A process with no controlling tty is not the agent in a dashboard PTY, so it
  // binds no terminal by folder either. Codex 0.162 runs hooks from a shared app-server
  // daemon (no tty, the daemon's pid, often no terminal id), and so does the ChatGPT desktop
  // app's Codex: without this, any Codex thread started in a folder took the card of a
  // dashboard terminal still connecting there. Only an explicit `null` counts; a payload that
  // omits the key (Windows hook, older installs) keeps binding by path as before.
  const mayBindByPath = hookData.tty_path !== null;

  // Fork routing: `claude --resume '<originId>' --fork-session` causes the fork to
  // fire ALL hooks (including SessionEnd and PID updates) with session_id == originId.
  // Detect the fork BEFORE PID caching so the fork's PID doesn't get mapped to the
  // origin session (which would let processMonitor end the origin when the fork dies).
  if (session && hookData.agent_terminal_id) {
    const termId = hookData.agent_terminal_id;
    const forkCandidate = sessions.get(termId);
    if (forkCandidate?.isFork && !bringsBack(forkCandidate, session) &&
        (forkCandidate.terminalId === termId || forkCandidate.lastTerminalId === termId)) {
      session = forkCandidate;
    }
  }

  // Cache all process/tab info from hook's enriched environment data.
  // Uses session.sessionId (not the raw session_id from the hook) so that when
  // fork routing above redirected to a fork session, the PID maps to the fork.
  if (hookData.claude_pid) {
    const pid = Number(hookData.claude_pid);
    if (pid > 0 && session && session.cachedPid !== pid) {
      if (session.cachedPid) pidToSession.delete(session.cachedPid);
      session.cachedPid = pid;
      pidToSession.set(pid, session.sessionId);
      log.debug('session', `CACHED pid=${pid} -> session=${session.sessionId?.slice(0, 8)}`);
    }
  }

  if (session && hookData.agent_terminal_id) {
    session = rejoinSplitCard(hookData, session, sessions);
  }

  if (session) {
    // When `claude --resume` reuses the same session_id, the session is found
    // by direct Map lookup and we return early.  But pendingResume/pendingLinks
    // entries (registered by reconnectSessionTerminal / createTerminal) are left
    // dangling.  Clean them up here to prevent stale matches for future hooks.
    if (hook_event_name === EVENT_TYPES.SESSION_START && session.terminalId) {
      if (pendingResume.has(session.terminalId)) {
        pendingResume.delete(session.terminalId);
        log.debug('session', `Cleaned stale pendingResume for terminal=${session.terminalId?.slice(0, 8)} (session found by direct ID)`);
      }
      consumePendingLink(session.projectPath);
    }
    return session;
  }

  // Session not found — try matching strategies

  // A Codex, and an Antigravity CLI reopened with `agy --conversation <id>` (seen live, agy 1.5.14), sends no
  // SessionStart on resume: its first hook is the prompt.
  const isDirectTerminalStartup = hook_event_name === EVENT_TYPES.SESSION_START
    || ((hookData.cli_source === 'codex' || hookData.cli_source === 'antigravity')
      && hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT);

  // Priority 0: Check if this new session matches a pending resume request
  // By terminal id on any startup hook (Dec 15 2026): a restarted Codex's first hook is its prompt, and only a
  // SessionStart used to count, so Priority 5 minted a twin while the card waited in `connecting` for good.
  // By path on a SessionStart only, as before.
  if (isDirectTerminalStartup) {
    const termId = hookData.agent_terminal_id;
    // Match by agent_terminal_id
    if (termId && pendingResume.has(termId)) {
      const pending = pendingResume.get(termId)!;
      pendingResume.delete(termId);
      const oldSession = sessions.get(pending.oldSessionId);
      if (oldSession) {
        session = reKeyResumedSession(sessions, oldSession, session_id, pending.oldSessionId, pidToSession);
        log.info('session', `RESUME: Re-keyed session ${pending.oldSessionId?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (via pending resume + terminal ID)`);
      }
    }
    // Fallback: match by projectPath — only if exactly one pendingResume matches.
    // When multiple pending resumes share the same projectPath, path alone is
    // ambiguous and we'd link the wrong session.
    // Never for a hook from a terminal that has a card: that card is its own (Priorities 1 and 1b). Another session
    // starting, or a `/clear`, in the folder of a card being relaunched used to take that card and its central.
    const fromAnothersTerminal = !!termId && [...sessions.values()].some((s) => s.terminalId === termId);
    if (!session && mayBindByPath && !fromAnothersTerminal && hook_event_name === EVENT_TYPES.SESSION_START) {
      const pathMatches: Array<{ pTermId: string; pending: PendingResume; oldSession: Session }> = [];
      const normalizedCwd = (cwd || '').replace(/\/$/, '');
      for (const [pTermId, pending] of pendingResume) {
        const oldSession = sessions.get(pending.oldSessionId);
        if (oldSession && oldSession.projectPath) {
          const normalizedSessionPath = oldSession.projectPath.replace(/\/$/, '');
          if (normalizedSessionPath === normalizedCwd) {
            pathMatches.push({ pTermId, pending, oldSession });
          }
        }
      }
      if (pathMatches.length === 1) {
        const { pTermId, pending, oldSession } = pathMatches[0];
        pendingResume.delete(pTermId);
        session = reKeyResumedSession(sessions, oldSession, session_id, pending.oldSessionId, pidToSession);
        log.info('session', `RESUME: Re-keyed session ${pending.oldSessionId?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (via pending resume + workDir match, 1 candidate)`);
      } else if (pathMatches.length > 1) {
        log.info('session', `SKIP RESUME path match: ${pathMatches.length} pending resumes for cwd=${normalizedCwd} — ambiguous`);
      }
    }
    // Clean up stale pendingLinks from sshManager.createTerminal() so they
    // don't create a duplicate session at Priority 2
    if (session && session.projectPath) {
      consumePendingLink(session.projectPath);
    }
  }

  // Priority 0.5: Auto-link to snapshot-restored ended session by projectPath.
  // After server restart, sessions with dead PIDs are marked ended with a
  // 'ServerRestart' event.  When `claude --resume` sends a SessionStart with
  // a NEW session_id in the same directory, re-key the old card instead of
  // creating a duplicate.
  // IMPORTANT: Only auto-link when there is exactly ONE candidate.  When
  // multiple sessions share the same projectPath, path alone is ambiguous
  // and we'd link the wrong card.  In that case, skip and let a new card
  // be created — the user can manually resume/reconnect.
  if (!session && hook_event_name === EVENT_TYPES.SESSION_START && cwd && mayBindByPath) {
    const normalizedCwd = cwd.replace(/\/$/, '');
    const candidates: Array<{ oldId: string; s: Session; endedAt: number }> = [];
    for (const [oldId, s] of sessions) {
      if (s.projectPath?.replace(/\/$/, '') !== normalizedCwd) continue;
      // Match 1: Ended sessions with ServerRestart event (standard post-restart case)
      if (s.status === SESSION_STATUS.ENDED
          && s.events?.some(e => e.type === 'ServerRestart')
          && (Date.now() - (s.endedAt || 0)) < 30 * 60 * 1000) {
        candidates.push({ oldId, s, endedAt: s.endedAt || 0 });
      }
      // Match 2: Idle sessions with ServerRestart event (process survived restart,
      // PID match failed because PID wasn't cached or changed)
      if (s.status === SESSION_STATUS.IDLE
          && s.events?.some(e => e.type === 'ServerRestart')
          && !s.terminalId) {
        candidates.push({ oldId, s, endedAt: s.lastActivityAt || 0 });
      }
      // Match 3: Safety net — zombie SSH sessions that slipped through cleanup
      // (non-ended, source=ssh, no terminalId, stale for >60s)
      if (s.source === 'ssh'
          && s.status !== SESSION_STATUS.ENDED
          && !s.terminalId
          && !s.events?.some(e => e.type === 'ServerRestart')
          && s.lastActivityAt && (Date.now() - s.lastActivityAt) > 60_000) {
        candidates.push({ oldId, s, endedAt: s.lastActivityAt || 0 });
      }
    }
    if (candidates.length === 1) {
      const match = candidates[0];
      session = reKeyResumedSession(sessions, match.s, session_id, match.oldId, pidToSession);
      log.info('session', `AUTO-RESUME: Re-keyed ${match.oldId?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (snapshot restore + projectPath match, 1 candidate)`);
    } else if (candidates.length > 1) {
      // #47: Prefer ENDED sessions over zombie SSH candidates to reduce ambiguity
      const ended = candidates.filter(c => c.s.status === SESSION_STATUS.ENDED);
      const zombies = candidates.filter(c => c.s.status !== SESSION_STATUS.ENDED);
      if (ended.length === 1 && zombies.length > 0) {
        const match = ended[0];
        session = reKeyResumedSession(sessions, match.s, session_id, match.oldId, pidToSession);
        log.info('session', `AUTO-RESUME: Re-keyed ${match.oldId?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (preferred ENDED over ${zombies.length} zombies)`);
      } else {
        log.info('session', `SKIP AUTO-RESUME: ${candidates.length} candidates for cwd=${normalizedCwd} — ambiguous, creating new card`);
      }
    }
  }

  // Priority 1: Direct match via AGENT_MANAGER_TERMINAL_ID (injected into pty env).
  // Only startup events may claim a fresh placeholder. Delayed teardown/tool
  // hooks from an older thread can carry the same terminal ID and must not move
  // the new card backward before Priority 1b's stale-event guards can run.
  // (isDirectTerminalStartup: defined above Priority 0.)
  if (!session && hookData.agent_terminal_id && isDirectTerminalStartup) {
    const preSession = sessions.get(hookData.agent_terminal_id);
    if (preSession && preSession.terminalId) {
      sessions.delete(hookData.agent_terminal_id);
      preSession.sessionId = session_id;
      preSession.replacesId = hookData.agent_terminal_id;
      session = preSession;
      sessions.set(session_id, session);
      // Consume THIS terminal's pendingLink so Priority 2 doesn't create a duplicate match. Never the
      // folder's oldest: that can be another agent's in the same folder (Nov 17 2026).
      consumePendingLink(preSession.projectPath || '', hookData.agent_terminal_id);
      log.info('session', `Re-keyed terminal session ${hookData.agent_terminal_id} -> ${session_id?.slice(0, 8)} (via terminal ID)`);
    }
  }

  // Priority 1b: Scan by terminalId property — handles any new Claude start (fresh or --resume)
  // inside a terminal that has already been through a Priority 1 re-key.
  // After the first re-key, the session moves from map-key=T1 to map-key=S1.
  // On subsequent starts, Priority 1's sessions.get(T1) returns undefined, but S1 still
  // has s.terminalId === T1.  This scan finds S1 and re-keys it to the new session ID,
  // preserving the terminal connection in all cases (fresh start, --resume, crash-restart).
  // Intentionally matches ENDED sessions — reactivating the same card is correct; it avoids
  // duplicate cards when the user restarts Claude in the same terminal window.
  // Codex can emit UserPromptSubmit before SessionStart reaches the queue, so that
  // startup-like event may also re-key when BOTH terminal and PID match. Stop and
  // SessionEnd are deliberately excluded: stale teardown events must not move an
  // active card backward to an older thread ID.
  if (!session && hookData.agent_terminal_id) {
    const termId = hookData.agent_terminal_id;
    for (const [key, s] of sessions) {
      if (key === termId) continue; // would have been caught by Priority 1
      if (s.status === SESSION_STATUS.CONNECTING) continue; // handled by Priority 3
      const sameCodexProcess =
        hookData.cli_source === 'codex' &&
        hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT &&
        !!hookData.claude_pid &&
        s.cachedPid === Number(hookData.claude_pid);
      if (
        (hook_event_name === EVENT_TYPES.SESSION_START || sameCodexProcess) &&
        (s.terminalId === termId || s.lastTerminalId === termId)
      ) {
        session = reKeyResumedSession(sessions, s, session_id, key, pidToSession);
        consumePendingLink(s.projectPath || '', termId);
        log.info('session', `Re-keyed resumed session ${key?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (via terminalId scan, agent_terminal_id=${termId?.slice(0, 8)})`);
        break;
      }
    }
  }

  // Priority 1.5: Match by cached PID — when Claude resumes with a new session_id
  // but the same process (e.g., `claude --resume` creates a new session internally),
  // link back to the same session instead of creating a duplicate card.
  // Note: terminalId may be null after server restart (PTY died but Claude process
  // survived). The PID match is a strong signal — re-key regardless of terminal state.
  if (!session && hookData.claude_pid) {
    const pid = Number(hookData.claude_pid);
    const existingSessionId = pidToSession.get(pid);
    if (existingSessionId && existingSessionId !== session_id) {
      const existingSession = sessions.get(existingSessionId);
      // Normal same-process re-key only fires on SessionStart (a `--resume` that
      // reuses the PID). But a process-scan discovered card (`external-<pid>`) must
      // be upgraded on its FIRST real hook whatever the event type — otherwise a
      // non-SessionStart first hook (e.g. UserPromptSubmit) would skip this and let
      // Priority 5 below create a duplicate card for the same process.
      const isDiscovered = existingSessionId.startsWith('external-');
      if (existingSession && (hook_event_name === EVENT_TYPES.SESSION_START || isDiscovered)) {
        session = reKeyResumedSession(sessions, existingSession, session_id, existingSessionId, pidToSession);
        consumePendingLink(existingSession.projectPath || '', existingSession.terminalId || undefined);
        log.info('session', `Re-keyed session ${existingSessionId?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (via cached PID=${pid}${isDiscovered ? ', discovered-card upgrade' : ', same process new session_id'})`);
      }
    }
  }

  // Priorities 2 & 3 re-key a freshly-spawned dashboard terminal onto the Claude
  // that starts inside it — both must only fire on SESSION_START (like Priorities
  // 1b/1.5 above). Otherwise an unrelated, already-running Claude in the same
  // workDir — whose own SessionStart predates the server, so its first OBSERVED
  // event is a PreToolUse (no agent_terminal_id) — would consume the pending
  // workDir link (Priority 2) or grab the CONNECTING placeholder by path
  // (Priority 3) and hijack the terminal, producing a duplicate/mislabeled card.
  const isSessionStart = hook_event_name === EVENT_TYPES.SESSION_START;
  const isPathStartup = isSessionStart && mayBindByPath;
  // Priority 2: Match via pending workDir link
  if (!session) {
    const hookCli = hookCliOf(hookData.cli_source);
    const linkedTerminalId = isPathStartup ? tryLinkByWorkDir(cwd || '', session_id, hookCli) : null;
    if (linkedTerminalId) {
      // Check if there's a pre-created terminal session with this terminalId as its key
      let preSession = sessions.get(linkedTerminalId);
      if (preSession) {
        sessions.delete(linkedTerminalId);
        preSession.sessionId = session_id;
        preSession.replacesId = linkedTerminalId;
        session = preSession;
        sessions.set(session_id, session);
        log.info('session', `Re-keyed terminal session ${linkedTerminalId} -> ${session_id?.slice(0, 8)} (via workDir link)`);
      }
      // Fallback: scan for a session that owns this terminal (resume case —
      // reconnectSessionTerminal keeps the session under its old ID, not the terminal ID)
      if (!session) {
        for (const [key, s] of sessions) {
          if (s.terminalId === linkedTerminalId) {
            sessions.delete(key);
            s.sessionId = session_id;
            s.replacesId = key;
            session = s;
            sessions.set(session_id, session);
            log.info('session', `Re-keyed resumed session ${key?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (via workDir link + terminalId scan)`);
            break;
          }
        }
      }
      if (!session) {
        log.info('session', `NEW SSH SESSION ${session_id?.slice(0, 8)} — terminal=${linkedTerminalId}`);
        const inheritedConfig = findSshConfig(sessions, linkedTerminalId, cwd);
        session = createDefaultSession(session_id, cwd, hookData, 'ssh', linkedTerminalId, inheritedConfig);
        sessions.set(session_id, session);
      }
    } else {
      // Priority 3: Scan pre-created sessions by normalized path.
      // Only match when exactly one CONNECTING session shares the path —
      // multiple CONNECTING sessions in the same dir means ambiguity.
      let found = false;
      const normalizedCwd = (cwd || '').replace(/\/$/, '');
      const connectingMatches: Array<{ key: string; s: Session }> = [];
      // Gate on SESSION_START — a non-SessionStart event (e.g. PreToolUse from a
      // pre-existing Claude in the same dir) must not adopt a CONNECTING placeholder —
      // and on a tty (mayBindByPath, AASC-59).
      if (isPathStartup) {
        for (const [key, s] of sessions) {
          // Never another agent's placeholder: a Claude and a Codex card can share the folder.
          if (s.terminalId && s.status === SESSION_STATUS.CONNECTING && s.projectPath && !isOtherAgent(hookCli, s.cliSource)) {
            const normalizedSessionPath = s.projectPath.replace(/\/$/, '');
            if (normalizedSessionPath === normalizedCwd || s.projectPath === cwd) {
              connectingMatches.push({ key, s });
            }
          }
        }
      }
      if (connectingMatches.length === 1) {
        const { key, s } = connectingMatches[0];
        sessions.delete(key);
        s.sessionId = session_id;
        s.replacesId = key;
        session = s;
        sessions.set(session_id, session);
        log.info('session', `Re-keyed terminal session ${key} -> ${session_id?.slice(0, 8)} (via path scan, 1 candidate)`);
        found = true;
      } else if (connectingMatches.length > 1) {
        // Multiple CONNECTING sessions in the same dir — prefer the most recently created
        // to avoid creating a duplicate display-only card.
        connectingMatches.sort((a, b) => (b.s.startedAt || 0) - (a.s.startedAt || 0));
        const { key, s } = connectingMatches[0];
        sessions.delete(key);
        s.sessionId = session_id;
        s.replacesId = key;
        session = s;
        sessions.set(session_id, session);
        log.info('session', `Re-keyed terminal session ${key} -> ${session_id?.slice(0, 8)} (via path scan, picked newest of ${connectingMatches.length})`);
        found = true;
      }
      // Priority 4: PID-based fallback — check if Claude's parent is a known pty
      if (!found && hookData.claude_pid) {
        const pidTerminalId = getTerminalByPtyChild(Number(hookData.claude_pid));
        if (pidTerminalId) {
          const preSession = sessions.get(pidTerminalId);
          if (preSession && preSession.terminalId) {
            sessions.delete(pidTerminalId);
            preSession.sessionId = session_id;
            preSession.replacesId = pidTerminalId;
            session = preSession;
            sessions.set(session_id, session);
            log.info('session', `Re-keyed terminal session ${pidTerminalId} -> ${session_id?.slice(0, 8)} (via PID fallback)`);
            found = true;
          }
        }
      }
      // Priority 4.5: terminal adoption — the last resort before minting a card.
      // Every re-key path above (0.5, 1, 1b, 2, 3) is gated on SESSION_START. If
      // that single hook is lost — MQ truncation, a dropped hook, or an agent that
      // re-keys its own session id mid-flight without re-firing SessionStart — the
      // next PreToolUse falls through to Priority 5, which mints a SECOND card bound
      // to the same live PTY. The origin card is then stranded in ENDED (the Terminal
      // tab offers "Reconnect" for a session that is very much alive) while its
      // untitled twin surfaces as "Unnamed" in the Common Area.
      //
      // So: if exactly one session already owns this terminal, adopt it whatever the
      // event type. Deliberately narrower than it looks —
      //   • sole owner only; 2+ is ambiguous and falls through, as everywhere else
      //   • CONNECTING placeholders are Priority 3's job, not ours — except the card still
      //     keyed by this very terminal id, whatever its status: Priority 1 re-keys that one
      //     on startup events only, so when its first hook is lost (a torn MQ line dropped a
      //     restored Codex card's UserPromptSubmit, Oct 30 2026) this is its only way back.
      //     Skipping it minted a twin that took every hook while the card holding the queue
      //     sat idle, and the queue typed into the running turn. Re-keyed in place, like P1.
      //   • SessionEnd/Stop excluded — a late teardown hook from a dead thread must
      //     not drag an active card backward (the same reason 1b is startup-gated)
      //   • subagent hooks excluded — teamManager owns those under their parent
      if (!found && hookData.agent_terminal_id) {
        const termId = hookData.agent_terminal_id;
        const isTeardown = hook_event_name === EVENT_TYPES.SESSION_END
          || hook_event_name === EVENT_TYPES.STOP;
        const isSubagent = !!(hookData.parent_session_id || hookData.agent_name);
        if (!isTeardown && !isSubagent) {
          const owners: Array<{ key: string; s: Session }> = [];
          for (const [key, s] of sessions) {
            if (key === termId) {
              if (s.terminalId) owners.push({ key, s });
              continue;
            }
            if (s.status === SESSION_STATUS.CONNECTING) continue; // Priority 3's case
            if (s.terminalId === termId || s.lastTerminalId === termId) {
              owners.push({ key, s });
            }
          }
          if (owners.length === 1 && owners[0].key === termId) {
            const s = owners[0].s;
            sessions.delete(termId);
            s.sessionId = session_id;
            s.replacesId = termId;
            session = s;
            sessions.set(session_id, s);
            consumePendingLink(s.projectPath || '');
            found = true;
            log.info('session', `ADOPTED terminal ${termId} — re-keyed its placeholder -> ${session_id?.slice(0, 8)} (no startup hook observed; first event=${hook_event_name})`);
          } else if (owners.length === 1) {
            const { key, s } = owners[0];
            session = reKeyResumedSession(sessions, s, session_id, key, pidToSession);
            consumePendingLink(s.projectPath || '');
            found = true;
            log.info('session', `ADOPTED terminal ${termId} — re-keyed ${key?.slice(0, 8)} -> ${session_id?.slice(0, 8)} (no SessionStart observed; first event=${hook_event_name})`);
          } else if (owners.length > 1) {
            log.info('session', `SKIP terminal adoption: ${owners.length} sessions own ${termId} — ambiguous, creating new card`);
          }
        }
      }

      if (!found) {
        // Priority 5: external fallback. The hook belongs to a real Claude session
        // that the dashboard did not launch (external terminal, or started before
        // hooks were installed). These used to be silently dropped ("SSH-only
        // mode"), leaving live sessions untraced. Surface them as a distinct
        // external card instead — full data (real sessionId + transcript) since it
        // came from a hook. Skip subagents (teamManager owns those under their
        // parent), SessionEnd, and Stop (no value creating a stale teardown card).
        const isSubagentEvent = !!(hookData.parent_session_id || hookData.agent_name);
        if (
          isSubagentEvent ||
          hook_event_name === EVENT_TYPES.SESSION_END ||
          hook_event_name === EVENT_TYPES.STOP
        ) {
          return null;
        }
        // Only surface INTERACTIVE external sessions. A headless `claude -p`, a CI
        // run, or an MCP-spawned claude fires hooks with no controlling tty; those
        // must not spawn phantom cards. Interactive sessions carry a tty_path (and
        // are also independently caught by the process-scan, which requires a real
        // tty), so gating on it here has no downside.
        if (!hookData.tty_path) {
          return null;
        }
        const managedTerminalId = hookData.agent_terminal_id || null;
        session = createDefaultSession(
          session_id,
          cwd,
          hookData,
          managedTerminalId ? 'ssh' : detectHookSource(hookData),
          managedTerminalId,
        );
        session.isExternal = !managedTerminalId;
        const startPayload = hookData as HookPayloadBase & {
          transcript_path?: string;
          permission_mode?: string;
        };
        if (startPayload.transcript_path) session.transcriptPath = startPayload.transcript_path;
        if (startPayload.permission_mode) session.permissionMode = startPayload.permission_mode;
        sessions.set(session_id, session);
        log.info(
          'session',
          `EXTERNAL SESSION ${session_id?.slice(0, 8)} — source=${session.source} cwd=${cwd || 'none'} (hook-only, no dashboard terminal)`,
        );
      }
    }
  }

  // Cache PID from hook
  const pid = hookData.claude_pid ? Number(hookData.claude_pid) : null;
  if (pid && pid > 0) {
    session!.cachedPid = pid;
    pidToSession.set(pid, session_id);
    log.debug('session', `CACHED pid=${pid} -> session=${session_id?.slice(0, 8)} (new session)`);
  }

  // Store team-related fields from enriched hook data
  if (hookData.agent_name && !session!.agentName) {
    session!.agentName = hookData.agent_name;
  }
  if (hookData.agent_type && !session!.agentType) {
    session!.agentType = hookData.agent_type;
  }
  if (hookData.team_name && !session!.teamName) {
    session!.teamName = hookData.team_name;
  }
  if (hookData.agent_color && !session!.agentColor) {
    session!.agentColor = hookData.agent_color;
  }

  // Increment per-project session counter
  const projectKey = session!.projectName;
  const count = (projectSessionCounters.get(projectKey) || 0) + 1;
  projectSessionCounters.set(projectKey, count);

  return session!;
}
