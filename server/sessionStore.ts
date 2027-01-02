// sessionStore.ts — In-memory session state machine (coordinator)
// Delegates to sub-modules: sessionMatcher, approvalDetector, teamManager, processMonitor, autoIdleManager
//
// Session State Machine:
//   SessionStart    -> idle    (Idle animation)
//   UserPromptSubmit -> prompting (Wave + Walking)
//   PreToolUse      -> working  (Running)
//   PostToolUse     -> working  (stays)
//   PermissionRequest -> approval (Waiting)
//   Stop            -> waiting  (ThumbsUp/Dance + Waiting)
//   SessionEnd      -> ended   (Death, removed after 10s)
import { homedir } from 'os';
import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join } from 'path';
import { hookQueueDir } from './hookQueueDir.js';
import log from './logger.js';
import { getWaitingLabel, sanitizeModelInCommand, extractModelFromCommand } from './config.js';
import { stripCentralLaunch } from './mcp/launch.js';
import { isCloneForkTemplateTitle, isFolderTitle, buildAutoTitle } from './sessionTitle.js';
import {
  EVENT_TYPES, SESSION_STATUS, ANIMATION_STATE, EMOTE, WS_TYPES,
} from './constants.js';

// Sub-module imports
import { noteSessionHandsOff, noteSessionLaunch } from './sessionLaunch.js';
import { matchSession, detectHookSource, findSplitTwin, foldSplitPair } from './sessionMatcher.js';
import { startApprovalTimer, clearApprovalTimer, hasChildProcesses, toolCallInFlight } from './approvalDetector.js';
import { withBtwAnswer } from './btwCapture.js';
import { toBackgroundTasks, FINISHED_TASK_STATUSES } from './backgroundTasks.js';
import { closeTerminal, registerTerminalExitCallback, registerTerminalFaultCallback, registerTerminalUpdateBannerCallback, registerTerminalBtwCallback, registerTerminalSuggestionCallback, watchTerminalForSuggestion, getTerminalOutputBuffer, getTerminalOutputTail, getTerminals, getTerminalShellPids, isTmuxBackedTerminal, getTerminalByPtyPid, getForegroundProcess, tapTerminalOutput, readTerminalScreenCells } from './sshManager.js';
import { markUpdatePending } from './cliUpdateRestart.js';
import { createCodexTrust } from './codexTrust.js';
import { codexInputOnScreen, watchCodexReady, type CodexReadyWatch } from './codexReadyWatch.js';
import { forgetTerminalHeard, noteTerminalHeard, terminalHeard } from './heardTerminals.js';
import { isAgentProcessName } from './mobile/phoneProfile.js';
import { checkTurnInterrupted, readTranscriptTail, TYPED_PROMPT_MARKER_MS, type StoppedTurn } from './transcriptInterrupt.js';
import { emitTerminalHook } from './hookSignals.js';
import { asksForProceed, lastAnswerAsksForProceed } from './proceedRequest.js';
import { isCodexSession } from './sessionKillPolicy.js';
import type { CodexStartupRetry } from './codexStartupRetry.js';
import { stripCodexMemoryCitation } from './codexMemoryCitation.js';
import {
  findPendingSubagentMatch, handleTeamMemberEnd, addPendingSubagent,
  linkByParentSessionId,
  getTeam, getAllTeams, getTeamForSession, getTeamIdForSession,
} from './teamManager.js';
import { startMonitoring, stopMonitoring, startExternalDiscovery, hasNoChildren, findClaudeProcess as _findClaudeProcess } from './processMonitor.js';
import { followSessionAlias } from './sessionAliasResolver.js';
import { trackSubagentEvent, forgetSubagentSession, subagentIdentity, endAllRuns } from './subagentTracker.js';
import type { DiscoveredProcess } from './processMonitor.js';
import { startAutoIdle, stopAutoIdle, startPendingResumeCleanup, stopPendingResumeCleanup } from './autoIdleManager.js';
import { migrateControl, dropControl } from './presenceManager.js';
import {
  upsertSession as dbUpsertSession,
  updateSessionTitle as dbUpdateTitle,
  updateSessionSummary as dbUpdateSummary,
  updateSessionRemark as dbUpdateRemark,
  updateSessionArchived as dbUpdateArchived,
  migrateSessionId as dbMigrateSessionId,
  getPromptsForSession as dbGetPrompts,
  insertFullPrompt as dbInsertFullPrompt,
} from './db.js';
import { savePromptImages } from './promptImages.js';
import { toArchivedSession, pushPrompt, trimCurrentPrompt, toolInputDetail, dropStaleToolDetail } from './sessionTrim.js';
import { nextPendingRequest, guessPendingRequest, requestCliOf } from './pendingRequests.js';
import type { ScreenQuestion } from './screenQuestion.js';
import type { ScreenMode } from './runMode.js';
import type { ScreenNote } from './screenNote.js';
import { endsTerminalQuestion, mayAskOnScreen, questionPatch, raisedByScreen, withoutQuestion } from './terminalQuestionState.js';
import { nextCompacting } from './compactingState.js';
import { nextStopHooksSince, stopHooksSettled } from './stopHooksState.js';
import { planCliOf } from './planUsageCodec.js';
import { createClaudeSnapshotSource, createCodexRolloutSource } from './planUsageSources.js';
import { createPlanUsageService, applyUsageToSessions, kickDelayFor, type PlanUsageSyncResult } from './planUsageService.js';
import { agentModelReading, agentRuntimeReading, launchFlagsFromRuntime, mergeRuntime, runtimeVisiblyChanged, type RuntimeReading } from './sessionRuntime.js';
import { createRuntimeWatch } from './sessionRuntimeWatch.js';
import { findCodexRollout } from './codexRollout.js';
import type { Session, HandleEventResult, PendingResume, SessionEvent, PlanCli, SessionHookLevel } from '../src/types/session.js';
import type { HookPayload } from '../src/types/hook.js';
import type { TerminalConfig } from '../src/types/terminal.js';
import type { TeamSerialized } from '../src/types/team.js';
import { initialRemoteVisible, isShareNewSessionsOn } from './shareDefault.js';
import { scrollbackStore } from './scrollbackStore.js';
import { releaseRestoreLaunch } from './launchQueue.js';
import { hookCliOf, inferCliSource } from './agentCli.js';
import { agentKindOfCommand } from '../src/lib/agentKinds.js';
import { watchAgentDrawn } from './agentDrawnWatch.js';
import { nextPinOrder, placeVisiblePins, planPinnedOrder } from '../src/lib/pinOrder.js';
import { legacyFlags, ownAlertLevel, type AlertLevel } from '../src/lib/attention.js';
import { installSessionFamilySink, type OpenerRef } from './mcp/sessionFamily.js';
import { familyLinkOf, familyWouldLoop, moveFamily, recordFamilyLink } from './sessionFamily.js';
import type { SessionCentralMarker } from '../src/types/central.js';
import type { SessionFamilyVia, SessionOpenedBy } from '../src/types/session.js';

const sessions = new Map<string, Session>();
const projectSessionCounters = new Map<string, number>();
/** pid -> representative sessionId for matching; Codex siblings may cache one shared PID. */
const pidToSession = new Map<number, string>();
/** terminalId -> pending resume info */
const pendingResume = new Map<string, PendingResume>();
/** originalSessionId -> current sessionId — allows dedup to find sessions by their snapshot ID */
const sessionAliases = new Map<string, string>();
// The terminals whose CLI AASC has heard from (heardTerminals.ts, Rulings P4-41, P4-50, P4-52): the connecting timeout
// marks a card it turns idle `startHeard: false` only for a terminal not in there; handleEvent adds the terminal and
// clears the marker on every card of it; the prompt route types for a central only into a heard terminal.
export { terminalHeard };

/**
 * The CLI in this terminal was heard: no card of it says otherwise any more. Called inside handleEvent, before the
 * hook pipeline tells the hook's listeners (hookProcessor → emitTerminalHook), so a task waiting on this start finds
 * a card the prompt route takes. `current` is the hook's own card (its delta carries the change); any other card of
 * the terminal (a duplicate left by an adoption) is broadcast here.
 */
function hearTerminal(terminalId: string | null | undefined, current: Session | null): void {
  if (!terminalId) return;
  noteTerminalHeard(terminalId);
  for (const s of sessions.values()) {
    if (s.terminalId !== terminalId || s.startHeard !== false) continue;
    delete s.startHeard;
    invalidateSessionsCache();
    if (s !== current) {
      broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...s } }).catch((err: unknown) => {
        log.error('session', `Broadcasting a heard card failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  }
}

// Serialization cache for getAllSessions() — invalidated on any session change
let sessionsCacheDirty = true;
let sessionsCache: Record<string, Session> | null = null;

function invalidateSessionsCache(): void {
  sessionsCacheDirty = true;
  sessionsCache = null;
}

// Event ring buffer for reconnect replay
// How many session updates this server has produced (the snapshot's `seq`). Nothing is kept per update:
// until Nov 2026 each one was deep-cloned into a 500-slot buffer for a reconnect replay. A reconnecting
// socket gets a full snapshot anyway, and the replayed frames carried no `type`, so no client read them:
// 500 whole-session copies in memory, and megabytes down the wire on every reconnect, for nothing.
let eventSeq = 0;

export function getEventSeq(): number {
  return eventSeq;
}

// ---- Snapshot persistence ----
// Use persistent APP_USER_DATA directory (Electron userData) when available;
// fall back to the hook-queue folder (hookQueueDir.ts) only for a dev server without one.
const SNAPSHOT_DIR = process.env.APP_USER_DATA
  ? join(process.env.APP_USER_DATA, 'data')
  : hookQueueDir();
const SNAPSHOT_FILE = join(SNAPSHOT_DIR, 'sessions-snapshot.json');
const SNAPSHOT_INTERVAL_MS = 10_000; // Save every 10s
let snapshotTimer: ReturnType<typeof setInterval> | null = null;
let lastSnapshotMqOffset = 0; // Stores the MQ byte offset at snapshot time
/** Digest of the snapshot last written, so an unchanged one is not written again (see saveSnapshot). */
let lastSnapshotDigest: string | null = null;

/**
 * Check if a PID is still alive.
 */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save current sessions to a snapshot file for persistence across restarts.
 * Writes atomically (tmp file + rename).
 */
export function saveSnapshot(mqOffset?: number): void {
  try {
    if (typeof mqOffset === 'number') {
      lastSnapshotMqOffset = mqOffset;
    }
    const sessionsObj: Record<string, Session> = {};
    for (const [id, session] of sessions) {
      // Always key by sessionId to prevent Map key / sessionId divergence
      const key = session.sessionId || id;
      // Skip process-scan discovered sessions (keyed `external-<pid>`): they're
      // pid-bound and ephemeral. Persisting them resurrects a phantom on restart
      // (the PID is dead or OS-reused). The 20s discovery scan re-creates any that
      // are still alive. Hook-backed external sessions (real sessionId) DO persist.
      if (key.startsWith('external-')) continue;
      // A waiting request is live-only: no PTY survives a restart, and its tool
      // input (a command, a diff) has no business on disk. So is Claude's suggested
      // next prompt: it describes the input box on screen now, not after a restart.
      const atRest = raisedByScreen(session) ? { ...session, ...withoutQuestion(session) } : session;
      const { pendingRequest: _liveOnly, promptSuggestion: _onScreenOnly, terminalQuestion: _onScreenToo, terminalNote: _noteToo, ...persisted } = atRest;
      void _liveOnly;
      void _onScreenOnly;
      void _onScreenToo;
      void _noteToo;
      sessionsObj[key] = persisted;
    }
    const countersObj: Record<string, number> = {};
    for (const [name, count] of projectSessionCounters) {
      countersObj[name] = count;
    }
    const pidObj: Record<string, string> = {};
    // Don't persist PID->session links for discovered external sessions (their
    // session isn't snapshotted either — see the sessions loop above).
    for (const [pid, sid] of pidToSession) {
      if (sid.startsWith('external-')) continue;
      pidObj[String(pid)] = sid;
    }
    const pendingResumeObj: Record<string, PendingResume> = {};
    for (const [termId, info] of pendingResume) {
      pendingResumeObj[termId] = info;
    }
    const body = JSON.stringify({
      version: 1,
      eventSeq,
      mqOffset: lastSnapshotMqOffset,
      sessions: sessionsObj,
      projectSessionCounters: countersObj,
      pidToSession: pidObj,
      pendingResume: pendingResumeObj,
    });
    // This runs every 10 s. Written unconditionally it cost a disk write of every session each time, on a
    // server where nothing had happened. Nothing reads `savedAt`, so an identical snapshot is left as it is.
    const digest = createHash('sha1').update(body).digest('base64');
    if (digest === lastSnapshotDigest && existsSync(SNAPSHOT_FILE)) return;
    mkdirSync(SNAPSHOT_DIR, { recursive: true, mode: 0o700 });
    const tmpFile = SNAPSHOT_FILE + '.tmp';
    // `savedAt` is spliced in so the digest above covers everything but the time of writing.
    writeFileSync(tmpFile, `{"savedAt":${Date.now()},${body.slice(1)}`, { mode: 0o600 });
    renameSync(tmpFile, SNAPSHOT_FILE);
    lastSnapshotDigest = digest;
    log.debug('session', `Snapshot saved: ${Object.keys(sessionsObj).length} sessions`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn('session', `Snapshot save failed: ${msg}`);
  }
}

/**
 * Load sessions from a snapshot file. Checks PID liveness and marks dead sessions as ended.
 */
export function loadSnapshot(): { mqOffset: number } | null {
  if (!existsSync(SNAPSHOT_FILE)) {
    log.info('session', 'No snapshot file found — starting fresh');
    return null;
  }
  try {
    const raw = readFileSync(SNAPSHOT_FILE, 'utf8');
    const snapshot = JSON.parse(raw);
    if (!snapshot || snapshot.version !== 1 || !snapshot.sessions) {
      log.warn('session', 'Snapshot file has invalid format — starting fresh');
      return null;
    }

    // Seed the MQ offset from the snapshot so an early periodic save (which can
    // fire ~500ms after boot, before the reader has advanced) records the
    // resumed offset rather than 0 — otherwise a crash shortly after restart
    // replays the entire queue from the top.
    if (typeof snapshot.mqOffset === 'number') {
      lastSnapshotMqOffset = snapshot.mqOffset;
    }

    let restored = 0;
    let ended = 0;
    for (const [id, session] of Object.entries(snapshot.sessions) as [string, Session][]) {
      // SSH-only mode: skip non-SSH sessions entirely
      if (session.source !== 'ssh') continue;

      // Skip ephemeral floating popups (Explain/Translate PiP). They have no
      // standalone UI presence and no PTY recovery path, so reviving them
      // server-side just creates invisible idle zombies hidden from every list.
      // The dashboard re-opens any still-relevant popup during workspace import.
      if (session.isFloating || (session.isFork && session.originSessionId)) continue;

      // Subagents from before the restart can't be vouched for. One still
      // running reopens its run on its next tool call (subagentTracker.ts).
      if (session.subagents?.length) session.subagents = endAllRuns(session.subagents, Date.now());

      noteSessionLaunch(session);
      // Skip sessions that were already ended
      if (session.status === SESSION_STATUS.ENDED) {
        ended++;
        // Still restore ended SSH sessions (historical)
        if (session.isHistorical) {
          sessions.set(id, session);
          restored++;
        }
        continue;
      }
      // Check PID liveness for active sessions
      if (session.cachedPid) {
        if (isPidAlive(session.cachedPid)) {
          // SSH sessions: terminal is dead after server restart (PTY was owned
          // by the old node process). Keep session visible as idle — user can
          // reconnect or manually close it.
          session.status = SESSION_STATUS.IDLE;
          session.animationState = ANIMATION_STATE.IDLE;
          session.events = session.events || [];
          session.events.push({
            type: 'ServerRestart',
            detail: 'Server restarted — session preserved (terminal lost, process still alive)',
            timestamp: Date.now(),
          });
          session.lastTerminalId = session.terminalId;
          session.terminalId = null;
          sessions.set(id, session);
          pidToSession.set(session.cachedPid, id);
          restored++;
        } else {
          // Process died while server was down — keep as idle so user can
          // see the session and manually close it when ready
          session.status = SESSION_STATUS.IDLE;
          session.animationState = ANIMATION_STATE.IDLE;
          session.cachedPid = null;
          session.events = session.events || [];
          session.events.push({
            type: 'ServerRestart',
            detail: 'Server restarted — session preserved (process ended while server was down)',
            timestamp: Date.now(),
          });
          session.lastTerminalId = session.terminalId;
          session.terminalId = null;
          sessions.set(id, session);
          restored++;
        }
      } else {
        // No PID cached — restore as-is, processMonitor will handle it
        sessions.set(id, session);
        restored++;
      }
    }

    // Post-restoration cleanup: handle stale terminal references and zombie sessions.
    // After a server restart, ALL PTY terminals are dead (children of the old node process).
    // sshManager.terminals Map is always empty on fresh start.
    let sshCleaned = 0;
    const nonSshCleanupIds: string[] = [];
    for (const [id, session] of sessions) {
      // SSH sessions: clear stale terminalId + handle zombies
      if (session.source === 'ssh') {
        // Clear stale terminalId on ALL SSH sessions — terminals never survive restart
        if (session.terminalId) {
          if (!session.lastTerminalId) {
            session.lastTerminalId = session.terminalId;
          }
          session.terminalId = null;
        }

        // SSH sessions without cachedPid in non-ended status — keep as idle,
        // user must manually close them via the UI close button
        if (!session.cachedPid && session.status !== SESSION_STATUS.ENDED && session.status !== SESSION_STATUS.IDLE) {
          session.status = SESSION_STATUS.IDLE;
          session.animationState = ANIMATION_STATE.IDLE;
          session.events = session.events || [];
          session.events.push({
            type: 'ServerRestart',
            detail: 'Server restarted — SSH session preserved (no PID, terminal lost)',
            timestamp: Date.now(),
          });
          sshCleaned++;
        }
      } else if (session.status === SESSION_STATUS.ENDED) {
        // Non-SSH ended sessions: mark for ServerRestart event tagging (kept for auto-linking)
        nonSshCleanupIds.push(id);
      }
    }
    if (sshCleaned > 0) {
      log.info('session', `Post-restart: ${sshCleaned} SSH sessions transitioned to idle (preserved for user)`);
    }
    // Mark non-SSH ended sessions with ServerRestart event for auto-linking eligibility.
    // Sessions are NOT auto-deleted — user must manually close them via the UI.
    if (nonSshCleanupIds.length > 0) {
      for (const id of nonSshCleanupIds) {
        const s = sessions.get(id);
        if (s && !s.events?.some(e => e.type === 'ServerRestart')) {
          s.events = s.events || [];
          s.events.push({
            type: 'ServerRestart',
            detail: 'Server restarted — session preserved',
            timestamp: Date.now(),
          });
        }
      }
    }

    // Restore project session counters
    if (snapshot.projectSessionCounters) {
      for (const [name, count] of Object.entries(snapshot.projectSessionCounters) as [string, number][]) {
        projectSessionCounters.set(name, count);
      }
    }

    // Restore pidToSession map (supplements per-session PID caching above)
    if (snapshot.pidToSession) {
      for (const [pid, sid] of Object.entries(snapshot.pidToSession) as [string, string][]) {
        const numPid = Number(pid);
        // Only restore if the session exists and the PID is still alive
        if (sessions.has(sid) && isPidAlive(numPid)) {
          pidToSession.set(numPid, sid);
        }
      }
    }

    // Restore pendingResume entries — these survive Ctrl+C so Priority 0
    // can disambiguate "which session was being resumed" on next start.
    // Terminal IDs are stale (PTYs died), but the path-based fallback in
    // Priority 0 only needs oldSessionId + projectPath to match.
    let pendingResumeRestored = 0;
    if (snapshot.pendingResume) {
      for (const [termId, info] of Object.entries(snapshot.pendingResume) as [string, PendingResume][]) {
        // Only restore if the referenced session still exists in the map
        if (info.oldSessionId && sessions.has(info.oldSessionId)) {
          pendingResume.set(termId, {
            ...info,
            // Refresh timestamp so autoIdleManager's 2-minute cleanup
            // doesn't immediately garbage-collect restored entries
            timestamp: Date.now(),
          });
          pendingResumeRestored++;
        }
      }
    }

    // Restore eventSeq
    if (snapshot.eventSeq) {
      eventSeq = snapshot.eventSeq;
    }

    // Repair any Map key / sessionId mismatches (defensive — prevents duplicate cards)
    let keyRepairs = 0;
    const repairList: Array<{ oldKey: string; newKey: string; session: Session }> = [];
    for (const [id, session] of sessions) {
      if (session.sessionId && id !== session.sessionId) {
        repairList.push({ oldKey: id, newKey: session.sessionId, session });
      }
    }
    for (const { oldKey, newKey, session } of repairList) {
      sessions.delete(oldKey);
      // If the correct key already exists, keep the newer session
      if (sessions.has(newKey)) {
        const existing = sessions.get(newKey)!;
        if ((session.lastActivityAt || 0) > (existing.lastActivityAt || 0)) {
          sessions.set(newKey, session);
        }
      } else {
        sessions.set(newKey, session);
      }
      keyRepairs++;
    }
    if (keyRepairs > 0) {
      log.warn('session', `Repaired ${keyRepairs} Map key/sessionId mismatches in snapshot`);
    }

    // Deduplicate: remove sessions with identical projectPath+source that are ended
    // and whose sessionId differs (stale leftover from interrupted re-key)
    const seenPaths = new Map<string, string[]>(); // projectPath -> [sessionId, ...]
    const dupsToRemove: string[] = [];
    for (const [id, session] of sessions) {
      if (session.status !== SESSION_STATUS.ENDED || !session.projectPath) continue;
      const key = `${session.projectPath}|${session.source}`;
      if (!seenPaths.has(key)) {
        seenPaths.set(key, [id]);
      } else {
        seenPaths.get(key)!.push(id);
      }
    }
    for (const [, ids] of seenPaths) {
      if (ids.length <= 1) continue;
      // Keep the one with the most recent activity, remove the rest
      const sorted = ids
        .map(id => ({ id, lastActivity: sessions.get(id)!.lastActivityAt || 0 }))
        .sort((a, b) => b.lastActivity - a.lastActivity);
      for (let i = 1; i < sorted.length; i++) {
        dupsToRemove.push(sorted[i].id);
      }
    }
    if (dupsToRemove.length > 0) {
      for (const id of dupsToRemove) {
        sessions.delete(id);
      }
      log.info('session', `Removed ${dupsToRemove.length} duplicate ended sessions (same path+source) during snapshot load`);
    }

    invalidateSessionsCache();
    log.info('session', `Snapshot loaded: ${restored} sessions restored (preserved as idle), ${ended} already ended, ${pidToSession.size} PIDs tracked, ${pendingResumeRestored} pendingResume entries`);

    return { mqOffset: snapshot.mqOffset || 0 };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn('session', `Snapshot load failed: ${msg} — starting fresh`);
    return null;
  }
}

/**
 * Start periodic snapshot saving.
 */
export function startPeriodicSave(getMqOffset?: () => number): void {
  if (snapshotTimer) return;
  snapshotTimer = setInterval(() => {
    const offset = getMqOffset ? getMqOffset() : lastSnapshotMqOffset;
    saveSnapshot(offset);
  }, SNAPSHOT_INTERVAL_MS);
}

/** Stop periodic snapshot saving. */
export function stopPeriodicSave(): void {
  if (snapshotTimer) {
    clearInterval(snapshotTimer);
    snapshotTimer = null;
  }
}

// Summarize tool input for the tool log detail panel
function summarizeToolInput(toolInput: Record<string, unknown> | undefined, toolName: string): string {
  if (!toolInput) return '';
  switch (toolName) {
    case 'Read': return (toolInput.file_path as string) || '';
    case 'Write': return (toolInput.file_path as string) || '';
    case 'Edit': return (toolInput.file_path as string) || '';
    // A hook payload is untrusted: a non-string command must not throw out of the event handler.
    case 'Bash': return (typeof toolInput.command === 'string' ? toolInput.command : '').substring(0, 120);
    case 'Grep': return `${(toolInput.pattern as string) || ''} in ${(toolInput.path as string) || 'cwd'}`;
    case 'Glob': return (toolInput.pattern as string) || '';
    case 'WebFetch': return (toolInput.url as string) || '';
    case 'Agent': case 'Task': return (toolInput.description as string) || '';
    default: return JSON.stringify(toolInput).substring(0, 100);
  }
}

// Async broadcast helper — lazy imports wsManager to avoid circular deps
async function broadcastAsync(data: unknown): Promise<void> {
  // Telling clients a session changed means the snapshot's copy of it is stale: getAllSessions() holds
  // COPIES, so a change made in place never reaches them on its own. Dirtying the cache here covers
  // every path that broadcasts without a hook behind it (process exit, resume timeout, connecting timeout).
  if ((data as { type?: string } | null)?.type === WS_TYPES.SESSION_UPDATE) invalidateSessionsCache();
  const { broadcast } = await import('./wsManager.js');
  broadcast(data as { type: string; [key: string]: unknown });
}

/** What is stored under a session's old id goes to its new one. The windows hear the queue the new id had already: a
 *  phone holds the queues of the sessions it can see only. */
function migrateStored(oldId: string, newId: string): void {
  const queue = dbMigrateSessionId(oldId, newId);
  if (!queue || queue.items.length === 0) return;
  broadcastAsync({ type: WS_TYPES.QUEUE_UPDATE, ...queue, originClientId: null }).catch(() => { /* the next save tells them */ });
}

// #48: Reduced from 50ms to 20ms for snappier real-time updates
const BROADCAST_DEBOUNCE_MS = 20;
let pendingBroadcasts: Array<{ type: string; session?: Session; [key: string]: unknown }> = [];
let broadcastDebounceTimer: ReturnType<typeof setTimeout> | null = null;

async function debouncedBroadcast(data: { type: string; session?: Session; [key: string]: unknown }): Promise<void> {
  pendingBroadcasts.push(data);
  if (broadcastDebounceTimer) return;
  broadcastDebounceTimer = setTimeout(async () => {
    const batch = pendingBroadcasts;
    pendingBroadcasts = [];
    broadcastDebounceTimer = null;
    // Deduplicate: for session_update, keep only the latest per sessionId
    const seen = new Map<string, typeof batch[number]>();
    for (const item of batch) {
      if (item.type === WS_TYPES.SESSION_UPDATE && item.session?.sessionId) {
        seen.set(item.session.sessionId, item);
      } else {
        // #40: Use type as key for non-session broadcasts to deduplicate within the batch
        // (e.g., multiple team_update events collapse to one)
        seen.set(item.type, item);
      }
    }
    for (const item of seen.values()) {
      await broadcastAsync(item);
    }
  }, BROADCAST_DEBOUNCE_MS);
}

/**
 * Forget the session_updates for this session that still wait out the 20 ms debounce. For a caller that broadcasts the
 * card itself right now: what waits was copied from an older card and would go out AFTER the newer one, putting back
 * whatever changed in between. The updates of other sessions, and every other message, keep waiting.
 */
function dropPendingSessionUpdates(sessionId: string): void {
  pendingBroadcasts = pendingBroadcasts.filter(
    (item) => !(item.type === WS_TYPES.SESSION_UPDATE && item.session?.sessionId === sessionId),
  );
}

// Broadcast helper for approval timer
async function broadcastSessionUpdate(session: Session): Promise<void> {
  // Dirty the snapshot NOW, not when the debounce below fires: a client that connects in those
  // 20 ms (or whose snapshot is read in the same tick) must not be handed the pre-change copy.
  invalidateSessionsCache();
  // hookProcessor may still hold this session's last hook update (its 250 ms throttle), a copy
  // taken before this change; sent after this one it would undo it on every client (Oct 23 2026:
  // the P a transcript read sets, a user cancel). Bring it up to date, as a restart does. Lazy:
  // hookProcessor imports this module.
  void import('./hookProcessor.js')
    .then(({ refreshPendingSessionUpdate }) => refreshPendingSessionUpdate(session.sessionId, session))
    .catch(() => undefined);
  await debouncedBroadcast({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
}

// ---- Plan usage (each CLI's subscription limits) ----
// Account-wide, so the freshest reading per CLI goes on every live session of
// that CLI — see planUsageService.ts for why it is not looked up per session.

/** hookProcessor throttles its session updates by 250 ms; an update sent sooner can land under one that still carries the old value. */
const PLAN_USAGE_BROADCAST_DELAY_MS = 300;
/** A session is a reason to look at plan usage only while it can still be using the plan. */
const isLiveSession = (session: Session): boolean => session.status !== SESSION_STATUS.ENDED;
/** attachPlanUsage runs on every hook event, so a persistent fault may be reported at most this often. */
/**
 * `background_tasks` types that never count as background shells: subagents have their own
 * hold, and agent-team teammates are separate sessions whose status stays `running` while idle.
 */
const NON_SHELL_TASK_TYPES: ReadonlySet<string> = new Set(['subagent', 'teammate']);

const PLAN_USAGE_WARN_INTERVAL_MS = 60_000;
let planUsageWarnedAt = 0;

const planUsageService = createPlanUsageService(
  {
    liveClis() {
      const clis = new Set<PlanCli>();
      for (const session of sessions.values()) {
        const cli = isLiveSession(session) ? planCliOf(session) : null;
        if (cli) clis.add(cli);
      }
      return clis;
    },
    apply(cli, usage) {
      const changed = applyUsageToSessions(sessions.values(), cli, usage, isLiveSession);
      if (changed.length === 0) return;
      invalidateSessionsCache();
      setTimeout(() => {
        for (const { sessionId } of changed) {
          const live = sessions.get(sessionId);
          if (live) void broadcastSessionUpdate(live);
        }
      }, PLAN_USAGE_BROADCAST_DELAY_MS).unref?.();
    },
  },
  [createClaudeSnapshotSource(), createCodexRolloutSource()],
);

/**
 * Put the freshest known plan usage on a session as it is created or reports in,
 * and at the turn boundaries that move the numbers ask for a new reading: a
 * prompt going in, and — once the status line has had a moment to render — a
 * turn coming out.
 *
 * Plan usage is decoration: it is called from the middle of handleEvent, after
 * the session has been mutated and before its aliasing, baton migration and
 * replay-buffer work, so a throw here would leave the hook half-processed.
 * Contain it, and say so (at most once a minute — this runs on every event).
 */
function attachPlanUsage(session: Session, eventName?: string): void {
  try {
    const cli = planCliOf(session);
    if (!cli) return;
    const known = planUsageService.latest(cli);
    if (known) applyUsageToSessions([session], cli, known, isLiveSession);
    const delay = kickDelayFor(eventName);
    if (delay !== null) planUsageService.kick(cli, delay);
  } catch (err) {
    const now = Date.now();
    if (Math.abs(now - planUsageWarnedAt) < PLAN_USAGE_WARN_INTERVAL_MS) return; // abs: a clock stepped back must not mute it for the whole step
    planUsageWarnedAt = now;
    log.warn('plan-usage', `could not attach plan usage to ${session.sessionId?.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function startPlanUsage(): void {
  planUsageService.start();
}

export function stopPlanUsage(): void {
  planUsageService.stop();
}

// ---- Live model + effort (sessionRuntime.ts) -------------------------------
// What the session header's model · effort chip shows, and — written back into
// `model` / `effortLevel` when they are valid launch flags — what every resume,
// restart and workspace restore relaunches the session with.

/** How often the transcript watchers are re-synced even with no hook arriving. */
const RUNTIME_SYNC_INTERVAL_MS = 30_000;
/**
 * A Codex session whose rollout was not found searches again after 5 s, doubling per
 * miss up to 10 min: Codex may create the file only at the first turn, and a miss
 * walks every day folder.
 */
const CODEX_ROLLOUT_RETRY_MIN_MS = 5_000;
const CODEX_ROLLOUT_RETRY_MAX_MS = 10 * 60_000;
let runtimeSyncTimer: ReturnType<typeof setInterval> | null = null;

const tracksRuntime = (session: Session): boolean => isLiveSession(session);

/** Codex session id → its rollout file (`null` = not found at `checkedAt`, `misses` times running). */
const codexRollouts = new Map<string, { path: string | null; checkedAt: number; misses: number }>();
const codexRetryMs = (misses: number): number =>
  Math.min(CODEX_ROLLOUT_RETRY_MIN_MS * 2 ** Math.max(0, misses - 1), CODEX_ROLLOUT_RETRY_MAX_MS);
const codexRolloutLookups = new Set<string>();

/** The file this session's runtime is read from: Claude's transcript, Codex's rollout. */
function runtimeSourcePath(session: Session): string | undefined {
  if (!isCodexSession(session)) return session.transcriptPath || undefined;
  return codexRollouts.get(session.sessionId)?.path ?? undefined;
}

/** After a prompt, how long to wait before looking once more for a rollout that was not there. */
const CODEX_ROLLOUT_PROMPT_RETRY_MS = 2_000;

/**
 * Codex writes its rollout at the session's first prompt, which can come long after
 * SessionStart, when the lookup's backoff has grown to minutes. A prompt looks again now
 * and once more shortly after, so a stop in that turn is seen.
 */
function lookAgainForCodexRollout(session: Session): void {
  const { sessionId } = session;
  if (!isCodexSession(session) || codexRollouts.get(sessionId)?.path) return;
  codexRollouts.delete(sessionId);
  const timer = setTimeout(() => {
    if (codexRollouts.get(sessionId)?.path) return;
    codexRollouts.delete(sessionId);
    syncRuntimeWatch();
  }, CODEX_ROLLOUT_PROMPT_RETRY_MS);
  timer.unref?.();
}

/** Find a Codex session's rollout in the background; the next sync starts watching it. */
function lookUpCodexRollout(sessionId: string, now: number): void {
  const known = codexRollouts.get(sessionId);
  if (known && (known.path || now - known.checkedAt < codexRetryMs(known.misses))) return;
  if (codexRolloutLookups.has(sessionId)) return;
  codexRolloutLookups.add(sessionId);
  findCodexRollout(sessionId)
    .then((path) => {
      codexRollouts.set(sessionId, { path, checkedAt: Date.now(), misses: path ? 0 : (known?.misses ?? 0) + 1 });
      if (path) syncRuntimeWatch();
    })
    .catch((err: unknown) => {
      codexRollouts.set(sessionId, { path: null, checkedAt: Date.now(), misses: (known?.misses ?? 0) + 1 });
      log.debug('session-runtime', `codex rollout lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => codexRolloutLookups.delete(sessionId));
}

function applyRuntimeReading(session: Session, reading: RuntimeReading): void {
  const next = mergeRuntime(session.runtime, reading);
  if (!next) return;
  const visible = runtimeVisiblyChanged(session.runtime, next);
  // The latest model + effort become the launch flags, so a resume relaunches on them.
  const flags = launchFlagsFromRuntime(next, { model: session.model, effortLevel: session.effortLevel });
  const flagsChanged = flags.model !== session.model || flags.effortLevel !== session.effortLevel;
  session.runtime = next;
  if (flags.model !== undefined) session.model = flags.model;
  session.effortLevel = flags.effortLevel;
  // The client's workspace snapshot is built from what it was last sent: a changed
  // launch flag must reach it even when the chip would look the same.
  if (!visible && !flagsChanged) return;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

const runtimeWatch = createRuntimeWatch({
  applyToSession(sessionId, reading) {
    const resolved = resolveSessionId(sessionId);
    const session = resolved ? sessions.get(resolved) : undefined;
    // Status-line snapshots come from Claude's tap only; Codex reads its rollout.
    if (session && tracksRuntime(session) && !isCodexSession(session)) applyRuntimeReading(session, reading);
  },
  applyToTranscript(path, reading) {
    for (const session of sessions.values()) {
      if (tracksRuntime(session) && runtimeSourcePath(session) === path) applyRuntimeReading(session, reading);
    }
  },
  applyToStoppedTurn(path, stopped) {
    for (const session of sessions.values()) {
      if (tracksRuntime(session) && runtimeSourcePath(session) === path) endTurnStoppedByUser(session, stopped);
    }
  },
  applyToStopHooks(path, settled) {
    for (const session of sessions.values()) {
      if (session.stopHooksSince && runtimeSourcePath(session) === path && settled()) endStopHooks(session);
    }
  },
});

/** Claude's Stop hooks have finished: a prompt sent now starts at once. */
function endStopHooks(session: Session): void {
  if (!session.stopHooksSince) return;
  session.stopHooksSince = null;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/**
 * After a Stop: the hooks may already be done (fast hooks finish before AASC's own MQ read),
 * and then the transcript watcher saw the summary before there was a mark to clear.
 */
function checkStopHooksNow(session: Session, transcriptPath: string | undefined): void {
  const since = session.stopHooksSince;
  if (!since || !transcriptPath) return;
  void readTranscriptTail(transcriptPath)
    .then((lines) => {
      if (lines && session.stopHooksSince === since && stopHooksSettled(lines)) endStopHooks(session);
    })
    .catch(() => undefined);
}

/**
 * Watch exactly the transcripts (Claude) and rollouts (Codex) of live sessions. Called
 * after every hook and on a timer, so no teardown path has to remember to stop a
 * watcher. It runs mid-handleEvent, so it must never throw.
 */
function syncRuntimeWatch(): void {
  try {
    const now = Date.now();
    const paths: string[] = [];
    const liveCodex = new Set<string>();
    for (const session of sessions.values()) {
      if (!tracksRuntime(session)) continue;
      if (isCodexSession(session)) {
        liveCodex.add(session.sessionId);
        lookUpCodexRollout(session.sessionId, now);
      }
      const path = runtimeSourcePath(session);
      if (path) paths.push(path);
    }
    for (const id of codexRollouts.keys()) {
      if (!liveCodex.has(id)) codexRollouts.delete(id);
    }
    runtimeWatch.syncTranscripts(paths);
  } catch (err) {
    log.debug('session-runtime', `sync failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function startSessionRuntime(): void {
  runtimeWatch.start();
  syncRuntimeWatch();
  if (!runtimeSyncTimer) {
    runtimeSyncTimer = setInterval(syncRuntimeWatch, RUNTIME_SYNC_INTERVAL_MS);
    runtimeSyncTimer.unref?.();
  }
}

export function stopSessionRuntime(): void {
  if (runtimeSyncTimer) clearInterval(runtimeSyncTimer);
  runtimeSyncTimer = null;
  runtimeWatch.stop();
}

/** The chip's "sync" button: read a CLI's usage files now instead of waiting for the poll or the watch. */
export function syncPlanUsage(cli: PlanCli): Promise<PlanUsageSyncResult> {
  return planUsageService.sync(cli);
}

/**
 * Process an incoming hook event, updating the session state machine.
 */
export function handleEvent(hookData: HookPayload): HandleEventResult | null {
  const { session_id, hook_event_name, cwd } = hookData;
  if (!session_id) return null;

  // A restart closed this event's terminal on purpose. Whatever its dying agent
  // still reports (a SessionEnd, a last PostToolUse with its old pid) belongs to a
  // process the card no longer has, but it names the card's own session id, so
  // matching would find the card and apply it to the new terminal's session.
  if (isRestartedAwayEvent(hookData.agent_terminal_id, session_id)) {
    log.debug('session', `Dropped ${hook_event_name} from restarted-away terminal ${hookData.agent_terminal_id?.slice(0, 12)}`);
    return null;
  }

  if (hookData.claude_pid) {
    const env = [
      `pid=${hookData.claude_pid}`,
      hookData.tty_path ? `tty=${hookData.tty_path}` : null,
      hookData.term_program ? `term=${hookData.term_program}` : null,
      hookData.tab_id ? `tab=${hookData.tab_id}` : null,
      hookData.vscode_pid ? `vscode_pid=${hookData.vscode_pid}` : null,
      hookData.tmux ? `tmux=${hookData.tmux.pane}` : null,
      hookData.window_id ? `x11win=${hookData.window_id}` : null,
    ].filter(Boolean).join(' ');
    log.info('session', `event=${hook_event_name} session=${session_id?.slice(0,8)} ${env}`);
  } else {
    log.info('session', `event=${hook_event_name} session=${session_id?.slice(0,8)} cwd=${cwd || 'none'}`);
  }
  log.debugJson('session', 'Full hook data', hookData);

  // Match or create session (delegated to sessionMatcher)
  // Returns null when hook doesn't match any SSH terminal (SSH-only mode)
  const cardBefore = sessions.get(session_id);
  const terminalBefore = cardBefore?.terminalId ?? cardBefore?.lastTerminalId ?? null;
  const session = matchSession(hookData, sessions, pendingResume, pidToSession, projectSessionCounters);
  if (!session) return null;
  // The card was brought back in a new terminal (sessionMatcher `bringsBack`): what its dead agent left is no card's.
  if (session.replacesId && session.sessionId === session_id && terminalBefore && terminalBefore !== session.terminalId
    && LOCAL_TERMINAL_HOSTS.has(session.sshConfig?.host ?? 'localhost')) {
    void closeLeftShell(terminalBefore);
  }

  // When a session is re-keyed (replacesId is set), absorb any CONNECTING session for the
  // same path that was created by workspace auto-load. After server restart:
  //   - Priority 0.5 re-keys the old ended session (keeping its stale terminalId)
  //   - Workspace auto-load created a fresh CONNECTING session for the same path
  //   - Without merging, the CONNECTING card persists as a duplicate
  // By merging, the re-keyed session gets the fresh SSH terminal and the orphan is removed.
  //
  // BUT only when this session does NOT already own a LIVE terminal. The original
  // comment claimed this was "safe for Priority 1/2/3 because those consume the
  // CONNECTING session during re-key" — that's false when TWO sessions share a
  // workDir (e.g. two restored/created in the same dir): session #1 matches its
  // OWN terminal via Priority 1, but session #2's CONNECTING placeholder is still
  // in the map. Without this guard, session #1 would absorb #2's terminal,
  // overwriting its live terminalId — then #2's Claude matches the now-stolen id
  // and both collapse into one card (data loss). The Priority-0.5 case this merge
  // exists for keeps a DEAD terminalId (its PTY died on server restart), so its
  // own terminal is not live and the merge still runs.
  if (session.replacesId && cwd) {
    // Guard: only absorb when this session's OWN terminal is NOT live. Priority 0.5
    // keeps a DEAD terminalId (its PTY died on server restart) and genuinely needs
    // the fresh auto-load terminal; a same-dir Priority-1 re-key just bound a LIVE
    // terminal, and the other CONNECTING placeholder is a DIFFERENT session.
    const ownTerminalLive = !!session.terminalId
      && getTerminals().some((t) => t.terminalId === session.terminalId);
    if (!ownTerminalLive) {
      const normalizedCwd = cwd.replace(/\/$/, '');
      for (const [orphanKey, orphan] of sessions) {
        if (
          orphanKey !== session.sessionId &&
          orphan.terminalId &&
          orphan.status === SESSION_STATUS.CONNECTING &&
          orphan.projectPath?.replace(/\/$/, '') === normalizedCwd
        ) {
          session.terminalId = orphan.terminalId;
          if (orphan.opsTerminalId) session.opsTerminalId = orphan.opsTerminalId;
          // A central's marker goes with its terminal, and so does its absence: the survivor is the central
          // the restore launched, or a plain session when the restore had to launch it plain (server/mcp,
          // Ruling 16), whatever the snapshot's card said. Removing the orphan card does not revoke the
          // central (server/mcp/lifecycle.ts). In place, like the rest of this block: `session` is used below.
          session.central = orphan.central;
          // Hands-off (server/mcp) is a protection, so the absorb only ever adds it: the survivor is hands-off
          // when either card was (the restore may know of a flag the server's snapshot lacked).
          if (orphan.handsOff) session.handsOff = true;
          if (orphan.sshConfig) session.sshConfig = orphan.sshConfig;
          if (orphan.sshHost) session.sshHost = orphan.sshHost;
          if (orphan.sshCommand) session.sshCommand = orphan.sshCommand;
          sessions.delete(orphanKey);
          invalidateSessionsCache();
          broadcastAsync({ type: WS_TYPES.SESSION_REMOVED, sessionId: orphanKey });
          log.info('session', `Merged orphan CONNECTING terminal ${orphan.terminalId?.slice(0,8)} into re-keyed session ${session.sessionId?.slice(0,8)} (path=${normalizedCwd})`);
          break;
        }
      }
    }
  }

  // Auto-revive sessions that were marked ended by ServerRestart but whose Claude process survived.
  // This happens when Claude runs in tmux/screen and keeps sending hooks after server restart.
  const REVIVABLE_EVENTS: Set<string> = new Set([
    EVENT_TYPES.SESSION_START, EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.PRE_TOOL_USE, EVENT_TYPES.POST_TOOL_USE,
    EVENT_TYPES.PERMISSION_REQUEST, EVENT_TYPES.STOP,
  ]);
  if (session.status === SESSION_STATUS.ENDED
      && session.events?.some(e => e.type === 'ServerRestart')
      && REVIVABLE_EVENTS.has(hook_event_name)) {
    session.endedAt = null;
    session.isHistorical = false;
    session.events.push({
      type: 'AutoRevived',
      detail: `Session auto-revived on ${hook_event_name} — process survived server restart`,
      timestamp: Date.now(),
    });
    log.info('session', `AUTO-REVIVE: session ${session_id?.slice(0,8)} revived on ${hook_event_name}`);
  }

  invalidateSessionsCache();
  session.lastActivityAt = Date.now();

  // Store startup command from hook enrichment (first occurrence wins).
  // Skips subagent sessions (parent_session_id present) since their command is meaningless.
  // A central's MCP flags (server/mcp/launch.ts) are dropped on the way in, like the status-line tap
  // inside sanitizeModelInCommand: `ps` shows them as a bare `--mcp-config {…${AASC_MCP_TOKEN}…}`, and a
  // resume replays this string, which typed into the central's live shell would put its token in argv.
  // The terminal now runs another agent than its stored command (Dec 19 2026: Codex quit, `claude` typed in the same
  // terminal). That agent's SessionStart carries its own launch line: keep it, so Restart and the Switch menu agree,
  // and drop the old agent's effort, runtime and resume id, which were its own (as setSessionAgent does).
  const hookAgent = hookCliOf(hookData.cli_source);
  const storedAgent = inferCliSource(session.startupCommand || session.sshCommand || session.sshConfig?.command);
  if (hook_event_name === EVENT_TYPES.SESSION_START && !hookData.parent_session_id
      && typeof hookData.startup_command === 'string' && hookData.startup_command
      && storedAgent && storedAgent !== hookAgent && inferCliSource(hookData.startup_command) === hookAgent) {
    log.info('session', `${session_id?.slice(0, 8)} now runs ${hookAgent} (was ${storedAgent}): launch command replaced`);
    session.startupCommand = stripCentralLaunch(sanitizeModelInCommand(hookData.startup_command));
    session.effortLevel = undefined;
    session.runtime = undefined;
    session.launchResumeId = undefined;
  }
  if ('startup_command' in hookData && hookData.startup_command
      && !session.startupCommand && !hookData.parent_session_id) {
    session.startupCommand = stripCentralLaunch(sanitizeModelInCommand(hookData.startup_command));
    log.debug('session', `Stored startupCommand for ${session_id?.slice(0,8)}: ${session.startupCommand.slice(0,80)}`);
  }

  // Only a string names a CLI (a crafted POST /api/hooks can send anything): every reader below,
  // isCodexSession among them, calls string methods on it.
  // Claude's hook script sends no cli_source (every other relay tags itself), so an untagged hook is Claude's: keeping
  // the old value left a card that went from Codex to Claude in one terminal showing Codex (Dec 19 2026).
  session.cliSource = typeof hookData.cli_source === 'string' && hookData.cli_source ? hookData.cli_source : hookCliOf(undefined);

  const eventEntry: SessionEvent = {
    type: hook_event_name,
    timestamp: Date.now(),
    detail: ''
  };

  // Recovery signal for the auto-resume watchdog. These four events mean the
  // CLI took a prompt and is doing work, which is the only proof that whatever
  // the terminal printed earlier didn't actually kill the turn. `Stop` is NOT
  // in this list: a 529 ends in `Stop` exactly like a clean finish, so clearing
  // there would erase the fault before anything could act on it.
  if (
    session.interruption
    && (hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT
      || hook_event_name === EVENT_TYPES.PRE_TOOL_USE
      || hook_event_name === EVENT_TYPES.POST_TOOL_USE
      || hook_event_name === EVENT_TYPES.SESSION_START)
  ) {
    log.debug('session', `Interruption cleared for ${session_id?.slice(0, 8)} by ${hook_event_name}`);
    session.interruption = null;
  }
  // Any hook means the CLI is up: a start-up failure shown on the card is over (Dec 11 2026).
  if (session.startupError) session.startupError = null;

  // Claude's suggested next prompt (promptSuggestionCapture.ts) answers the turn that just ended:
  // any hook of a new turn, the end of this one or a /clear makes it stale. A Stop watches again.
  if (
    session.promptSuggestion
    && (hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT
      || hook_event_name === EVENT_TYPES.PRE_TOOL_USE
      || hook_event_name === EVENT_TYPES.SESSION_START
      || hook_event_name === EVENT_TYPES.STOP
      || hook_event_name === EVENT_TYPES.SESSION_END)
  ) {
    session.promptSuggestion = null;
  }

  // A user cancel holds the prompt queue until the user acts. Their own next
  // prompt is that action (so is a brand-new session). Not PreToolUse: a
  // cancel stops the turn, and nothing else should silently release the hold.
  // Either event also starts a new turn, which makes any transcript check
  // still pending from the last Stop stale (see scheduleInterruptCheck).
  if (
    hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT
    || hook_event_name === EVENT_TYPES.SESSION_START
  ) {
    turnGeneration.set(session, (turnGeneration.get(session) ?? 0) + 1);
    if (session.userCancelledAt) {
      log.debug('session', `User cancel cleared for ${session_id?.slice(0, 8)} by ${hook_event_name}`);
      session.userCancelledAt = null;
    }
  }
  noteTurnId(session, hook_event_name, hookData);
  noteAgentModelFromHook(session, hookData);
  if (hook_event_name === EVENT_TYPES.USER_PROMPT_SUBMIT) lookAgainForCodexRollout(session);

  // In-process subagent runs for the AGENTS tab (subagentTracker.ts). A
  // PreToolUse applies it below, where the tool summary exists, and learns
  // which subagent (if any) made the call; every other event applies it here.
  const applySubagentEvent = (toolTarget: string | null): string | null => {
    const tracked = trackSubagentEvent(
      session_id, session.subagents ?? [], hook_event_name,
      hookData as unknown as Record<string, unknown>, toolTarget, Date.now(),
    );
    session.subagents = tracked.runs;
    return tracked.toolAgentId;
  };
  if (hook_event_name !== EVENT_TYPES.PRE_TOOL_USE) applySubagentEvent(null);

  // Before the event sets the status: what the screen showed is over, or the hooks tell it from here.
  if (endsTerminalQuestion(hook_event_name)) dropTerminalQuestion(session);
  // A note belongs to one run of Claude. Still on screen after a /clear, it is read again at the next output.
  if (hook_event_name === EVENT_TYPES.SESSION_START || hook_event_name === EVENT_TYPES.SESSION_END) session.terminalNote = null;

  // What the session waits on, structured for the phone's cards (AASC-43): raised by
  // PermissionRequest and PreToolUse of a question or plan, cleared when the call ends.
  const requestBefore = session.pendingRequest ?? null;
  const pendingRequest = nextPendingRequest(
    session.pendingRequest ?? null, hook_event_name,
    hookData as unknown as Record<string, unknown>, requestCliOf(session.cliSource), Date.now(),
  );
  if (pendingRequest !== (session.pendingRequest ?? null)) session.pendingRequest = pendingRequest;

  // A context compaction in progress, for the status marks and the phone's "Compacting" hint.
  const compacting = nextCompacting(
    session.compacting ?? null, hook_event_name, hookData as unknown as Record<string, unknown>, Date.now(),
  );
  if (compacting !== (session.compacting ?? null)) session.compacting = compacting;

  // Claude's Stop hooks still running after Stop: a prompt sent now is held (the phone's "Finishing up").
  const stopHooksSince = nextStopHooksSince(
    session.stopHooksSince ?? null, hook_event_name,
    isCodexSession(session) ? 'codex' : session.cliSource?.toLowerCase() || 'claude', Date.now(),
  );
  if (stopHooksSince !== (session.stopHooksSince ?? null)) session.stopHooksSince = stopHooksSince;

  // Every hook names the transcript, not only SessionStart: `EnterWorktree` moves a running
  // session's file into the worktree's projects folder, and a path kept from the start pointed
  // the phone's Chat and the interrupt / proceed checks at a file that is gone.
  if ('transcript_path' in hookData && hookData.transcript_path && hookData.transcript_path !== session.transcriptPath) {
    session.transcriptPath = hookData.transcript_path;
  }

  // Every hook carries the session's permission mode, and Shift+Tab changes it mid-session (Nov 25 2026): read at
  // SessionStart and PermissionRequest only, a central switched to `auto` kept a null mode and `centralCap` answered
  // `default` (then a cap; since Dec 24 2026 only the default of a session it opens). An event without one keeps the mode. `plan` is a passing
  // stop, never recorded here, so a restart does not reopen in it (a session STARTED in plan still records it below).
  const eventMode = 'permission_mode' in hookData && typeof hookData.permission_mode === 'string' ? hookData.permission_mode : '';
  if (eventMode !== '' && eventMode !== 'plan' && eventMode !== session.permissionMode) session.permissionMode = eventMode;
  // Kept apart for the default mode of the sessions a plain session opens (mcp/permissionCap.ts, Dec 15 2026).
  if (eventMode !== '' && (eventMode === 'plan') !== (session.planMode === true)) session.planMode = eventMode === 'plan';
  // A restored launch holds one of the few restore slots until its CLI reports (launchQueue.ts, Nov 25 2026).
  if (session.terminalId) releaseRestoreLaunch(session.terminalId);

  const statusBefore = session.status;
  switch (hook_event_name) {
    case EVENT_TYPES.SESSION_START: {
      session.status = SESSION_STATUS.IDLE;
      // Startup, resume, /clear and /compact all start clean: no subagent from
      // before can still be running under this session. Without the reset one
      // lost SubagentStop held the prompt queue until 15 minutes of silence.
      session.subagentCount = 0;
      session.backgroundTaskCount = 0;
      session.backgroundTasks = null;
      session.animationState = ANIMATION_STATE.IDLE;
      session.model = hookData.model || session.model;
      if ('permission_mode' in hookData && hookData.permission_mode) session.permissionMode = hookData.permission_mode;
      // A new conversation (startup, /clear) owes no "proceed". A resume (an app restart rebuilt
      // the card) keeps what it had until its transcript says (Codex has none to read), and a
      // /compact is the same conversation.
      {
        const startSource = 'source' in hookData ? hookData.source : undefined;
        if (startSource === 'resume') {
          scheduleProceedCheck(session, 'transcript_path' in hookData && typeof hookData.transcript_path === 'string' ? hookData.transcript_path : undefined);
        } else if (startSource !== 'compact') {
          session.pendingProceedAt = null;
        }
      }

      // Update projectPath from the hook's actual cwd — ONLY for SSH sessions.
      // For remote SSH, createTerminalSession resolves '~' to LOCAL homedir
      // (e.g. /Users/kason) but the hook reports the REMOTE cwd (e.g. /home/user/project).
      // Without this correction, Priority 0 path matching fails on resume/reconnect.
      // Display-only sessions (VS Code, Terminal, iTerm, etc.) already have the
      // correct path from createDefaultSession — don't touch them to avoid
      // overwriting their source-derived projectName.
      if (cwd && cwd !== session.projectPath && session.source === 'ssh') {
        const oldPath = session.projectPath;
        session.projectPath = cwd;
        session.projectName = cwd.split('/').filter(Boolean).pop() || session.projectName;
        // Preserve source — NEVER overwrite (VS Code, Terminal, ssh, etc.)
        log.info('session', `Updated SSH projectPath: ${oldPath} → ${cwd} (from hook cwd)`);
      }

      // Restore prompt history from DB when it was cleared (e.g. after importSnapshot's
      // clear-all wipe). This ensures the PROMPTS tab is populated even after a workspace
      // resume that wiped the in-memory state before re-creating sessions.
      if (session.promptHistory.length === 0) {
        const dbPrompts = dbGetPrompts(session_id);
        if (dbPrompts.length > 0) {
          // The DB holds prompts at FULL length, so replay them through the same
          // caps a live prompt goes through — otherwise a restore reintroduces
          // exactly the megabyte history the caps exist to prevent.
          session.promptHistory = [];
          for (const p of dbPrompts) pushPrompt(session.promptHistory, p);
          log.info('session', `Restored ${dbPrompts.length} prompt(s) from DB for ${session_id?.slice(0,8)}`);
        }
      }

      eventEntry.detail = `Session started (${('source' in hookData ? hookData.source : undefined) || 'startup'})`;
      log.debug('session', `SessionStart: ${session_id?.slice(0,8)} project=${session.projectName} model=${session.model}`);

      // Priority 0: Direct link via CLAUDE_CODE_PARENT_SESSION_ID env var
      let teamResult: { teamId: string; team: TeamSerialized } | null = null;
      if (hookData.parent_session_id) {
        teamResult = linkByParentSessionId(
          session_id,
          hookData.parent_session_id,
          hookData.agent_type || 'unknown',
          hookData.agent_name || null,
          hookData.team_name || null,
          sessions
        );
        if (teamResult) {
          eventEntry.detail += ` [Team: ${teamResult.teamId} via env]`;
          log.debug('session', `Subagent linked to team ${teamResult.teamId} via parent_session_id`);
        }
      }

      // Fallback: path-based pending subagent matching (backward compatible)
      if (!teamResult) {
        teamResult = findPendingSubagentMatch(session_id, session.projectPath, sessions);
        if (teamResult) {
          eventEntry.detail += ` [Team: ${teamResult.teamId}]`;
          log.debug('session', `Subagent matched to team ${teamResult.teamId}`);
        }
      }
      break;
    }

    case EVENT_TYPES.USER_PROMPT_SUBMIT:
      session.status = SESSION_STATUS.PROMPTING;
      session.animationState = ANIMATION_STATE.WALKING;
      session.emote = EMOTE.WAVE;
      session.pendingProceedAt = null; // any prompt, from any device, is the follow-up
    {
      const promptText = ('prompt' in hookData ? hookData.prompt : undefined) || '';
      const promptAt = Date.now();
      session.currentPrompt = trimCurrentPrompt(promptText);
      // Persist the FULL text first. `pushPrompt` may truncate the in-memory
      // copy, and the dbUpsertSession below re-inserts from that capped copy —
      // writing the original here means the OR IGNORE dedup keeps the full row.
      // Same timestamp on both, or the UNIQUE(session_id, timestamp) key misses.
      dbInsertFullPrompt(session.sessionId, promptText, promptAt);
      // Its images live only in Claude's temp cache: AASC keeps a copy for the queue's History (promptImages.ts).
      void savePromptImages(session.sessionId, promptText, promptAt);
      // Enforces the 50-entry cap AND a total character budget — a single pasted
      // file could otherwise make one session's history a megabyte on its own.
      pushPrompt(session.promptHistory, { text: promptText, timestamp: promptAt });
    }
      eventEntry.detail = (('prompt' in hookData ? hookData.prompt : undefined) || '').substring(0, 80);

      // Auto-generate a title from project name + counter + short prompt summary.
      // Fires when the session has no title yet, when it was started without one
      // (its title is the folder's address, Jan 2 2027), OR when it still carries the
      // static "Clone of …" / "Fork of …" template — so a cloned/forked session
      // is re-titled from its own first prompt instead of keeping the origin's
      // name. The template check makes this one-shot (the regenerated title no
      // longer matches the template) and never clobbers a manual rename.
      if (!session.title || isFolderTitle(session) || isCloneForkTemplateTitle(session.title)) {
        const counter = projectSessionCounters.get(session.projectName) || 1;
        session.title = buildAutoTitle(
          session.projectName,
          counter,
          ('prompt' in hookData ? hookData.prompt : undefined) || ''
        );
      }
      break;

    case EVENT_TYPES.PRE_TOOL_USE: {
      session.status = SESSION_STATUS.WORKING;
      session.animationState = ANIMATION_STATE.RUNNING;
      const toolName = ('tool_name' in hookData ? hookData.tool_name : undefined) || 'Unknown';
      session.toolUsage[toolName] = (session.toolUsage[toolName] || 0) + 1;
      session.totalToolCalls++;
      // Store detailed tool log entry for the detail panel
      const toolInput = ('tool_input' in hookData ? hookData.tool_input : undefined) as Record<string, unknown> | undefined;
      const toolInputSummary = summarizeToolInput(toolInput, toolName);
      const toolInputFull = toolInputDetail(toolName, toolInput, toolInputSummary);
      const toolAgentId = applySubagentEvent(toolInputSummary);
      session.toolLog.push({
        tool: toolName,
        input: toolInputSummary,
        timestamp: Date.now(),
        ...(toolInputFull ? { detail: toolInputFull } : {}),
        ...(toolAgentId ? { agentId: toolAgentId } : {}),
      });
      dropStaleToolDetail(session.toolLog);
      if (session.toolLog.length > 200) session.toolLog.shift();
      eventEntry.detail = `${toolName}`;

      // Approval/input detection via timer (delegated to approvalDetector). The
      // terminal-tail sampler lets the timer tell a genuine approval wait from an
      // active thinking/working spinner (suppresses false "approval" during long
      // xhigh-effort thinking). The permission mode is THIS event's — the user can
      // Shift+Tab mid-session, after the session's recorded mode was taken — and in
      // bypass/dontAsk mode no approval timer is armed at all (a real dialog there
      // is reported by PermissionRequest and the permission_prompt Notification).
      startApprovalTimer(
        session_id, session, toolName, toolInputSummary, broadcastSessionUpdate,
        (sid) => sessions.get(sid),
        (s) => (s.terminalId ? getTerminalOutputTail(s.terminalId) : null),
        ('permission_mode' in hookData && typeof hookData.permission_mode === 'string' && hookData.permission_mode)
          || session.permissionMode,
        async (s) => (s.terminalId ? (await readTerminalScreenCells(s.terminalId))?.map((row) => row.map((c) => c.ch).join('')) ?? null : null),
      );
      break;
    }

    case EVENT_TYPES.POST_TOOL_USE:
      // Tool completed — cancel approval timer, stay working
      clearApprovalTimer(session_id, session);
      session.status = SESSION_STATUS.WORKING;
      eventEntry.detail = `${('tool_name' in hookData ? hookData.tool_name : undefined) || 'Tool'} completed`;
      break;

    case EVENT_TYPES.STOP: {
      // Clear any pending tool approval timer
      clearApprovalTimer(session_id, session);

      const wasHeavyWork = session.totalToolCalls > 10 &&
        session.status === SESSION_STATUS.WORKING;
      // Session finished its turn — waiting for user's next prompt
      session.status = SESSION_STATUS.WAITING;
      // Claude draws its next-prompt suggestion a second or so after this; Codex's CLI has none.
      if (session.terminalId && !isCodexSession(session)) watchTerminalForSuggestion(session.terminalId);
      if (wasHeavyWork) {
        session.animationState = ANIMATION_STATE.DANCE;
        session.emote = null;
      } else {
        session.animationState = ANIMATION_STATE.WAITING;
        session.emote = EMOTE.THUMBS_UP;
      }
      eventEntry.detail = wasHeavyWork ? 'Heavy work done — ready for input' : 'Ready for your input';

      // Store response if present — try multiple possible field names
      const rawResponse = ('response' in hookData ? hookData.response : undefined)
        || ('last_assistant_message' in hookData ? hookData.last_assistant_message : undefined)
        || ('message' in hookData ? hookData.message : undefined)
        || ('stop_reason_str' in hookData ? hookData.stop_reason_str : undefined)
        || '';
      // A Codex turn that failed sends no Stop, so one with an answer ran to its end: what the terminal seemed to
      // say (a limit, an error) was the answer's own text. Claude's Stop also ends a failed turn and clears nothing.
      if (session.interruption && isCodexSession(session) && typeof rawResponse === 'string' && rawResponse.trim()
        && !rawResponse.trim().startsWith(session.interruption.line.replace(/^[^\p{L}\p{N}]+/u, ''))) {
        log.info('session', `Interruption cleared for ${session.sessionId.slice(0, 8)}: its Codex turn finished with an answer`);
        session.interruption = null;
      }
      // Codex ends a reply with a memory citation (codexMemoryCitation.ts): out of the log, and
      // out of the proceed check's tail, where a long one hides the ask.
      const responseText = isCodexSession(session) && typeof rawResponse === 'string'
        ? stripCodexMemoryCitation(rawResponse)
        : rawResponse;
      // Does the answer end by asking for "proceed" (the P reminder, proceedRequest.ts)? Read
      // from the full text: the excerpt below keeps its start, and the ask is at the end. No
      // text in the hook: the transcript says.
      if (responseText) {
        session.pendingProceedAt = asksForProceed(responseText) ? Date.now() : null;
        // Dec 10 2026: a missing or false P could not be traced (nothing logged where it is decided).
        log.debug('session', `proceed ${session.pendingProceedAt ? 'owed' : 'not owed'} on ${session.sessionId.slice(0, 8)} (Stop text, ${String(responseText).length} chars, ends ${JSON.stringify(String(responseText).slice(-80))})`);
      } else {
        log.debug('session', `proceed: Stop on ${session.sessionId.slice(0, 8)} carried no answer text; reading the transcript`);
        session.pendingProceedAt = null;
        scheduleProceedCheck(
          session,
          ('transcript_path' in hookData && typeof hookData.transcript_path === 'string' ? hookData.transcript_path : undefined)
            ?? session.transcriptPath,
          PROCEED_CHECK_DELAYS_MS,
        );
      }
      if (responseText) {
        const excerpt = responseText.substring(0, 2000);
        session.responseLog.push({ text: excerpt, timestamp: Date.now() });
        if (session.responseLog.length > 50) session.responseLog.shift();
      }

      // Reset tool counter for next turn
      session.totalToolCalls = 0;

      // Claude Code lists its in-flight background work on every Stop. The
      // subagents in it are the ones still running, so the count is reset
      // from that instead of trusting every SubagentStart/Stop to arrive.
      const backgroundTasks = 'background_tasks' in hookData ? hookData.background_tasks : undefined;
      if (Array.isArray(backgroundTasks)) {
        session.subagentCount = backgroundTasks.filter(
          (t) => !!t && typeof t === 'object' && (t as { type?: unknown }).type === 'subagent',
        ).length;
        // Shells and monitors still running hold the queue just like subagents
        // (teammates never do — see NON_SHELL_TASK_TYPES):
        // the turn is not truly over until they report finished.
        session.backgroundTaskCount = backgroundTasks.filter(
          (t) => !!t && typeof t === 'object'
            && !NON_SHELL_TASK_TYPES.has(String((t as { type?: unknown }).type ?? ''))
            && !FINISHED_TASK_STATUSES.has(String((t as { status?: unknown }).status ?? '')),
        ).length;
      }
      // The whole list too, for the phone's Agents tab (Claude's own Background panel).
      const listed = toBackgroundTasks(backgroundTasks, session.backgroundTasks, Date.now());
      if (listed) session.backgroundTasks = listed;

      scheduleInterruptCheck(
        session,
        ('transcript_path' in hookData && typeof hookData.transcript_path === 'string' ? hookData.transcript_path : undefined)
          ?? session.transcriptPath,
        'prompt_id' in hookData && typeof hookData.prompt_id === 'string' ? hookData.prompt_id : undefined,
      );
      // OpenCode and Antigravity write no transcript marker AASC reads: their Stop itself says the user cancelled.
      if (requestCliOf(session.cliSource) === null && 'stop_reason' in hookData && hookData.stop_reason === 'USER_CANCELED') {
        confirmUserCancel(session);
      }
      checkStopHooksNow(
        session,
        ('transcript_path' in hookData && typeof hookData.transcript_path === 'string' ? hookData.transcript_path : undefined)
          ?? session.transcriptPath,
      );
      break;
    }

    case EVENT_TYPES.SUBAGENT_START: {
      session.subagentCount++;
      session.emote = EMOTE.JUMP;
      // Claude's own ids (agent_id/agent_type are the team env here, see subagentTracker.ts).
      const spawned = subagentIdentity(hookData as unknown as Record<string, unknown>);
      const spawnedType = spawned?.type || hookData.agent_type || 'unknown';
      const spawnedId = spawned?.id || hookData.agent_id;
      eventEntry.detail = `Subagent spawned (${spawnedType}${hookData.agent_name ? ' ' + hookData.agent_name : ''}${spawnedId ? ' #' + spawnedId.slice(0, 8) : ''})`;
      // Store agent name on session if available from enriched hook
      if (hookData.agent_name) {
        session.lastSubagentName = hookData.agent_name;
      }
      // Track pending subagent for team auto-detection (delegated to teamManager)
      addPendingSubagent(session_id, session.projectPath, hookData.agent_type, hookData.agent_id);
      break;
    }

    case EVENT_TYPES.SUBAGENT_STOP:
      session.subagentCount = Math.max(0, session.subagentCount - 1);
      eventEntry.detail = `Subagent finished`;
      break;

    case EVENT_TYPES.PERMISSION_REQUEST: {
      // Real signal that user approval is needed — replaces timeout-based heuristic
      clearApprovalTimer(session_id, session);
      const permTool = ('tool_name' in hookData ? hookData.tool_name : undefined) || session.pendingTool || 'Unknown';
      session.status = SESSION_STATUS.APPROVAL;
      session.approvalSource = 'permission_request';
      session.animationState = ANIMATION_STATE.WAITING;
      session.waitingDetail = ('tool_input' in hookData && hookData.tool_input)
        ? `Approve ${permTool}: ${summarizeToolInput(hookData.tool_input as Record<string, unknown>, permTool)}`
        : `Approve ${permTool}`;
      // The mode itself is recorded above, for every event; a request without one keeps it rather than blanking it.
      eventEntry.detail = `Permission request: ${permTool}`;
      break;
    }

    case EVENT_TYPES.POST_TOOL_USE_FAILURE: {
      // Tool call failed — cancel approval timer, mark the failure in tool log
      clearApprovalTimer(session_id, session);
      session.status = SESSION_STATUS.WORKING;
      const failedTool = ('tool_name' in hookData ? hookData.tool_name : undefined) || 'Tool';
      // Mark the failing agent's latest call to this tool as failed. With
      // subagents running in parallel the newest entry can be another agent's,
      // so match the caller too (the leader's own calls carry no agentId).
      const failedBy = subagentIdentity(hookData as unknown as Record<string, unknown>)?.id;
      for (let i = session.toolLog.length - 1; i >= 0; i--) {
        const entry = session.toolLog[i];
        if (entry.tool !== failedTool || entry.agentId !== failedBy) continue;
        if (!entry.failed) {
          entry.failed = true;
          entry.error = ('error' in hookData ? hookData.error : undefined)
            || ('message' in hookData ? hookData.message : undefined)
            || 'Failed';
        }
        break;
      }
      const errorMsg = ('error' in hookData ? hookData.error : undefined);
      eventEntry.detail = `${failedTool} failed${errorMsg ? ': ' + errorMsg.substring(0, 80) : ''}`;
      break;
    }

    case EVENT_TYPES.TEAMMATE_IDLE:
      eventEntry.detail = `Teammate idle: ${hookData.agent_name || hookData.agent_id || 'unknown'}`;
      break;

    case EVENT_TYPES.TASK_COMPLETED:
      eventEntry.detail = `Task completed: ${('task_description' in hookData ? hookData.task_description : undefined) || ('task_id' in hookData ? hookData.task_id : undefined) || 'unknown'}`;
      session.emote = EMOTE.THUMBS_UP;
      break;

    case EVENT_TYPES.PRE_COMPACT:
      eventEntry.detail = 'Context compaction starting';
      break;

    case EVENT_TYPES.POST_COMPACT:
      eventEntry.detail = 'Context compaction completed';
      break;

    case EVENT_TYPES.NOTIFICATION: {
      const message = 'message' in hookData ? hookData.message : undefined;
      eventEntry.detail = message || ('title' in hookData ? hookData.title : undefined) || 'Notification';
      // A real permission dialog is open ("Claude needs your permission to use X").
      // The backstop for PermissionRequest, which can land BEFORE its PreToolUse
      // (each hook is appended by its own detached shell) and then be overwritten
      // back to working — with no approval timer left in bypass/dontAsk mode to
      // catch it. Only while a tool call is still open, so a late notification
      // never flips a call that already finished.
      if (
        'notification_type' in hookData && hookData.notification_type === 'permission_prompt'
        && session.status === SESSION_STATUS.WORKING
        && toolCallInFlight(session.events)
      ) {
        clearApprovalTimer(session_id, null); // stop the heuristic; keep pendingTool for the robot
        session.status = SESSION_STATUS.APPROVAL;
        session.approvalSource = 'notification';
        session.pendingRequest = guessPendingRequest(
          session.pendingRequest ?? null, session.pendingTool || session.toolLog.at(-1)?.tool || 'Unknown',
          'notification', requestCliOf(session.cliSource), Date.now(),
        );
        session.animationState = ANIMATION_STATE.WAITING;
        session.waitingDetail = message || 'Approval needed';
      }
      // OpenCode's plugin: its last open dialog was answered. The command it allowed may run for minutes before its
      // PostToolUse, and OpenCode's screen shows none of the spinners dialogCloseWatch looks for.
      if (
        'notification_type' in hookData && hookData.notification_type === 'permission_replied'
        && session.status === SESSION_STATUS.APPROVAL && session.approvalSource === 'permission_request'
      ) {
        session.status = SESSION_STATUS.WORKING;
        session.animationState = ANIMATION_STATE.RUNNING;
        session.approvalSource = null;
        session.pendingRequest = null;
        session.waitingDetail = null;
        eventEntry.detail = 'Permission answered';
      }
      break;
    }

    case EVENT_TYPES.SESSION_END: {
      const endReason = 'reason' in hookData ? hookData.reason : undefined;
      // `/clear` is not a death: the same process fires SessionStart with a new id 2–5 s later,
      // and Priority 1b re-keys this card. Ending it here let pinnedRespawn (2 s backoff) relaunch
      // the old conversation first: one duplicate pinned card per /clear. The pid stays cached, so
      // the process monitor still ends the card if the CLI really dies in between.
      if (endReason === 'clear') {
        session.status = SESSION_STATUS.IDLE;
        session.animationState = ANIMATION_STATE.IDLE;
        session.waitingDetail = null;
        session.pendingProceedAt = null;
        session.subagentCount = 0;
        session.backgroundTaskCount = 0;
        session.backgroundTasks = null;
        eventEntry.detail = 'Conversation cleared (/clear)';
        break;
      }
      session.status = SESSION_STATUS.ENDED;
      // A session AASC put to sleep (sessionSleep.ts) ends quietly: it is resting, not dead.
      session.animationState = session.asleepAt ? ANIMATION_STATE.IDLE : ANIMATION_STATE.DEATH;
      session.endedAt = Date.now();
      session.pendingProceedAt = null;
      session.subagentCount = 0;
      session.backgroundTaskCount = 0;
      session.backgroundTasks = null;
      eventEntry.detail = `Session ended (${endReason || 'unknown'})`;

      // Release PID cache for this session
      if (session.cachedPid) {
        log.debug('session', `releasing pid=${session.cachedPid} from session=${session_id?.slice(0,8)}`);
        pidToSession.delete(session.cachedPid);
        session.cachedPid = null;
      }

      // Team cleanup (delegated to teamManager)
      handleTeamMemberEnd(session_id, sessions);

      // Keep all ended sessions in memory — user must manually close via UI close button
      if (session.source === 'ssh') {
        session.isHistorical = true;
        // The dead-process check may have unlinked it already, when this hook comes late: blanking it here made the
        // card's own old shell look like another session's, and its central came back plain (Jan 2 2027).
        session.lastTerminalId = session.terminalId ?? session.lastTerminalId;
        // Keep terminalId alive — the PTY shell is still running even though Claude exited.
        // terminalId is nulled when the PTY actually dies (registerTerminalExitCallback).
      }
      // Non-SSH sessions are also kept (no auto-delete)
      break;
    }
  }

  holdForSubagentDialog(session, hook_event_name, requestBefore, statusBefore);

  // Keep last 50 events
  session.events.push(eventEntry);
  if (session.events.length > 50) session.events.shift();

  // Persist to SQLite on key state transitions
  const DB_PERSIST_EVENTS: Set<string> = new Set([
    EVENT_TYPES.SESSION_START, EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.STOP, EVENT_TYPES.SESSION_END,
  ]);
  if (DB_PERSIST_EVENTS.has(hook_event_name)) {
    dbUpsertSession(session);
  }

  attachPlanUsage(session, hook_event_name);
  syncRuntimeWatch();

  // Before the delta is built and before the hook pipeline tells this terminal's listeners (Ruling P4-41). A hook from
  // another terminal than the card's (an adoption by path, sessionMatcher P2/P3) hears neither (Ruling P4-53); nor does
  // one with no terminal id but a tty, a CLI in another terminal app: AASC keeps no PTY's tty to match (P4-59).
  const hookTerminal = hookData.agent_terminal_id;
  const ttyOnly = !hookTerminal && typeof hookData.tty_path === 'string' && hookData.tty_path !== '';
  if (!ttyOnly && (!hookTerminal || !session.terminalId || hookTerminal === session.terminalId)) {
    hearTerminal(session.terminalId ?? hookTerminal, session);
  }

  const result: HandleEventResult = { session: { ...session } };
  // Migrate DB records when session is re-keyed (e.g., after claude --resume)
  if (session.replacesId) {
    // Keep the old terminal ID resolvable via getSession() so that
    // FloatingTerminalPanel can still use terminalId as originSessionId
    // after the session re-keys to its real Claude session ID.
    sessionAliases.set(session.replacesId, session_id);
    migrateStored(session.replacesId, session_id);
    repointFamily(session.replacesId, session_id);
    // A restored card resumed an older conversation id (launchResumeId): links naming that id, as parent or child, follow.
    const resumed = session.launchResumeId;
    if (resumed && resumed !== session_id && resumed !== session.replacesId) {
      moveFamily(resumed, session_id);
      repointFamily(resumed, session_id);
    }
    hydrateFamily(session);
    if (session.openedBy) result.session = { ...session };
    // Carry the multi-device control baton across the re-key. A session is
    // re-keyed from its `term-*` placeholder to the CLI's real UUID moments
    // after launch, so a baton claimed at creation would be stranded under an id
    // that no longer exists — silently demoting the device that just launched
    // the session to a spectator on it.
    migrateControl(session.replacesId, session_id);
  }
  // Clean up one-time re-key flag
  delete session.replacesId;
  // Include team info if session belongs to a team
  const teamId = getTeamIdForSession(session_id);
  if (teamId) {
    const teamData = getTeam(teamId);
    if (teamData) result.team = teamData;
  }

  eventSeq++;

  return result;
}

export function getAllSessions(): Record<string, Session> {
  if (!sessionsCacheDirty && sessionsCache) {
    return sessionsCache;
  }
  const result: Record<string, Session> = {};
  for (const [id, session] of sessions) {
    // Defensive: always key by session.sessionId to prevent key mismatch bugs.
    // If Map key diverged from sessionId (e.g., after re-key edge case), fix it.
    const key = session.sessionId || id;
    if (id !== key) {
      log.warn('session', `Key mismatch: Map key=${id?.slice(0,8)} vs sessionId=${key?.slice(0,8)} — using sessionId`);
    }
    result[key] = { ...session };
  }
  sessionsCache = result;
  sessionsCacheDirty = false;
  return result;
}

/**
 * Clear the session's pending request once the answer route wrote an answer to it
 * (AASC-43), so a second tap or another device is told "already answered" instead of
 * typing into whatever the CLI shows next. Only the request named. Returns the updated
 * session for the caller to broadcast, or null when the session or request is gone.
 */
export function clearPendingRequest(sessionId: string, requestId: string): Session | null {
  const resolved = resolveSessionId(sessionId);
  const session = resolved ? sessions.get(resolved) : undefined;
  if (!session?.pendingRequest || session.pendingRequest.id !== requestId) return null;
  session.pendingRequest = null;
  invalidateSessionsCache();
  return { ...session };
}

/** The session on this terminal, live. */
function sessionOnTerminal(terminalId: string): Session | undefined {
  for (const s of sessions.values()) if (s.terminalId === terminalId) return s;
  return undefined;
}

/** The question its terminal showed is over: the card is what it was before. */
function dropTerminalQuestion(session: Session): void {
  if (session.terminalQuestion) Object.assign(session, withoutQuestion(session));
}

/** What the screen watch needs of a terminal's card (terminalQuestionWiring.ts); null without one. No copy: runs often. */
export function questionCardOn(terminalId: string): { sessionId: string; look: boolean; shown: string | null; cli: string | null } | null {
  const s = sessionOnTerminal(terminalId);
  if (!s || s.status === SESSION_STATUS.ENDED) return null;
  return { sessionId: s.sessionId, look: mayAskOnScreen(s), shown: s.terminalQuestion?.id ?? null, cli: s.cliSource ?? null };
}

/** The terminal shows this question now, or none (null). `alert`: nobody is at it, so the card asks for an answer. */
export function setTerminalQuestion(terminalId: string, question: ScreenQuestion | null, alert: boolean): void {
  const session = sessionOnTerminal(terminalId);
  if (!session || session.status === SESSION_STATUS.ENDED || (!question && !session.terminalQuestion)) return;
  Object.assign(session, question ? questionPatch(session, question, alert, Date.now()) : withoutQuestion(session));
  log.info('session', question
    ? `Terminal question on ${session.sessionId.slice(0, 8)}: ${question.options.length} answers, ${session.status}`
    : `Terminal question gone from ${session.sessionId.slice(0, 8)}`);
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/** What the note watch needs of a terminal's card (terminalNoteWatch.ts). A dialog covers the note, so it isn't read then. */
export function noteCardOn(terminalId: string): { sessionId: string; look: boolean; shown: string | null; cli: string | null } | null {
  const s = sessionOnTerminal(terminalId);
  if (!s || s.status === SESSION_STATUS.ENDED) return null;
  const covered = s.status === SESSION_STATUS.APPROVAL || s.status === SESSION_STATUS.INPUT || !!s.pendingRequest || !!s.terminalQuestion;
  return { sessionId: s.sessionId, look: !covered && !s.asleepAt, shown: s.terminalNote?.id ?? null, cli: s.cliSource ?? null };
}

/** The note above this terminal's input box now, or none. Never touches the status: a note asks for nothing. */
export function setTerminalNote(terminalId: string, note: ScreenNote | null): void {
  const session = sessionOnTerminal(terminalId);
  if (!session || session.status === SESSION_STATUS.ENDED || (!note && !session.terminalNote)) return;
  session.terminalNote = note && {
    id: note.id, label: note.label, text: note.text, ...(note.more ? { more: note.more } : {}), options: note.options,
  };
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/** The run mode a device just switched this session to (runMode.ts): the next hook would say so, but only once it works. */
export function noteRunMode(sessionId: string, mode: ScreenMode): void {
  const resolved = resolveSessionId(sessionId);
  const session = resolved ? sessions.get(resolved) : undefined;
  if (!session) return;
  // Plan is a passing stop, as in the hooks: the mode it returns to stays.
  session.planMode = mode === 'plan';
  if (mode !== 'plan') session.permissionMode = mode;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/**
 * The model an OpenCode or Antigravity session was just seen on or moved to (agentModelRouter.ts). For showing only: it
 * never becomes a launch flag, as Claude's and Codex's do (applyRuntimeReading); those flags are not these CLIs'.
 */
export function noteAgentModel(sessionId: string, model: string, effort: string | null): void {
  const resolved = resolveSessionId(sessionId);
  const session = resolved ? sessions.get(resolved) : undefined;
  if (!session || (session.runtime?.model === model && (session.runtime?.effort ?? null) === effort)) return;
  session.runtime = mergeRuntime(session.runtime, agentRuntimeReading(model, effort)) ?? session.runtime;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/** Is the session on this terminal waiting for the user? No copy: runs per keystroke (dialogCloseWatch). */
export function isAwaitingAnswerOnTerminal(terminalId: string): boolean {
  for (const s of sessions.values()) {
    if (s.terminalId === terminalId) {
      return s.status === SESSION_STATUS.APPROVAL || s.status === SESSION_STATUS.INPUT;
    }
  }
  return false;
}

/**
 * The user answered the dialog in the terminal and the agent is working again
 * (dialogCloseWatch saw its spinner come back): leave approval/input now, so the "!"
 * and the alarm stop, instead of waiting for the hook that would have ended it.
 * Clears the subagent-dialog hold too, or the next event would put approval back.
 * pendingTool stays: the robot still shows the running tool.
 */
export function releaseAnsweredDialog(terminalId: string): boolean {
  let session: Session | undefined;
  for (const s of sessions.values()) {
    if (s.terminalId === terminalId) { session = s; break; }
  }
  if (!session) return false;
  if (session.status !== SESSION_STATUS.APPROVAL && session.status !== SESSION_STATUS.INPUT) return false;
  session.status = SESSION_STATUS.WORKING;
  session.animationState = ANIMATION_STATE.RUNNING;
  session.pendingRequest = null;
  session.waitingDetail = null;
  session.approvalSource = null;
  session.terminalQuestion = null;
  statusUnderSubagentDialog.delete(session);
  log.info('session', `Dialog answered in terminal: ${session.sessionId.slice(0, 8)} back to working`);
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
  return true;
}

export function getSession(sessionId: string): Session | null {
  const resolved = resolveSessionId(sessionId);
  const session = resolved ? sessions.get(resolved) : null;
  return session ? { ...session } : null;
}

/**
 * Resolve a possibly stale session ID to the current Map key.
 *
 * Workspace restore can create an alias chain (saved term ID -> fresh term ID
 * -> hook UUID). Follow the whole chain instead of stopping after one hop so
 * actions issued from an old card still target the canonical session.
 */
export function resolveSessionId(sessionId: string): string | null {
  return followSessionAlias(
    sessionId,
    (id) => sessions.has(id),
    (id) => sessionAliases.get(id),
  );
}

/**
 * Find the live session currently bound to a terminalId (its `terminalId`
 * field, which survives CLI-session re-keying). Used to resolve the fork parent
 * for a popup spawned from inside a floating terminal, enabling recursive
 * context inheritance.
 */
export function getSessionByTerminalId(terminalId: string): Session | null {
  for (const s of sessions.values()) {
    if (s.terminalId === terminalId) return { ...s };
  }
  return null;
}

/**
 * Owning session for a primary or explicitly attached ops terminal, without copying it.
 *
 * Exists for the `terminal_input` hot path (the multi-device write gate runs per
 * keystroke), where the `{ ...s }` clone above would allocate a whole session
 * object per character typed. Callers that only need "which session owns this
 * PTY" must use this one.
 */
export function getSessionIdByTerminalId(terminalId: string): string | null {
  for (const s of sessions.values()) {
    if (s.terminalId === terminalId || s.opsTerminalId === terminalId) return s.sessionId;
  }
  return null;
}

/**
 * Register an alias so that getSession(originalId) resolves to the session
 * stored under newId. Used during workspace import to map snapshot IDs to
 * freshly created terminal IDs.
 */
/** Note the CLI session a restore launched this card to resume (Session.launchResumeId). */
export function setLaunchResumeId(sessionId: string, resumeId: string): void {
  const session = sessions.get(sessionId);
  if (!session || session.sessionId === resumeId) return;
  const updated = { ...session, launchResumeId: resumeId };
  sessions.set(sessionId, updated);
  noteSessionLaunch(updated);
  invalidateSessionsCache();
  // The workspace auto-save reads it off the client's copy, which may hear nothing else until a prompt.
  broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...updated } }).catch(() => { /* the next update carries it */ });
}

/**
 * A Switch agent (agentSwitch.ts, Dec 11 2026): the card now runs `cliSource` from `startupCommand`. The previous
 * agent's model, effort, runtime and transcript go (they were its own), and `agentHistory` gains the one it left.
 * Set right after the restart opened the new terminal and before the new agent's first hook: Priority 3 adopts a
 * CONNECTING card only for its own agent.
 */
export function setSessionAgent(sessionId: string, patch: { cliSource: string; startupCommand: string; agentHistory: NonNullable<Session['agentHistory']> }): Session | null {
  const id = resolveSessionId(sessionId) ?? sessionId;
  const session = sessions.get(id);
  if (!session) return null;
  const updated: Session = {
    ...session,
    cliSource: patch.cliSource,
    startupCommand: patch.startupCommand,
    agentHistory: patch.agentHistory,
    model: '',
    effortLevel: undefined,
    runtime: undefined,
    transcriptPath: undefined,
    launchResumeId: undefined,
  };
  sessions.set(id, updated);
  noteSessionLaunch(updated);
  invalidateSessionsCache();
  broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...updated } }).catch(() => { /* the next update carries it */ });
  return { ...updated };
}

/**
 * The id to resume this card's conversation by: its own, or, while it is still keyed by its terminal
 * id, the session its restore resumed (Session.launchResumeId).
 */
export function resumableIdOf(session: Pick<Session, 'sessionId' | 'launchResumeId'>): string {
  return /^(?:term|pty)-/.test(session.sessionId) && session.launchResumeId ? session.launchResumeId : session.sessionId;
}

export function registerSessionAlias(originalId: string, newId: string): void {
  if (originalId && newId && originalId !== newId) {
    sessionAliases.set(originalId, newId);
  }
}

/**
 * Find an active (non-ended, non-archived) session that matches the given config.
 * Used to deduplicate when loading sessions from workspace snapshots / config.
 */
export function findActiveSessionByConfig(config: TerminalConfig): Session | null {
  const resolvedHost = config.host || 'localhost';
  const resolvedCommand = config.command || 'claude';
  const resolvedWorkDir = config.workingDir
    ? (config.workingDir.startsWith('~') ? config.workingDir.replace(/^~/, homedir()) : config.workingDir)
    : homedir();

  for (const session of sessions.values()) {
    if (session.status === SESSION_STATUS.ENDED) continue;
    if (session.archived) continue;
    if (session.projectPath !== resolvedWorkDir) continue;
    if ((session.sshHost || 'localhost') !== resolvedHost) continue;
    if ((session.sshCommand || 'claude') !== resolvedCommand) continue;
    // When a session title is provided in the config, require it to match.
    // This prevents collapsing distinct sessions that share the same workDir
    // and command but have different titles (e.g. "MD Task" and "MD").
    if (config.sessionTitle && session.title !== config.sessionTitle) continue;
    return { ...session };
  }
  return null;
}

/**
 * Create a session card immediately when SSH terminal connects (before hooks arrive).
 */
export async function createTerminalSession(terminalId: string, config: TerminalConfig, opsTerminalId?: string): Promise<Session> {
  // When a command is intentionally routed through startupCommand instead of
  // config.command — which happens for term-* sessions whose raw shell command
  // (e.g. `bash`, or anything with shell metachars) is rejected by SSH command
  // validation, so importSnapshot sends command:'' + startupCommand:'<cmd>' —
  // the real command lives in startupCommand. Fall back to it for the stored
  // metadata, otherwise an empty command silently becomes 'claude', which
  // corrupts the workspace snapshot (cmd flips bash→claude), breaks snapshot
  // dedup (the recreated session no longer matches its original), and picks the
  // wrong claude-vs-other connecting timeout.
  const effectiveCommand = config.command || config.startupCommand || 'claude';
  const workDir = config.workingDir
    ? (config.workingDir.startsWith('~') ? config.workingDir.replace(/^~/, homedir()) : config.workingDir)
    : homedir();
  // Electron owns its PTY and registers it over HTTP after spawning. A hook can
  // win that race and create the canonical UUID session first. If so, enrich
  // that existing terminal owner instead of creating a second term/pty card.
  for (const [existingKey, existing] of sessions) {
    if (existing.terminalId !== terminalId) continue;
    registerSessionAlias(terminalId, existing.sessionId);
    // The card that owns this terminal is a central exactly when the terminal was launched as one
    // (server/mcp): a marker it carried from before goes, as a relaunch that fell back to a plain session
    // leaves none (Ruling 16).
    const { central: _previousCentral, ...owner } = existing;
    void _previousCentral;
    const updated: Session = {
      ...owner,
      source: 'ssh',
      isExternal: false,
      sshHost: config.host || 'localhost',
      sshCommand: effectiveCommand,
      cliSource: existing.cliSource || inferCliSource(effectiveCommand),
      startupCommand: existing.startupCommand || config.startupCommand,
      sshConfig: {
        host: config.host || 'localhost',
        port: config.port || 22,
        username: config.username,
        authMethod: config.authMethod || 'key',
        privateKeyPath: config.privateKeyPath,
        workingDir: config.workingDir || '~',
        command: effectiveCommand,
      },
      title: config.sessionTitle || existing.title,
      // The terminal was launched as a central (server/mcp): the card that owns it is that central.
      ...(config.central ? { central: { ...config.central } } : {}),
      // A restore that comes back hands-off says so; the card's own flag (spread above) stays when it does not.
      ...(config.handsOff ? { handsOff: true } : {}),
      ...(config.hookLevel === 'lite' ? { hookLevel: 'lite' as const } : {}),
    };
    sessions.set(existingKey, updated);
    invalidateSessionsCache();
    dbUpsertSession(updated);
    const migration = { ...updated, replacesId: terminalId };
    await broadcastAsync({
      type: WS_TYPES.SESSION_UPDATE,
      session: migration,
    });
    log.info('session', `Reused terminal owner ${updated.sessionId.slice(0, 8)} for late registration ${terminalId}`);
    return migration;
  }
  const projectName = workDir === homedir() ? 'Home' : workDir.split('/').filter(Boolean).pop() || 'SSH Session';
  let defaultTitle = `${config.host || 'localhost'}:${workDir}`;
  const session: Session = {
    sessionId: terminalId,
    projectPath: workDir,
    projectName,
    title: config.sessionTitle || defaultTitle,
    status: SESSION_STATUS.CONNECTING as Session['status'],
    animationState: ANIMATION_STATE.WALKING,
    emote: EMOTE.WAVE,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    endedAt: null,
    currentPrompt: '',
    promptHistory: [],
    toolUsage: {},
    totalToolCalls: 0,
    model: '',
    subagentCount: 0,
    toolLog: [],
    responseLog: [],
    events: [{ type: 'TerminalCreated', detail: `SSH → ${config.host || 'localhost'}`, timestamp: Date.now() }],
    archived: 0,
    source: 'ssh',
    pendingTool: null,
    waitingDetail: null,
    cachedPid: null,
    queueCount: 0,
    terminalId,
    opsTerminalId: opsTerminalId || null,
    hadOpsTerminal: !!opsTerminalId,
    sshHost: config.host || 'localhost',
    sshCommand: effectiveCommand,
    cliSource: inferCliSource(effectiveCommand),
    startupCommand: config.startupCommand,
    permissionMode: config.permissionMode || null,
    sshConfig: {
      host: config.host || 'localhost',
      port: config.port || 22,
      username: config.username,
      authMethod: config.authMethod || 'key',
      privateKeyPath: config.privateKeyPath,
      workingDir: config.workingDir || '~',
      command: effectiveCommand,
      // Every relaunch spreads sshConfig: a phone's new folder stays the person's to trust (AASC-54).
      ...(config.autoConfirmTrust === false ? { autoConfirmTrust: false as const } : {}),
    },
  };
  // Apply optional metadata from workspace snapshot so the first broadcast includes them.
  // Without this, metadata set via separate PUTs after creation would be missing from the
  // initial broadcast, causing auto-save to overwrite the snapshot with stale data.
  if (config.pinned) session.pinned = config.pinned;
  // Its place in PINNED, else the end: a restored pin keeps its slot, a new one goes last.
  if (config.pinned) session.pinOrder = config.pinOrder ?? nextPinOrder(sessions.values());
  // The alert level (src/lib/attention.ts): a restore's own level, else its older switches as one, with the
  // switches kept as its mirror, so older clients read the same thing.
  applyAlertLevel(session, ownAlertLevel(config) ?? null);
  if (config.cardEffectOff) session.cardEffectOff = true;
  // Hands-off (server/mcp) survives a restore like the level does, and is on the first broadcast.
  if (config.handsOff) session.handsOff = true;
  if (config.groupPrivate) session.groupPrivate = true;
  // The Automation mark is on the card from its first broadcast, so the next auto-save keeps it.
  if (config.hookLevel === 'lite') session.hookLevel = 'lite';
  if (config.accentColor) session.accentColor = config.accentColor;
  if (config.characterModel) session.characterModel = config.characterModel;
  // A central (server/mcp) is a property of its card from the first broadcast: the registry finds the
  // central's session by this marker, and every relaunch reads it back from here.
  if (config.central) session.central = { ...config.central };
  // Carry the user's remark through a workspace restore — the session is
  // recreated under a fresh terminal id, so without this the note is dropped on
  // every restart (the app's canonical reload path).
  if (config.remark) session.remark = config.remark;
  // Persist effort + model on the session so floating popups can inherit them
  // (model is otherwise only set later by hooks, which may not have fired yet).
  if (config.effortLevel) session.effortLevel = config.effortLevel;
  if (config.model) session.model = config.model;
  if (config.isFork) {
    session.isFork = true;
    if (config.originSessionId) {
      session.originSessionId = config.originSessionId;
      // A fork, clone or floating AI popup is the origin's child (sessionFamily.ts).
      const parentId = resolveSessionId(config.originSessionId) ?? config.originSessionId;
      if (parentId !== session.sessionId) {
        session.openedBy = { sessionId: parentId, centralId: null, at: session.startedAt, via: config.isFloating ? 'popup' : 'fork' };
        recordFamilyLink(session.sessionId, session.openedBy);
      }
    }
  }
  if (config.isFloating) session.isFloating = true;
  // A saved choice (a restore) wins; otherwise the "share new sessions" default (shareDefault.ts).
  const remoteVisible = initialRemoteVisible(config.remoteVisible);
  if (remoteVisible !== undefined) session.remoteVisible = remoteVisible;
  attachPlanUsage(session);
  sessions.set(terminalId, session);
  invalidateSessionsCache();
  dbUpsertSession(session);

  log.info('session', `Created terminal session ${terminalId} → ${config.host}:${workDir}`);

  await broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });

  // Auto-transition from connecting to idle if hooks don't arrive in time.
  // Non-Claude CLIs: 3s (they never send hooks).
  // Claude: 30s fallback — hooks should arrive via SessionStart, but if the
  // session_id or path doesn't match (e.g. SSH remote path mismatch), the card
  // would be stuck in connecting forever without this safety net.
  const command = effectiveCommand;
  const agentCli = /^(?:\S*\/)?(?:claude|codex)(?:\s|$)/.test(command);
  // Unref'd, and its callback never rejects: a timer that outlives a test file (or the server's shutdown) must not
  // keep the process up or surface as an unhandled rejection (Ruling P4-44).
  const local = LOCAL_TERMINAL_HOSTS.has(config.host || 'localhost');
  const localFolder = local ? workDir : null;
  const leave = (reason: string, atItsInput = true, seenAtInput = false): Promise<void> =>
    leaveConnecting(terminalId, command, agentCli, localFolder, reason, atItsInput, seenAtInput).catch((err: unknown) => {
      log.error('session', `Leaving connecting (${reason}) for ${terminalId} failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  let codexWatch: CodexReadyWatch | null = null;
  const watch = { settled: (): boolean => codexWatch?.showsInput() ?? true };
  const openedAt = Date.now();
  const codexUnheard = (): boolean => codexWatch !== null && sessions.get(terminalId)?.startHeard === false;
  const stopWatch = (): void => {
    if (codexWatch) stopCodexReadyWatch(terminalId, codexWatch);
  };
  const timer = setTimeout(() => {
    // A Codex the timeout marks unheard is watched on: a restore starts its CLIs a few at a time, so this one may not
    // have opened yet, and Codex reports in only at its first prompt.
    // Judged once the leave is done: it reads the screen before it marks the card unheard (Dec 15 2026).
    void leave('connecting timeout', watch.settled()).then(() => {
      if (!codexUnheard()) stopWatch();
    });
  }, agentCli ? 30_000 : 3_000);
  timer.unref?.();
  // A terminal id can be reused (a resume, `/terminals/register`): an older card's watch must not judge this one.
  const older = codexReadyWatches.get(terminalId);
  if (older) stopCodexReadyWatch(terminalId, older);
  // A trusted local Codex leaves as soon as its input row is drawn and settled, not at 30 s (codexReadyWatch.ts).
  if (CODEX_COMMAND_RE.test(command) && localFolder !== null) {
    const cancel = watchCodexReady({
      stillConnecting: () => {
        const waiting = Date.now() - openedAt < CODEX_WATCH_MAX_MS && (sessions.get(terminalId)?.status === (SESSION_STATUS.CONNECTING as string) || codexUnheard());
        if (!waiting) stopWatch();
        return waiting;
      },
      // Any folder (Dec 15 2026): the watch has already seen the input row, which a trust prompt never shows.
      atInput: () => codexForeground(terminalId, command, localFolder),
      tapOutput: (listener) => tapTerminalOutput(terminalId, listener),
      onReady: () => {
        stopCodexReadyWatch(terminalId, cancel);
        clearTimeout(timer);
        if (codexUnheard()) hearTerminal(terminalId, null);
        else void leave('its Codex input settled', true, true);
      },
    });
    codexWatch = cancel;
    codexReadyWatches.set(terminalId, cancel);
  }

  return session;
}

/**
 * The connecting timeout: a card still `connecting` turns idle. A claude/codex card whose terminal sent no hook is
 * marked `startHeard: false` (Rulings P4-35, P4-41): its CLI may be showing a question that fires no hook (its
 * folder-trust prompt), so nothing may type into it for a central until its terminal's first hook clears the mark.
 * Codex too (it sends its first hook only at its first prompt), except where it waits at its input (Ruling P4-46).
 * A plain shell never hooks and is never marked.
 */
async function leaveConnecting(
  terminalId: string, command: string, agentCli: boolean, localFolder: string | null, reason: string, atItsInput: boolean,
  /** The ready watch saw the input row settle with Codex in front: confirmed without another read. */
  seenAtInput = false,
): Promise<void> {
  const first = sessions.get(terminalId);
  if (!first || first.status !== (SESSION_STATUS.CONNECTING as string)) return;
  // Codex at its input is heard: in a folder its trust record lists (Ruling P4-52), or, since Dec 15 2026, in any
  // folder when its screen shows the input row now (a trust prompt or update menu is a numbered menu instead).
  // `atItsInput` false: the watch saw something else (an update menu), whatever the folder. Anything else waits.
  const unheard = agentCli && !terminalHeard(terminalId);
  const ready = unheard && atItsInput
    && (seenAtInput || codexAtItsInput(terminalId, command, localFolder) || (localFolder !== null && await codexReadyOnScreen(terminalId, command)));
  // Re-read after the screen read: a hook may have moved the card on meanwhile.
  const s = sessions.get(terminalId);
  if (!s || s.status !== (SESSION_STATUS.CONNECTING as string)) return;
  s.status = SESSION_STATUS.IDLE;
  if (unheard && !terminalHeard(terminalId)) {
    if (ready) noteTerminalHeard(terminalId);
    else s.startHeard = false;
  }
  s.animationState = ANIMATION_STATE.IDLE;
  s.emote = null;
  // A hookless CLI never reports its model, so recover one from the launch
  // command's `--model` flag — but NEVER stamp the command itself into
  // `model`. That older shortcut left live Codex sessions with
  // `model = "/opt/homebrew/…/bin/codex --dangerously-bypass-approvals-and-sandbox"`,
  // which renders as a multi-line path in the card's model slot (overflowing
  // the 230px rail), would come back as an unquoted `--model <whole command>`
  // on fork/resume/clone, and is dropped by buildSnapshot's safe-charset
  // filter — silently losing the user's pinned model on restore. It also
  // clobbered a model the caller had just set, and its `startsWith('claude')`
  // guard missed path-qualified launches like `/usr/local/bin/claude`.
  if (!s.model) s.model = extractModelFromCommand(command);
  await broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...s } });
  log.info('session', `Auto-transitioned session ${terminalId} to idle after ${reason} (${command})`);
}

/**
 * Terminals whose reconnected Codex the live watch saw settle at its input (Dec 15 2026). The resume timeout's
 * `confirmStart` reads it: the rendered ring of a reused terminal can still hold an older Codex's input row.
 */
const codexLiveReady = new Set<string>();

/** The launch line of a card, as every relaunch path reads it. */
function launchCommandOf(session: Session): string {
  return session.startupCommand || session.sshCommand || session.sshConfig?.command || 'claude';
}

/**
 * A resumed, restarted, reconnected or switched card whose agent reports only at its first prompt: Codex (Dec 15
 * 2026), OpenCode and Antigravity (Dec 29 2026). Such a card sat in `connecting` until the 2-minute resume timeout,
 * past a held prompt's 90 s wait, and the prompt failed; OpenCode's and agy's were then refused for good. A watch of
 * this launch's own output ends `connecting` early: Codex's settled on its input row, with codex in front
 * (`watchCodexReady`, as for a new card); the other two, whose screens AASC can't read, drawn and settled with the
 * agent in front (agentDrawnWatch.ts). The pending resume stays, so the first hook still re-keys this card
 * (Priority 0). Watched up to `CODEX_WATCH_MAX_MS`; a card the resume timeout left unconfirmed is confirmed later.
 * Only Codex's terminal then counts as heard: an unread screen may show a question, where a central types nothing.
 */
function watchReconnectedAgent(cardId: string, terminalId: string, command: string): void {
  const kind = agentKindOfCommand(command);
  const older = codexReadyWatches.get(terminalId);
  if (older) stopCodexReadyWatch(terminalId, older);
  codexLiveReady.delete(terminalId);
  if (kind !== 'codex' && kind !== 'opencode' && kind !== 'antigravity') return;
  const openedAt = Date.now();
  const card = (): Session | undefined => {
    const s = sessions.get(cardId);
    return s && s.terminalId === terminalId ? s : undefined;
  };
  const stillWaiting = (): boolean => {
    const s = card();
    const waiting = Date.now() - openedAt < CODEX_WATCH_MAX_MS
      && !!s && (s.status === (SESSION_STATUS.CONNECTING as string) || s.startHeard === false);
    if (!waiting) stopCodexReadyWatch(terminalId, cancel);
    return waiting;
  };
  const inFront = (): boolean => isAgentProcessName(getForegroundProcess(terminalId));
  const tapOutput = (listener: (chunk: string) => void): (() => void) => tapTerminalOutput(terminalId, listener);
  const onReady = (): void => {
    stopCodexReadyWatch(terminalId, cancel);
    if (kind === 'codex') codexLiveReady.add(terminalId);
    const s = card();
    if (!s) return;
    if (kind === 'codex') noteTerminalHeard(terminalId);
    if (s.status === (SESSION_STATUS.CONNECTING as string)) {
      s.status = SESSION_STATUS.IDLE;
      s.animationState = ANIMATION_STATE.IDLE;
      s.emote = null;
    }
    delete s.startHeard;
    invalidateSessionsCache();
    log.info('session', `RECONNECT: ${kind} ${cardId.slice(0, 8)} settled ${kind === 'codex' ? 'at its input' : 'on its screen'}; startup confirmed`);
    broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...s } }).catch(() => { /* the next update carries it */ });
  };
  const cancel: () => void = kind === 'codex'
    ? watchCodexReady({ stillConnecting: stillWaiting, atInput: inFront, tapOutput, onReady })
    : watchAgentDrawn({ stillWaiting, inFront, tapOutput, onReady });
  codexReadyWatches.set(terminalId, cancel);
}

/** Hosts whose folders are this Mac's: only there is the owner's Codex trust record the one that applies. */
const LOCAL_TERMINAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
/** How long a Codex that has not reported in is watched for its input row. */
const CODEX_WATCH_MAX_MS = 10 * 60_000;
const CODEX_COMMAND_RE = /^(?:\S*\/)?codex(?:\s|$)/;
/** The early-leave watch of each new Codex, or relaunched card (`watchReconnectedAgent`) still connecting, by terminal id. */
const codexReadyWatches = new Map<string, () => void>();

/** Stop one watch (stopping twice is harmless), and forget it unless a newer card's watch took the id. */
function stopCodexReadyWatch(terminalId: string, cancel: () => void): void {
  cancel();
  if (codexReadyWatches.get(terminalId) === cancel) codexReadyWatches.delete(terminalId);
}
const codexTrust = createCodexTrust();

/**
 * A Codex card that counts as heard at its connecting timeout (Ruling P4-46): launched on this Mac in a folder whose
 * real path the owner's Codex trust record lists `trusted` (so Codex shows it no "Trust this folder?" prompt), with
 * codex the terminal's foreground program (the prompt route's own test). It then waits at its input.
 */
/** Codex is this local terminal's foreground program (the prompt route's own test), in any folder. */
function codexForeground(terminalId: string, command: string, localFolder: string | null): boolean {
  return CODEX_COMMAND_RE.test(command) && localFolder !== null && isAgentProcessName(getForegroundProcess(terminalId));
}

/**
 * Does the Codex in this terminal show its input row right now (Dec 15 2026)? Codex sends its first hook only at
 * its first prompt, so a Codex in a folder its trust record does not list, or a restored one, otherwise stayed
 * "startup unconfirmed" and its Chat and Formatted view refused every message. The rendered screen, not the
 * live tap: a restore's Codex has long gone quiet by its timeout.
 */
async function codexReadyOnScreen(terminalId: string, command: string): Promise<boolean> {
  if (!CODEX_COMMAND_RE.test(command) || !isAgentProcessName(getForegroundProcess(terminalId))) return false;
  const rows = await readTerminalScreenCells(terminalId);
  return rows !== null && codexInputOnScreen(rows.map((row) => row.map((cell) => cell.ch).join('')));
}

function codexAtItsInput(terminalId: string, command: string, localFolder: string | null): boolean {
  return CODEX_COMMAND_RE.test(command)
    && localFolder !== null
    // The foreground before the record: with no live terminal (every test) the file is never read.
    && isAgentProcessName(getForegroundProcess(terminalId))
    && codexTrust.trusts(localFolder);
}

export function linkTerminalToSession(sessionId: string, terminalId: string): Session | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  session.terminalId = terminalId;
  invalidateSessionsCache();
  return { ...session };
}

export function updateQueueCount(sessionId: string, count: number): Session | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  session.queueCount = count || 0;
  invalidateSessionsCache();
  return { ...session };
}

/**
 * Saves an ending no hook reports: a closed Codex, an agent stopped by force, one that died by itself. History said
 * "Waiting" for it until AASC restarted (Jan 2 2027). A card from the process scan never had a history row.
 */
function saveEnded(session: Session): void {
  if (!session.sessionId.startsWith('external-')) dbUpsertSession(session);
}

export function killSession(sessionId: string): Session | null {
  const resolvedId = resolveSessionId(sessionId);
  const session = resolvedId ? sessions.get(resolvedId) : null;
  if (!session) return null;
  invalidateSessionsCache();
  // #20: Close PTY before unlinking to prevent orphan processes
  if (session.terminalId) {
    closeTerminal(session.terminalId);
  }
  // The ops shell ("Commands Terminal") is part of the session, so an explicit
  // kill must take it down too. Leaving it running orphaned a live PTY per
  // killed session, which silently consumed the terminal budget until new
  // sessions were refused.
  if (session.opsTerminalId) {
    closeTerminal(session.opsTerminalId);
    session.opsTerminalId = null;
  }
  session.status = SESSION_STATUS.ENDED;
  session.animationState = ANIMATION_STATE.DEATH;
  session.archived = 1;
  session.pendingRequest = null;
  session.terminalQuestion = null;
  session.terminalNote = null;
  session.lastActivityAt = Date.now();
  session.endedAt = Date.now();
  // No hook will ever close its subagents now.
  session.subagents = endAllRuns(session.subagents ?? [], Date.now());
  // Release or transfer the PID claim. Codex can have several independent
  // thread cards on one live host PID; when one managed PTY is closed in
  // isolation, preserve that PID mapping on a live sibling rather than leaving
  // it pointed at the ended card or deleting it outright.
  if (session.cachedPid) {
    const cachedPid = session.cachedPid;
    const replacement = [...sessions.values()].find((candidate) => (
      candidate.sessionId !== session.sessionId
      && candidate.status !== SESSION_STATUS.ENDED
      && candidate.cachedPid === cachedPid
    ));
    if (replacement) pidToSession.set(cachedPid, replacement.sessionId);
    else pidToSession.delete(cachedPid);
    session.cachedPid = null;
  }
  if (session.source === 'ssh') {
    session.isHistorical = true;
    session.lastTerminalId = session.terminalId;
    session.terminalId = null;
  }
  saveEnded(session);
  // Intentionally keep ENDED sessions in memory — the KILL action should leave
  // the card visible as ENDED and allow it to persist across page refreshes via
  // the WebSocket session_update broadcast in apiRouter. Removing them here
  // caused the cards to vanish on reload (no broadcast = no IndexedDB update).
  return { ...session };
}

export function deleteSessionFromMemory(sessionId: string): boolean {
  const resolvedId = resolveSessionId(sessionId);
  if (!resolvedId) return false;
  const session = sessions.get(resolvedId);
  if (!session) return false;
  // Release PID cache
  if (session.cachedPid) {
    pidToSession.delete(session.cachedPid);
  }
  // Clean up any alias pointing to this session
  const aliasesToDelete = [...sessionAliases.keys()]
    .filter((alias) => resolveSessionId(alias) === resolvedId);
  for (const alias of aliasesToDelete) sessionAliases.delete(alias);
  // Team cleanup
  handleTeamMemberEnd(resolvedId, sessions);
  forgetSubagentSession(resolvedId);
  // Forget the control baton — otherwise a killed session's id keeps an entry
  // that would silently pre-assign control if the id were ever reused.
  dropControl(resolvedId);
  sessions.delete(resolvedId);
  invalidateSessionsCache();
  // A killed or closed card's output saved at the last quit must not outlive it (scrollbackStore.ts).
  scrollbackStore.forget(resolvedId);
  return true;
}

export interface SavedTerminalOutput {
  /**
   * Stable key: sessionTitle + '\0' + workingDir. Deliberately NOT unique — it
   * is the only identity that survives an export → import round-trip (session
   * ids are reminted), so it stays the fallback match. Callers MUST treat
   * same-key entries as a LIST and consume each at most once; two sessions
   * sharing a title in one workDir is the DEFAULT case, not an edge case
   * (an unnamed session's title is `${host}:${workDir}` — see :1019).
   */
  key: string;
  /**
   * The live session this buffer actually came from. When restoring a snapshot
   * that was saved from these same sessions (the auto-save → restart path),
   * this matches the snapshot's `originalSessionId` exactly and lets the client
   * hand each buffer back to its true owner instead of guessing by `key`.
   * Absent/mismatched for a foreign or older snapshot — then `key` decides.
   */
  sessionId: string;
  /** Base64-encoded terminal output ring buffer */
  data: string;
}

/**
 * Kill and remove ALL sessions from memory.
 * Used during workspace import to clear the slate before loading a new snapshot.
 * Captures terminal output buffers before killing so they can be replayed in new sessions.
 * Returns the number of sessions removed and saved output buffers.
 */
export function clearAllSessions(): { removed: number; savedOutputs: SavedTerminalOutput[] } {
  const ids = [...sessions.keys()];
  let removed = 0;
  const savedOutputs: SavedTerminalOutput[] = [];

  for (const id of ids) {
    const session = sessions.get(id);
    if (!session) continue;

    // Capture terminal output buffer BEFORE killing the terminal. After a server restart a session
    // has no terminal yet: its output is the ring saved at the last quit (scrollbackStore.ts, Nov 25 2026).
    {
      const live = session.terminalId ? getTerminalOutputBuffer(session.terminalId) : null;
      // Always consumed: a live ring is newer than the file, and a file must never be handed out twice.
      const saved = scrollbackStore.take(session.sessionId);
      const buf = live ?? saved?.toString('base64') ?? null;
      if (buf) {
        // Key by the RAW sshConfig.workingDir, not the resolved projectPath:
        // the client's workspace snapshot carries cfg.workingDir verbatim
        // (e.g. '~') and looks the scrollback up by `title\0cfg.workingDir`.
        // Keying by the tilde-expanded projectPath ('/Users/x') here meant the
        // lookup never matched for '~' / relative paths, silently dropping the
        // restored scrollback. Fall back to projectPath only when there is no
        // sshConfig (shouldn't happen for SSH sessions, but stays safe).
        const workDir = session.sshConfig?.workingDir || session.projectPath || '';
        const key = (session.title || '') + '\0' + workDir;
        // Carry the owning session id alongside the key. `key` alone is not
        // unique, and the client used to fold these into a last-wins Map and
        // then hand the survivor to EVERY same-key session — injecting one
        // session's scrollback into another's fresh PTY.
        savedOutputs.push({ key, sessionId: session.sessionId, data: buf });
      }
      if (session.terminalId) closeTerminal(session.terminalId);
    }
    if (session.opsTerminalId) {
      closeTerminal(session.opsTerminalId);
    }
    // Release PID cache
    if (session.cachedPid) {
      pidToSession.delete(session.cachedPid);
    }
    forgetSubagentSession(id);
    dropControl(id);
    sessions.delete(id);
    removed++;
  }
  // Clear all aliases
  sessionAliases.clear();
  invalidateSessionsCache();
  return { removed, savedOutputs };
}

export function setSessionTitle(sessionId: string, title: string): Session | null {
  const session = sessions.get(sessionId);
  if (session) { session.title = title; invalidateSessionsCache(); dbUpdateTitle(sessionId, title); }
  return session ? { ...session } : null;
}


export function setSummary(sessionId: string, summary: string): Session | null {
  const session = sessions.get(sessionId);
  if (session) { session.summary = summary; invalidateSessionsCache(); dbUpdateSummary(sessionId, summary); }
  return session ? { ...session } : null;
}

/**
 * Set the user's progress remark. Mirrors {@link setSummary}: mutate in memory
 * (so a subsequent hook upsert re-writes the same value instead of blanking the
 * column) and write the column directly. An empty string clears the remark.
 */
/**
 * A central opened the session in `childTerminalId` (server/mcp/sessionFamily.ts): stamp who did, once. The AGENTS
 * tab draws it as the session's parent. In place, like every setter here.
 */
export function setSessionOpenedBy(childTerminalId: string, opener: OpenerRef, at: number, via: SessionFamilyVia = 'worker'): Session | null {
  const child = getSessionByTerminalId(childTerminalId);
  if (!child) return null;
  const parentId = opener.terminalId ? getSessionIdByTerminalId(opener.terminalId) : null;
  const centralId = opener.kind === 'self' ? null : opener.centralId;
  if (parentId === null && centralId === null) return null;
  const session = sessions.get(child.sessionId);
  return session ? recordSessionParent(session, { sessionId: parentId, centralId, at, via }) : null;
}
installSessionFamilySink((terminalId, opener, at, via) => void setSessionOpenedBy(terminalId, opener, at, via));

/**
 * Who created this session (server/sessionFamily.ts): set once on the live card (in place, like every setter here),
 * kept in SQLite and broadcast. A card never names itself; one that has a link keeps it.
 */
export function recordSessionParent(session: Session, link: SessionOpenedBy): Session | null {
  if (session.openedBy || link.sessionId === session.sessionId) return null;
  if (familyWouldLoop(session.sessionId, link.sessionId, (id) => sessions.get(id)?.openedBy?.sessionId)) return null;
  session.openedBy = link;
  recordFamilyLink(session.sessionId, link);
  // Through the shared path, so a queued hook update taken before this can't undo it.
  void broadcastSessionUpdate(session);
  return { ...session };
}

/** A session got a new id: every live card that names it as its parent follows (the table moves in db.ts). */
function repointFamily(oldId: string, newId: string): void {
  for (const s of sessions.values()) {
    if (s.openedBy?.sessionId !== oldId) continue;
    s.openedBy = { ...s.openedBy, sessionId: newId };
    void broadcastSessionUpdate(s);
  }
}

/** A card back from a restore or a re-key takes its link from the table (by its own id, then its conversation's). */
function hydrateFamily(session: Session): void {
  if (session.openedBy) return;
  const link = familyLinkOf([session.sessionId, session.launchResumeId]);
  if (link !== null && link.sessionId !== session.sessionId) session.openedBy = link;
}

export function setSessionRemark(sessionId: string, remark: string): Session | null {
  // By any id the card had: a central still holds the one it was opened under.
  const session = sessions.get(resolveSessionId(sessionId) ?? sessionId);
  if (!session) return null;
  session.remark = remark;
  invalidateSessionsCache();
  dbUpdateRemark(session.sessionId, remark);
  return { ...session };
}

/**
 * Mark a session asleep (server/sessionSleep.ts): its terminal was closed to free memory, the card stays.
 * The card reads as ended (nothing runs, nothing may be sent) until a resume wakes it.
 */
export function setSessionAsleep(sessionId: string, at: number): Session | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  session.asleepAt = at;
  session.status = SESSION_STATUS.ENDED as Session['status'];
  session.animationState = ANIMATION_STATE.IDLE;
  session.endedAt = at;
  session.pendingRequest = null;
  session.terminalQuestion = null;
  session.terminalNote = null;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
  return session;
}

export function setSessionPinned(sessionId: string, pinned: boolean): void {
  const session = sessions.get(resolveSessionId(sessionId) ?? sessionId);
  if (!session) return;
  // A new pin goes to the bottom of PINNED; unpinning gives up the place (server/pinOrder.ts).
  if (pinned && !session.pinned) session.pinOrder = nextPinOrder(sessions.values());
  if (!pinned) delete session.pinOrder;
  session.pinned = pinned;
  invalidateSessionsCache();
}

/**
 * The peek's AI Summary (Nov 18 2026, server/sessionRecap.ts): kept on the session in memory and
 * sent to every device that may see it. Never written to SQLite.
 */
export function setSessionRecap(sessionId: string, recap: NonNullable<Session['recap']>): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.recap = recap;
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/**
 * The PINNED frame's order after a drag (Nov 18 2026): `ids` first in that order, every other
 * pinned session after them, renumbered 1..N. Broadcasts each card whose place changed and
 * returns how many did.
 */
export function setPinnedOrder(ids: readonly string[], visible?: (id: string) => boolean): number {
  const pinned = [...sessions.values()].filter((s) => s.pinned && s.status !== 'ended');
  // A remote device lists only the pins it can see: the others keep their slots.
  const plan = planPinnedOrder(pinned, visible ? placeVisiblePins(pinned, ids, visible) : ids);
  let changed = 0;
  for (const s of pinned) {
    const order = plan.get(s.sessionId);
    if (order === undefined || s.pinOrder === order) continue;
    s.pinOrder = order;
    changed += 1;
    void broadcastSessionUpdate(s);
  }
  if (changed > 0) invalidateSessionsCache();
  return changed;
}

/**
 * Opt a session in or out of being visible to remote (non-loopback) devices.
 *
 * Only ever called from a localhost-only route: a remote device must not be
 * able to unhide itself, or the gate is decorative.
 */
export function setSessionRemoteVisible(sessionId: string, remoteVisible: boolean): void {
  const session = sessions.get(sessionId);
  if (session) { session.remoteVisible = remoteVisible; invalidateSessionsCache(); }
}

/** Mark a session Private from every team (Dec 19 2026, plan Part E); false when there is no such session. */
export function setSessionGroupPrivate(sessionId: string, value: boolean): boolean {
  const session = sessions.get(sessionId);
  if (!session) return false;
  sessions.set(sessionId, { ...session, groupPrivate: value });
  invalidateSessionsCache();
  return true;
}

/** Turn the select-to-explain AI popup on/off for one session. Absent means
 *  enabled — see isAiPopupEnabled() — so this only ever writes an explicit
 *  boolean. */
export function setSessionAiPopupEnabled(sessionId: string, aiPopupEnabled: boolean): void {
  const session = sessions.get(sessionId);
  if (session) { session.aiPopupEnabled = aiPopupEnabled; invalidateSessionsCache(); }
}

/**
 * Mark a session Automation (lite hooks) or clear the mark (server/sessionHookLevel.ts). In place like every
 * setter here, and told to every window at once. The agent running now keeps the level it was launched with:
 * the mark reaches it at its next launch. Follows a re-keyed id; returns a copy of the card, or null.
 */
export function setSessionHookLevel(sessionId: string, hookLevel: SessionHookLevel | null): Session | null {
  const id = resolveSessionId(sessionId);
  const session = id === null ? undefined : sessions.get(id);
  if (id === null || !session) return null;
  if (hookLevel === 'lite') session.hookLevel = 'lite';
  else delete session.hookLevel;
  invalidateSessionsCache();
  dropPendingSessionUpdates(session.sessionId);
  void broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
  return { ...session };
}

/**
 * A session's own alert level on the card, and the older switches as its mirror (Silent is `muted`, Loud and Urgent
 * are `alerted`), so a Client edition or an older phone build reads the same thing. Null clears it: the session follows
 * its room's level, else the default (src/lib/attention.ts). In place, like every setter here.
 */
function applyAlertLevel(session: Session, level: AlertLevel | null): void {
  const flags = legacyFlags(level);
  if (level) session.alertLevel = level;
  else delete session.alertLevel;
  if (flags.muted) session.muted = true;
  else delete session.muted;
  if (flags.alerted) session.alerted = true;
  else delete session.alerted;
}

/**
 * Set a session's own alert level, or with null let it follow its room and the default (server/alertLevelRouter.ts,
 * which also maps the older Mute and Alert routes onto it). Every window is told with a `session_update`, and one
 * waiting in the 20 ms batch is dropped (the new card holds everything it did). Follows a re-keyed id. Returns the
 * card as it now is, or null when there is none.
 */
export function setSessionAlertLevel(sessionId: string, level: AlertLevel | null): Session | null {
  const id = resolveSessionId(sessionId);
  const session = id === null ? undefined : sessions.get(id);
  if (id === null || !session) return null;
  applyAlertLevel(session, level);
  invalidateSessionsCache();
  dropPendingSessionUpdates(session.sessionId);
  void broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
  return { ...session };
}

/**
 * Let the session's card shake, glow and send its robot out as its alert level says, or keep it still at any level
 * (Dec 29 2026, src/lib/cardEffect.ts). Absent means on, so switching it on removes the flag. Broadcast and re-key as
 * `setSessionAlertLevel`.
 */
export function setSessionCardEffect(sessionId: string, on: boolean): Session | null {
  const id = resolveSessionId(sessionId);
  const session = id === null ? undefined : sessions.get(id);
  if (id === null || !session) return null;
  if (on) delete session.cardEffectOff;
  else session.cardEffectOff = true;
  invalidateSessionsCache();
  dropPendingSessionUpdates(session.sessionId);
  void broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
  return { ...session };
}

/**
 * The person's hands-off switch (server/mcp/policy.ts refuses to steer such a session, HANDS_OFF): a central
 * may read the session but never type into it, hand it a task or queue work for it. The stored card is edited in
 * place, like every setter here (Ruling 61: the Stop's transcript check and turnGeneration hold the object), the
 * caller gets a copy, and every window is told with a `session_update`. Absent means a central may steer it, so
 * switching it off removes the flag rather than writing `false`.
 *
 * Only ever called from the localhost-only route that is never open to a central's own calls
 * (server/mcp/http.ts): a flag a central could lift would be decoration. Follows a re-keyed id. Returns the
 * card as it now is, or null when there is none.
 *
 * The broadcast goes out at once, so an older copy of the card must not follow it: one waiting in the 20 ms batch
 * is dropped here (the new card holds everything it did); one held in hookProcessor's 250 ms throttle is brought
 * up to date by the caller (server/mcp/handsOffSetter.ts), as that module imports this one.
 */
export function setSessionHandsOff(sessionId: string, on: boolean): Session | null {
  const id = resolveSessionId(sessionId);
  const session = id === null ? undefined : sessions.get(id);
  if (id === null || !session) return null;
  // In place, like every setter here: the transcript check after a Stop and turnGeneration hold this object, and a
  // swapped-in copy would leave them writing the Esc hold onto a card nobody reads.
  if (on) session.handsOff = true;
  else delete session.handsOff;
  noteSessionHandsOff(session, on);
  invalidateSessionsCache();
  dropPendingSessionUpdates(session.sessionId);
  void broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
  return { ...session };
}

export function setSessionAccentColor(sessionId: string, color: string): void {
  const session = sessions.get(sessionId);
  if (session) { session.accentColor = color; invalidateSessionsCache(); }
}

export function setSessionCharacterModel(sessionId: string, model: string): Session | null {
  const session = sessions.get(sessionId);
  if (session) { session.characterModel = model; invalidateSessionsCache(); }
  return session ? { ...session } : null;
}

export function archiveSession(sessionId: string, archived: boolean | number): Session | null {
  const resolvedId = resolveSessionId(sessionId);
  const session = resolvedId ? sessions.get(resolvedId) : null;
  if (session) { session.archived = archived ? 1 : 0; invalidateSessionsCache(); dbUpdateArchived(resolvedId!, archived); }
  return session ? { ...session } : null;
}

/**
 * Resume a disconnected SSH session — sends claude --resume with --continue fallback.
 */
export function resumeSession(sessionId: string): { error: string } | { ok: true; terminalId: string; session: Session } {
  const session = sessions.get(sessionId);
  if (!session) return { error: 'Session not found' };
  if (!session.lastTerminalId) return { error: 'No terminal associated with this session' };

  // Archive current session data into previousSessions array
  if (!session.previousSessions) session.previousSessions = [];
  session.previousSessions.push(toArchivedSession(session));
  // Cap to prevent unbounded growth
  if (session.previousSessions.length > 5) session.previousSessions.shift();

  // #38: Clear stale PID cache before resume to prevent mismatched PID references
  if (session.cachedPid) {
    pidToSession.delete(session.cachedPid);
    session.cachedPid = null;
  }

  // Register pending resume
  pendingResume.set(session.lastTerminalId, {
    oldSessionId: sessionId,
    timestamp: Date.now(),
  });

  // Restore terminal link and transition to connecting
  session.terminalId = session.lastTerminalId;
  session.status = SESSION_STATUS.CONNECTING as Session['status'];
  session.animationState = ANIMATION_STATE.WALKING;
  session.emote = EMOTE.WAVE;
  session.isHistorical = false;
  session.lastActivityAt = Date.now();
  invalidateSessionsCache();

  session.events.push({
    type: 'ResumeRequested',
    timestamp: Date.now(),
    detail: 'Resume requested by user',
  });

  log.info('session', `RESUME: session ${sessionId?.slice(0,8)} → connecting (terminal=${session.lastTerminalId?.slice(0,8)})`);
  watchReconnectedAgent(sessionId, session.lastTerminalId, launchCommandOf(session));

  return { ok: true, terminalId: session.lastTerminalId, session: { ...session } };
}

/** Would a relaunch of this card fold it with a twin first (`healSplitCard`)? */
export function hasSplitTwin(sessionId: string): boolean {
  const card = sessions.get(sessionId);
  return card !== undefined && findSplitTwin(card, sessions) !== null;
}

/**
 * Fold a split pair into one card before a relaunch, and return the id to relaunch.
 * A card whose first hook was lost stays keyed by its terminal id while a twin under the real
 * session id takes the hooks (sessionMatcher `findSplitTwin`). Relaunched alone, the card starts a
 * fresh CLI: its launch line never knew the thread. Folded, Resume and Reconnect go back to the
 * thread (`codex resume <id>`), and the card keeps its title, room and queue (`replacesId`).
 * Returns `sessionId` unchanged when there is no pair.
 */
export function healSplitCard(sessionId: string): string {
  const card = sessions.get(sessionId);
  if (!card) return sessionId;
  const twin = findSplitTwin(card, sessions);
  if (!twin) return sessionId;
  const realId = twin.sessionId;
  const merged = foldSplitPair(card, twin, card.lastTerminalId ?? card.terminalId ?? twin.terminalId ?? null);
  // An update still in the 20 ms batch would bring the card back on clients, or put the twin's bare fields
  // over the merged card, after the update that carries `replacesId`.
  dropPendingSessionUpdates(sessionId);
  dropPendingSessionUpdates(realId);
  sessions.delete(sessionId);
  sessions.set(realId, merged);
  sessionAliases.set(sessionId, realId);
  migrateStored(sessionId, realId);
  repointFamily(sessionId, realId);
  if (!merged.openedBy) merged.openedBy = card.openedBy ?? twin.openedBy;
  if (!merged.openedBy) delete merged.openedBy;
  hydrateFamily(merged);
  migrateControl(sessionId, realId);
  invalidateSessionsCache();
  broadcastAsync({ type: WS_TYPES.SESSION_UPDATE, session: { ...merged } }).catch(() => { /* the relaunch broadcasts again */ });
  delete merged.replacesId;
  log.info('session', `REJOINED split card before relaunch: ${sessionId} + ${realId.slice(0, 8)} -> one card ${realId.slice(0, 8)}`);
  return realId;
}

/**
 * Reconnect an ended SSH session to a newly created terminal.
 * Used when the original terminal died (server restart) and a new one was created.
 * Updates the REAL session in the Map and registers pendingResume for hook matching.
 */
export function reconnectSessionTerminal(
  sessionId: string,
  newTerminalId: string,
  options: {
    archivePrevious?: boolean;
    /** The line about to be typed, when it may not start the card's stored agent (Switch agent). */
    launchLine?: string;
  } = {},
): { error: string } | { ok: true; session: Session } {
  const session = sessions.get(sessionId);
  if (!session) return { error: 'Session not found' };

  // Archive current session data (same as resumeSession). A restart skips it: `--resume` keeps the same
  // session id and prompt history, so the archive would only repeat the live prompts (and, from the second
  // restart on, put two "previous sessions" with one id into the conversation view).
  if (options.archivePrevious !== false) {
    if (!session.previousSessions) session.previousSessions = [];
    session.previousSessions.push(toArchivedSession(session));
    if (session.previousSessions.length > 5) session.previousSessions.shift();
  }

  // Plain shells never emit agent hooks. Registering them as pending resumes
  // makes the two-minute hook deadline detach a perfectly healthy terminal.
  const command = options.launchLine || launchCommandOf(session);
  const awaitsHooks = !!session.cliSource || !!inferCliSource(command);
  if (awaitsHooks) {
    pendingResume.set(newTerminalId, {
      oldSessionId: sessionId,
      timestamp: Date.now(),
    });
  }

  // Update the REAL session (not a copy)
  session.terminalId = newTerminalId;
  session.lastTerminalId = newTerminalId;
  session.status = awaitsHooks ? SESSION_STATUS.CONNECTING : SESSION_STATUS.IDLE;
  session.animationState = awaitsHooks ? ANIMATION_STATE.WALKING : ANIMATION_STATE.IDLE;
  session.emote = awaitsHooks ? EMOTE.WAVE : null;
  session.isHistorical = false;
  session.endedAt = null;
  delete session.asleepAt;
  session.lastActivityAt = Date.now();
  session.events.push({
    type: 'ResumeNewTerminal',
    timestamp: Date.now(),
    detail: `New terminal ${newTerminalId?.slice(0, 8)} for ${awaitsHooks ? 'agent reconnect' : 'shell reconnect'}`,
  });

  // Who owned it before is on record by its terminal: written now, not at the next hook (Codex's comes with a prompt).
  noteSessionLaunch(session);
  invalidateSessionsCache();
  log.info('session', `RECONNECT: session ${sessionId?.slice(0, 8)} → new terminal ${newTerminalId?.slice(0, 8)}`);
  if (awaitsHooks) watchReconnectedAgent(sessionId, newTerminalId, command);

  // Immediately save snapshot — terminal reconnect is a critical state change
  // that shouldn't wait for the 10s periodic save.
  try { saveSnapshot(); } catch { /* best effort */ }

  return { ok: true, session: { ...session } };
}

/**
 * A central's card relaunched as a plain session (server/mcp/centralLaunch.ts, Ruling 16) is no central any
 * more: the card is replaced by a copy without its marker, so the next broadcast, snapshot and relaunch see a
 * plain session. Call it once the new terminal is the card's own (right before `reconnectSessionTerminal`),
 * so a relaunch that fails before then leaves the card as it was. Returns the card, or null when there is none.
 */
export function clearSessionCentral(sessionId: string): Session | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (!session.central) return { ...session };
  const { central: _dropped, ...plain } = session;
  void _dropped;
  sessions.set(sessionId, plain);
  invalidateSessionsCache();
  return { ...plain };
}

/**
 * Close the shell a dead agent left, once its card runs in another terminal: no card shows it any more, and it would
 * count against the terminal limit for good. Never one that still runs something, or that a card uses, and never a
 * remote host's (the caller checks): its shell here is the `ssh` client, which has no children whatever runs there.
 */
async function closeLeftShell(terminalId: string): Promise<void> {
  const shell = getTerminalShellPids().find((t) => t.terminalId === terminalId);
  if (!shell || isTmuxBackedTerminal(terminalId) || !(await hasNoChildren(shell.pid))) return;
  if ([...sessions.values()].some((s) => s.terminalId === terminalId || s.opsTerminalId === terminalId)) return;
  log.info('session', `Closed the shell a dead agent left: ${terminalId}`);
  closeTerminal(terminalId);
}

/**
 * A running session made a central (server/mcp/promote.ts): the marker on its card. Like `clearSessionCentral`, call it
 * once the terminal that holds the central's token is about to be the card's own, so a relaunch that fails before then
 * leaves a plain card. The marker holds no token.
 */
export function setSessionCentral(sessionId: string, marker: SessionCentralMarker): Session | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  const updated = { ...session, central: { ...marker } };
  sessions.set(sessionId, updated);
  invalidateSessionsCache();
  return { ...updated };
}

/** A global central's name on its card, when a relaunch gave it one (from before names) or a number after it. */
export function setSessionCentralName(sessionId: string, name: string): Session | null {
  const session = sessions.get(sessionId);
  if (!session?.central || session.central.name === name) return null;
  const named = { ...session, central: { ...session.central, name } };
  sessions.set(sessionId, named);
  invalidateSessionsCache();
  return { ...named };
}

/**
 * Link a new ops terminal to an existing session.
 * Used when the old ops terminal exited and the user wants a fresh shell.
 */
export function reconnectOpsTerminal(sessionId: string, newOpsTerminalId: string): { error: string } | { ok: true; session: Session } {
  const session = sessions.get(sessionId);
  if (!session) return { error: 'Session not found' };

  session.opsTerminalId = newOpsTerminalId;
  session.hadOpsTerminal = true;
  invalidateSessionsCache();

  log.info('session', `OPS RECONNECT: session ${sessionId?.slice(0, 8)} → ops terminal ${newOpsTerminalId?.slice(0, 8)}`);
  return { ok: true, session: { ...session } };
}

export function detectSessionSource(sessionId: string): string {
  const resolvedId = resolveSessionId(sessionId);
  const session = resolvedId ? sessions.get(resolvedId) : null;
  if (!session) return 'unknown';
  return session.source || 'ssh';
}

/**
 * Create a thin card for an external Claude session discovered by scanning the OS
 * (processMonitor Mechanism B) — a live `claude` process that fires no hooks
 * (started before hooks were installed). Keyed by `external-<pid>` so a later hook
 * for the same PID re-keys it in place via sessionMatcher Priority 1.5 (cached-PID
 * match). No terminal, no transcript — just live status + name + cwd. The existing
 * liveness loop auto-ends it when the process dies (it has a cachedPid, no terminal).
 */
/**
 * Drop a session card and tell every browser to remove it.
 * Only ever called on cards proven to carry no unique information (see callers).
 */
function dropDuplicateCard(id: string, reason: string): void {
  const session = sessions.get(id);
  if (!session) return;
  if (session.cachedPid && pidToSession.get(session.cachedPid) === id) {
    pidToSession.delete(session.cachedPid);
  }
  sessions.delete(id);
  invalidateSessionsCache();
  void broadcastAsync({ type: WS_TYPES.SESSION_REMOVED, sessionId: id });
  log.info('session', `RECONCILE: dropped duplicate card ${id} — ${reason}`);
}

/**
 * A live agent pid was proven (via ppid → PTY) to belong to `terminalId`.
 * Bind it to that terminal's session and clear any discovered card that had
 * already claimed the same process.
 *
 * Binding is safe here precisely because terminal → session is 1:1. The same
 * cannot be done from a cwd match: five sessions share `agent-manager/` on this
 * machine alone, so cwd may only ever SUPPRESS card creation, never bind a pid.
 */
function reconcileOwnedPid(pid: number, terminalId: string): void {
  // Any discovered card that already grabbed this process is a duplicate of the
  // terminal's own card. It holds no transcript, no prompts and no PTY, and is
  // re-created within one scan interval if it turns out to be genuinely external.
  const staleId = `external-${pid}`;
  if (sessions.has(staleId)) {
    dropDuplicateCard(staleId, `pid ${pid} is owned by dashboard terminal ${terminalId}`);
  }

  const owner = sessions.get(terminalId)
    ?? [...sessions.values()].find((s) => s.terminalId === terminalId);
  if (!owner || owner.status === SESSION_STATUS.ENDED) return;
  if (owner.cachedPid === pid) return;
  if (owner.cachedPid) pidToSession.delete(owner.cachedPid);
  owner.cachedPid = pid;
  pidToSession.set(pid, owner.sessionId);
  invalidateSessionsCache();
  void broadcastSessionUpdate(owner);
  log.info('session', `Bound live pid ${pid} to session ${owner.sessionId?.slice(0, 8)} via its own terminal ${terminalId} (agent started but has not fired a hook yet)`);
}

/**
 * Clear duplicate cards that a previous build already created.
 *
 * The ownership check in `registerDiscoveredSession` stops NEW duplicates and, since
 * the scan no longer treats `external-<pid>` pids as tracked, it also clears existing
 * discovered cards the moment their PTY is identified. What it cannot reach is a
 * discovered card that Priority 1.5 already promoted to a real session id while the
 * terminal's own card was re-keyed separately (see session-matching.md, Priority 4.5)
 * — that leftover no longer carries the `external-` prefix.
 *
 * Rule: drop a card with no terminal, no prompts and no tool calls whose `cachedPid`
 * is registered to a DIFFERENT live session. Requiring `pidToSession` to name another
 * owner is what separates a duplicate from a legitimately terminal-less card.
 */
export function reconcileDiscoveredSessions(): number {
  let dropped = 0;
  for (const [id, s] of [...sessions]) {
    if (s.status === SESSION_STATUS.ENDED) continue;
    const isEmpty = !s.terminalId
      && (s.promptHistory?.length ?? 0) === 0
      && (s.totalToolCalls ?? 0) === 0
      && (s.toolLog?.length ?? 0) === 0;
    if (!isEmpty || !s.cachedPid) continue;
    const pidOwner = pidToSession.get(s.cachedPid);
    if (pidOwner && pidOwner !== id && sessions.has(pidOwner)) {
      dropDuplicateCard(id, `empty card shadowing live session ${pidOwner.slice(0, 8)} on pid ${s.cachedPid}`);
      dropped++;
    }
  }
  return dropped;
}

export function registerDiscoveredSession(proc: DiscoveredProcess): void {
  // ---- Ownership check: is this actually one of OUR agents? -----------------
  // A dashboard-launched agent fires no hook while it sits at a prompt (login,
  // trust dialog, or simply waiting for input), so from the scan's point of view
  // it is indistinguishable from an external session: live pid, real tty, no
  // cachedPid owner. The cwd-based CONNECTING guard below only covers the first
  // ~2 minutes (autoIdleManager flips the placeholder to idle at 120s), after
  // which every such agent got a SECOND card — 12 duplicate pairs observed live
  // on 2026-07-29, e.g. `external-89298 "Verification"` shadowing the
  // `term-…667 "Verification"` card that owned its PTY.
  //
  // ppid → PTY → session is the one EXACT ownership signal (cwd is shared by many
  // sessions and must never be used to bind). If the parent shell is one of our
  // PTYs, this agent is ours: hand the pid to that terminal's session so the card
  // gains liveness info, and create nothing.
  const ownerTerminalId = getTerminalByPtyPid(proc.ppid);
  if (ownerTerminalId) {
    reconcileOwnedPid(proc.pid, ownerTerminalId);
    return;
  }

  // Never duplicate a session already tracked by this PID (hook-bound or a prior pass).
  if (pidToSession.has(proc.pid)) return;
  for (const s of sessions.values()) {
    if (s.cachedPid === proc.pid) return;
  }
  const normalizedCwd = (proc.cwd || '').replace(/\/$/, '');
  // Without a resolvable cwd we can't run the launch-race guard below — a
  // dashboard-launched claude in its pre-hook window would be mislabeled as
  // external — and a cwd-less thin card is near-useless anyway. Skip; the next 20s
  // pass retries once lsof/proc resolves (or a hook binds the PID first).
  if (!normalizedCwd) return;
  // Skip if a dashboard launch is mid-flight for this cwd — a CONNECTING placeholder
  // exists and its own hook will bind the PID shortly; creating a card now would race
  // into a duplicate.
  for (const s of sessions.values()) {
    if (s.status === SESSION_STATUS.CONNECTING && s.projectPath?.replace(/\/$/, '') === normalizedCwd) {
      return;
    }
  }
  const id = `external-${proc.pid}`;
  const existing = sessions.get(id);
  if (existing) {
    // A live card already covers this pid — nothing to do. An ENDED card means the OS
    // reused the pid after the old external process died; replace it so the new
    // session surfaces (ENDED cards linger because sessions are never auto-deleted).
    if (existing.status !== SESSION_STATUS.ENDED) return;
    sessions.delete(id);
  }

  const projectName = normalizedCwd
    ? normalizedCwd.split('/').filter(Boolean).pop() || 'Unknown'
    : 'Unknown';
  const now = Date.now();
  const session: Session = {
    ...(isShareNewSessionsOn() ? { remoteVisible: true } : {}),
    sessionId: id,
    status: SESSION_STATUS.IDLE,
    animationState: ANIMATION_STATE.IDLE,
    emote: null,
    projectName,
    projectPath: proc.cwd || '',
    title: proc.name || projectName,
    source: 'terminal',
    isExternal: true,
    model: proc.model || '',
    startedAt: now,
    lastActivityAt: now,
    endedAt: null,
    currentPrompt: '',
    promptHistory: [],
    toolUsage: {},
    totalToolCalls: 0,
    toolLog: [],
    responseLog: [],
    events: [{
      type: 'SessionDiscovered',
      timestamp: now,
      detail: `External session detected (pid ${proc.pid}${proc.tty ? `, ${proc.tty}` : ''})`,
    }],
    pendingTool: null,
    waitingDetail: null,
    subagentCount: 0,
    archived: 0,
    queueCount: 0,
    terminalId: null,
    cachedPid: proc.pid,
    // The scan only ever surfaces `claude` (isInteractiveClaude). Hookless, the card has no startup
    // command or model to detect the CLI from, so without this it never learns whose plan limits to show.
    cliSource: 'claude',
  };
  attachPlanUsage(session);
  sessions.set(id, session);
  pidToSession.set(proc.pid, id);
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
  log.info('session', `DISCOVERED external session ${id} — cwd=${normalizedCwd || 'none'} tty=${proc.tty || '?'} name="${proc.name || ''}"`);
}

// Wrapper for findClaudeProcess that passes internal state
export function findClaudeProcess(sessionId: string, projectPath: string): number | null {
  return _findClaudeProcess(resolveSessionId(sessionId) ?? sessionId, projectPath, sessions, pidToSession);
}

/**
 * Return SSH sessions that need terminal respawn after a server restart.
 * These are non-ended SSH sessions with sshConfig that have no live terminal.
 */
export function getSessionsForRespawn(): Array<{ sessionId: string; session: Session }> {
  const result: Array<{ sessionId: string; session: Session }> = [];
  for (const [id, session] of sessions) {
    if (
      session.source === 'ssh' &&
      session.sshConfig &&
      session.status !== SESSION_STATUS.ENDED &&
      !session.terminalId
    ) {
      result.push({ sessionId: id, session });
    }
  }
  return result;
}

// ---- #21: Register terminal exit callback to unbind session when PTY dies ----
// Prefer the session that "owns" the dying terminal (sessionId / replacesId match
// the terminalId) over any other session whose terminalId happens to point at it.
// Without this preference, closing a floating fork PTY could iterate sessions
// in insertion order and steal the unlink from the origin session, disconnecting
// its terminal in the UI.
registerTerminalExitCallback((terminalId: string) => {
  forgetTerminalHeard(terminalId);
  let owner: { id: string; session: Session; isOps: boolean } | null = null;
  let fallback: { id: string; session: Session; isOps: boolean } | null = null;
  for (const [id, session] of sessions) {
    if (session.terminalId === terminalId) {
      const owns = session.sessionId === terminalId || session.replacesId === terminalId;
      if (owns) { owner = { id, session, isOps: false }; break; }
      if (!fallback) fallback = { id, session, isOps: false };
    } else if (session.opsTerminalId === terminalId) {
      if (!fallback) fallback = { id, session, isOps: true };
    }
  }
  const target = owner ?? fallback;
  if (!target) return;
  if (target.isOps) {
    target.session.opsTerminalId = null;
    log.info('session', `Ops terminal ${terminalId} exited — unlinked from session ${target.id.slice(0, 8)}`);
  } else {
    target.session.lastTerminalId = terminalId;
    target.session.terminalId = null;
    // Nothing is asking any more; a reconnect gets a fresh shell that must not take an answer.
    target.session.pendingRequest = null;
    dropTerminalQuestion(target.session);
    target.session.terminalNote = null;
    log.info('session', `Terminal ${terminalId} exited — unlinked from session ${target.id.slice(0, 8)}`);
  }
  invalidateSessionsCache();
});

// A terminal printed a transient-failure banner. Attach it to whichever session
// owns that terminal and broadcast, so the renderer's auto-resume watchdog can
// decide what to do. Detection is edge-triggered upstream, so this runs once per
// banner, not once per chunk.
//
// Deliberately does NOT touch `session.status`: the turn really has ended, and
// re-labelling it would confuse the queue's own gates. The interruption is a
// separate, additive fact about WHY it ended.
let codexStartupRetry: CodexStartupRetry | null = null;
/** Wired by server/index.ts, which can reach the Restart path (apiRouter.ts) without an import cycle. */
export function setCodexStartupRetry(retry: CodexStartupRetry | null): void {
  codexStartupRetry = retry;
}

/** Show on the card that its Codex failed to start and was not (or no longer) relaunched. */
export function markSessionStartupFailed(sessionId: string, line: string, retried: boolean): void {
  const session = sessions.get(resolveSessionId(sessionId) ?? sessionId);
  if (!session || session.status === SESSION_STATUS.ENDED) return;
  session.startupError = { line, retried, at: Date.now() };
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

registerTerminalFaultCallback((terminalId: string, fault) => {
  for (const [id, session] of sessions) {
    // Ops shells are bare login shells — they never run an agent turn.
    if (session.terminalId !== terminalId) continue;
    if (session.status === SESSION_STATUS.ENDED) continue;
    if (fault.kind === 'startup_failed') {
      // A Codex that has not started a turn (Dec 11 2026): relaunched once (codexStartupRetry.ts). The same
      // words in a working session are its turn's business, not a start-up failure.
      const starting = session.status === SESSION_STATUS.IDLE || session.status === SESSION_STATUS.CONNECTING;
      if (!starting || !isCodexSession(session) || !codexStartupRetry) return;
      const outcome = codexStartupRetry.onFailure(id, fault.line);
      log.info('session', `CODEX START FAILED on ${id.slice(0, 8)} (${outcome}): ${fault.line.slice(0, 80)}`);
      return;
    }
    session.interruption = {
      kind: fault.kind,
      line: fault.line,
      detectedAt: Date.now(),
    };
    log.info('session', `INTERRUPTION ${fault.kind} on ${id.slice(0, 8)}: ${fault.line.slice(0, 80)}`);
    invalidateSessionsCache();
    void broadcastSessionUpdate(session);
    return;
  }
});

// ---- Claude Code updated itself (updateBannerDetector.ts) -------------------
// The running CLI keeps the old binary until it is restarted; cliUpdateRestart.ts restarts the card
// once it is safe. Marked here, restarted by its sweep.
registerTerminalUpdateBannerCallback((terminalId: string) => {
  for (const [id, session] of sessions) {
    if (session.terminalId !== terminalId) continue;
    if (session.status === SESSION_STATUS.ENDED) continue;
    markUpdatePending(id, terminalId);
    log.info('session', `CLI update installed on ${id.slice(0, 8)}: restart pending`);
    return;
  }
});

// ---- /btw side answers (btwCapture.ts) -------------------------------------
// Claude never writes a /btw exchange to the transcript, so the phone Chat gets it from here.
registerTerminalBtwCallback((terminalId: string, answer) => {
  for (const [id, session] of sessions) {
    if (session.terminalId !== terminalId) continue;
    if (session.status === SESSION_STATUS.ENDED) continue;
    session.btwAnswers = withBtwAnswer(session.btwAnswers, answer);
    log.info('session', `BTW answer on ${id.slice(0, 8)}: ${answer.question.slice(0, 60)}`);
    invalidateSessionsCache();
    void broadcastSessionUpdate(session);
    return;
  }
});

// ---- Suggested next prompt (promptSuggestionCapture.ts) ---------------------
// Claude never writes it to the transcript or a hook; the phone Composer and the desktop queue box
// get it from here. Null means someone typed into the terminal, so it no longer stands.
registerTerminalSuggestionCallback((terminalId: string, suggestion) => {
  for (const [id, session] of sessions) {
    if (session.terminalId !== terminalId) continue;
    if (suggestion === null) {
      if (!session.promptSuggestion) return;
      session.promptSuggestion = null;
    } else {
      // Only while the turn it answers is still the last one: a new prompt already moved on.
      if (session.status !== SESSION_STATUS.WAITING && session.status !== SESSION_STATUS.IDLE) return;
      session.promptSuggestion = suggestion;
      log.debug('session', `Prompt suggestion on ${id.slice(0, 8)}: ${suggestion.text.slice(0, 60)}`);
    }
    invalidateSessionsCache();
    void broadcastSessionUpdate(session);
    return;
  }
});

// ---- User cancel (Esc, or a declined tool) --------------------------------
// Neither CLI fires a hook when Esc stops a turn (Claude no Stop, Codex
// nothing), so the card would stay working. Each writes it into its own file
// instead, which the session runtime's watcher reads as it changes: that
// ends the turn (endTurnStoppedByUser). A Stop that does come after a cancel
// would read as a finished turn and let the queue send its next prompt, so
// every Stop of a Claude session is also followed by a read of the tail.

/**
 * The status the main agent reached while a background subagent's dialog held the
 * session in approval: what the session returns to once that dialog closes.
 */
const statusUnderSubagentDialog = new WeakMap<Session, Session['status']>();

/**
 * A background subagent's dialog stays up while the main agent works, stops or takes a
 * prompt (pendingRequests.ts keeps its request through them), so the session stays in
 * approval: otherwise it reads "waiting" and the phone has nothing to answer (Oct 21, seven
 * hours). Runs after the event's own status change, which it records and, while the
 * dialog is open, overrides; when the dialog closes the recorded status comes back.
 */
function holdForSubagentDialog(
  session: Session,
  event: string,
  requestBefore: Session['pendingRequest'],
  statusBefore: Session['status'],
): void {
  if (session.status === SESSION_STATUS.ENDED) return;
  const asking = session.pendingRequest?.agentId ? session.pendingRequest : null;
  if (asking) {
    if (asking !== requestBefore && statusBefore !== SESSION_STATUS.APPROVAL) {
      statusUnderSubagentDialog.set(session, statusBefore);
    }
    if (session.status !== SESSION_STATUS.APPROVAL) {
      statusUnderSubagentDialog.set(session, session.status);
      session.status = SESSION_STATUS.APPROVAL;
      session.approvalSource = 'permission_request';
      session.animationState = ANIMATION_STATE.WAITING;
      session.waitingDetail = session.waitingDetail || `Approve ${asking.tool}`;
    }
    return;
  }
  // The dialog just closed and this event set no status of its own: hand back the main
  // agent's (working when unknown: never a sendable state guessed for a live turn).
  if (requestBefore?.agentId && session.status === SESSION_STATUS.APPROVAL
    && statusBefore === SESSION_STATUS.APPROVAL && event !== EVENT_TYPES.PERMISSION_REQUEST) {
    const under = statusUnderSubagentDialog.get(session) ?? SESSION_STATUS.WORKING;
    session.status = under;
    session.animationState = under === SESSION_STATUS.WORKING ? ANIMATION_STATE.RUNNING
      : under === SESSION_STATUS.IDLE ? ANIMATION_STATE.IDLE : ANIMATION_STATE.WAITING;
    session.waitingDetail = null;
  }
  statusUnderSubagentDialog.delete(session);
}

/**
 * Bumped on UserPromptSubmit and SessionStart. A check scheduled at a Stop
 * applies only if no new turn began since. Keyed by the session object, which
 * survives a re-key.
 */
const turnGeneration = new WeakMap<Session, number>();

/**
 * The id the CLI gives the turn that is running, as its hooks send it: Claude's
 * `prompt_id`, Codex's `turn_id`. Set by UserPromptSubmit, or by the first hook
 * that carries one (a card restored mid-turn); dropped by SessionStart. A stop
 * read off the transcript must name this turn, not the one before it.
 */
const turnIds = new WeakMap<Session, string>();
/** When the running turn's UserPromptSubmit reached the store. */
const turnPromptedAt = new WeakMap<Session, number>();
/** The turn the transcript already ended (`endTurnStoppedByUser`): it is ended once. */
const endedTurns = new WeakMap<Session, string>();
/**
 * The turn each recent main-thread tool call ran under (`tool_use_id` → `prompt_id`), as
 * its PreToolUse / PermissionRequest said. Claude renames a prompt queued behind a slow
 * Stop hook when it runs it, so `turnIds` (from UserPromptSubmit) can be stale; the call's
 * own hook names the turn the transcript will stamp. Capped, newest last.
 */
const callTurns = new WeakMap<Session, Map<string, string>>();
const CALL_TURNS_MAX = 16;

/**
 * OpenCode and Antigravity say what they run in their hooks, with nothing else to read it from. Hook fields come from
 * outside: a name or a level that isn't one is left out.
 */
function noteAgentModelFromHook(session: Session, hookData: HookPayload): void {
  const reading = agentModelReading(hookData);
  if (reading) session.runtime = mergeRuntime(session.runtime, reading) ?? session.runtime;
}

function noteTurnId(session: Session, event: string, hookData: HookPayload): void {
  const id = ('prompt_id' in hookData && typeof hookData.prompt_id === 'string' && hookData.prompt_id)
    || ('turn_id' in hookData && typeof hookData.turn_id === 'string' && hookData.turn_id)
    || null;
  if (event === EVENT_TYPES.SESSION_START) {
    turnIds.delete(session);
    turnPromptedAt.delete(session);
    endedTurns.delete(session);
    callTurns.delete(session);
  } else if (event === EVENT_TYPES.USER_PROMPT_SUBMIT) {
    if (id) turnIds.set(session, id);
    else turnIds.delete(session);
    turnPromptedAt.set(session, Date.now());
    endedTurns.delete(session);
  } else if (id && !turnIds.has(session)) turnIds.set(session, id);
  if (id && (event === EVENT_TYPES.PRE_TOOL_USE || event === EVENT_TYPES.PERMISSION_REQUEST)) noteCallTurn(session, hookData, id);
}

function noteCallTurn(session: Session, hookData: HookPayload, turnId: string): void {
  const toolUseId = 'tool_use_id' in hookData && typeof hookData.tool_use_id === 'string' ? hookData.tool_use_id : '';
  // A subagent's calls run in its own transcript, never under a main-thread marker.
  if (!toolUseId || subagentIdentity(hookData as unknown as Record<string, unknown>)) return;
  const calls = new Map(callTurns.get(session) ?? []);
  calls.delete(toolUseId);
  calls.set(toolUseId, turnId);
  while (calls.size > CALL_TURNS_MAX) calls.delete(calls.keys().next().value as string);
  callTurns.set(session, calls);
}

/**
 * When to read the transcript after a Stop. The marker is written before the
 * Stop fires; the second read covers a slow write. Both land inside the
 * queue's STATUS_SETTLE_MS (800 ms), so the hold arrives before the queue acts.
 */
const INTERRUPT_CHECK_DELAYS_MS = [150, 600] as const;

function scheduleInterruptCheck(session: Session, transcriptPath: string | undefined, promptId: string | undefined): void {
  // Codex writes a different transcript and never this marker.
  if (!transcriptPath || isCodexSession(session)) return;
  const generation = turnGeneration.get(session) ?? 0;
  const attempt = async (n: number): Promise<void> => {
    const interrupted = await checkTurnInterrupted(transcriptPath, promptId);
    // The user already acted (new prompt, new session), or it ended: moot.
    if ((turnGeneration.get(session) ?? 0) !== generation || session.status === SESSION_STATUS.ENDED) return;
    if (interrupted) {
      confirmUserCancel(session);
      return;
    }
    const next = INTERRUPT_CHECK_DELAYS_MS[n + 1];
    if (next !== undefined) setTimeout(() => { void attempt(n + 1); }, next - INTERRUPT_CHECK_DELAYS_MS[n]).unref?.();
  };
  setTimeout(() => { void attempt(0); }, INTERRUPT_CHECK_DELAYS_MS[0]).unref?.();
}

/** A Stop without the answer: read when the interrupt check does, the answer may land after the hook. */
const PROCEED_CHECK_DELAYS_MS = [150, 600] as const;

/**
 * The P reminder from the transcript, when no hook carried the answer: a resumed session (an app
 * restart rebuilt the card, and the answer it ended on may still be owed) or a Stop without
 * `last_assistant_message`. Reads at each delay until one finds the ask (0 = at once); the last
 * read also clears a kept P the transcript shows answered. Applies only if no new turn began
 * since. Codex writes a different transcript; its Stop always carries the answer (`response`).
 */
function scheduleProceedCheck(session: Session, transcriptPath: string | undefined, delays: readonly number[] = [0]): void {
  if (!transcriptPath || isCodexSession(session)) return;
  const generation = turnGeneration.get(session) ?? 0;
  const set = (at: number | null): void => {
    session.pendingProceedAt = at;
    invalidateSessionsCache();
    void broadcastSessionUpdate(session);
  };
  const attempt = async (n: number): Promise<void> => {
    const lines = await readTranscriptTail(transcriptPath);
    if ((turnGeneration.get(session) ?? 0) !== generation || session.status === SESSION_STATUS.ENDED) return;
    const owed = lines ? lastAnswerAsksForProceed(lines) : null;
    if (owed) {
      if (!session.pendingProceedAt) set(Date.now());
      return;
    }
    const next = delays[n + 1];
    if (next !== undefined) {
      setTimeout(() => { void attempt(n + 1); }, next - delays[n]).unref?.();
    } else if (owed === false && session.pendingProceedAt) {
      set(null);
    }
  };
  if (delays[0] === 0) void attempt(0);
  else setTimeout(() => { void attempt(0); }, delays[0]).unref?.();
}

/**
 * Hold the queue for a turn the user stopped. Also clears `interruption`: a
 * 529 banner from earlier in the turn would otherwise let the auto-resume
 * watchdog "continue" it once the user presses Resume.
 */
function confirmUserCancel(session: Session): void {
  if (session.userCancelledAt) return;
  session.userCancelledAt = Date.now();
  session.interruption = null;
  session.pendingProceedAt = null;
  log.info('session', `USER CANCEL on ${session.sessionId.slice(0, 8)} — prompt queue held until the user acts`);
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
}

/** A turn still running: what an Esc can stop. */
const STOPPABLE_STATUSES: ReadonlySet<string> = new Set([
  SESSION_STATUS.PROMPTING, SESSION_STATUS.WORKING, SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT,
]);

/**
 * The user stopped the running turn (Esc, the phone's Stop, a declined tool) and
 * the CLI only wrote it down (`stoppedTurn`): end the turn as its Stop would,
 * hold the queue as for any cancel, and tell whoever waits on the terminal (an
 * interrupt, a central's task). A stop of another turn is stale, and a turn is
 * ended once: a later read of the same line changes nothing.
 */
/**
 * The marker follows the open dialog's own call, declined, in the turn that call ran under.
 * Claude gives a prompt queued behind a slow Stop hook a new promptId when it runs it, so
 * `turnIds` (its UserPromptSubmit's) misses it; the call's own hook named the right turn.
 * A prompt typed into a busy turn stamps its marker with the NEW prompt's id: no match.
 */
function declinedOpenDialog(session: Session, stopped: StoppedTurn): boolean {
  const toolUseId = session.pendingRequest?.toolUseId;
  if (!toolUseId || !stopped.turnId || !stopped.rejectedToolUseIds?.includes(toolUseId)) return false;
  return callTurns.get(session)?.get(toolUseId) === stopped.turnId;
}

/**
 * The stopped turn is the running prompt under the new id Claude gave it: a prompt submitted while
 * Claude was still busy (its Stop hooks) is queued, and runs under a NEW promptId, so its
 * UserPromptSubmit's id never matches the marker (Dec 8 2026: Stop "did nothing"). Its first entry
 * was written after that submit; an older turn's was written before it.
 */
function renamedRunningTurn(stopped: StoppedTurn, promptedAt: number | undefined): boolean {
  return promptedAt !== undefined && typeof stopped.turnStartedAt === 'number' && stopped.turnStartedAt >= promptedAt;
}

function endTurnStoppedByUser(session: Session, stopped: StoppedTurn): void {
  if (!STOPPABLE_STATUSES.has(session.status)) return;
  const running = turnIds.get(session);
  // Stamped as its prompt arrived: the marker Claude writes for a prompt typed into a busy
  // turn, in whichever order it reached the file.
  const promptedAt = turnPromptedAt.get(session);
  if (running && stopped.turnId && stopped.turnId !== running
    && !declinedOpenDialog(session, stopped) && !renamedRunningTurn(stopped, promptedAt)) return;
  if (stopped.at !== null && promptedAt !== undefined && Math.abs(stopped.at - promptedAt) <= TYPED_PROMPT_MARKER_MS) return;
  // A subagent's open dialog keeps the card in approval, and every later write re-reads the marker.
  const turn = stopped.turnId ?? running ?? '';
  if (endedTurns.get(session) === turn) return;
  endedTurns.set(session, turn);
  const requestBefore = session.pendingRequest ?? null;
  const statusBefore = session.status;
  const now = Date.now();
  clearApprovalTimer(session.sessionId, session);
  session.status = SESSION_STATUS.WAITING;
  session.animationState = ANIMATION_STATE.WAITING;
  session.emote = null;
  session.totalToolCalls = 0;
  session.lastActivityAt = now;
  session.pendingRequest = nextPendingRequest(requestBefore, EVENT_TYPES.STOP, {}, requestCliOf(session.cliSource), now);
  session.compacting = nextCompacting(session.compacting ?? null, EVENT_TYPES.STOP, {}, now);
  session.stopHooksSince = null; // the user ended the turn: no Stop hooks follow an Esc
  holdForSubagentDialog(session, EVENT_TYPES.STOP, requestBefore, statusBefore);
  session.events.push({ type: EVENT_TYPES.STOP, timestamp: now, detail: 'Stopped by you' });
  if (session.events.length > 50) session.events.shift();
  dbUpsertSession(session);
  log.info('session', `STOPPED ${session.sessionId.slice(0, 8)}: the user ended the turn; the CLI sent no hook`);
  if (session.userCancelledAt) {
    invalidateSessionsCache();
    void broadcastSessionUpdate(session);
  } else {
    confirmUserCancel(session);
  }
  emitTerminalHook(EVENT_TYPES.STOP, session);
}

/**
 * The queue's Resume: clear a user cancel so the prompt queue may send again.
 * Returns false when the session is unknown or was not held.
 */
export function resumeQueueAfterCancel(sessionId: string): boolean {
  // Resolve like getSession does: the route checks existence with it, and a
  // card restored from a snapshot can still carry an older id.
  const resolved = resolveSessionId(sessionId);
  const session = resolved ? sessions.get(resolved) : undefined;
  if (!session || !session.userCancelledAt) return false;
  session.userCancelledAt = null;
  log.info('session', `Queue resumed after cancel on ${session.sessionId.slice(0, 8)}`);
  invalidateSessionsCache();
  void broadcastSessionUpdate(session);
  return true;
}

// ---- Terminal restart ("quit and reconnect with the same session") ----------
//
// The route (sessionRestart.ts) stops the agent, opens a fresh PTY and resumes
// the same session in it. The card is never ended and never re-created: it goes
// straight to CONNECTING (so the queue, which only sends into waiting/input/idle,
// holds) and is re-linked to the new terminal by reconnectSessionTerminal.

/** How long a closed terminal's late hooks keep being dropped. Terminal ids are unique per spawn. */
const RESTARTED_TERMINAL_TTL_MS = 2 * 60_000;
/** terminalId -> the card whose agent died there, and when to stop dropping its hooks. */
const restartedAwayTerminals = new Map<string, { sessionId: string; until: number }>();

/**
 * True for an event from a terminal a restart closed, reported under the card
 * that was restarted. The session id matters: a teammate that inherited the
 * terminal id but lives outside the PTY's process tree (a tmux pane) survives a
 * restart and reports under its own session id, which must keep reaching its card.
 */
function isRestartedAwayEvent(terminalId: string | null | undefined, sessionId: string): boolean {
  if (!terminalId) return false;
  const entry = restartedAwayTerminals.get(terminalId);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    restartedAwayTerminals.delete(terminalId);
    return false;
  }
  return (resolveSessionId(sessionId) ?? sessionId) === entry.sessionId;
}

/**
 * Put a live session into "restarting": drop the old terminal's hooks, forget
 * everything about the dying process, and show CONNECTING at once. Does not
 * touch the terminals themselves; that is the caller's job.
 */
export function beginSessionRestart(
  sessionId: string,
): { error: string } | { ok: true; session: Session; oldTerminalId: string } {
  const resolvedId = resolveSessionId(sessionId);
  const session = resolvedId ? sessions.get(resolvedId) : undefined;
  if (!session) return { error: 'Session not found' };
  const oldTerminalId = session.terminalId;
  if (!oldTerminalId) return { error: 'No terminal associated with this session' };

  // Entries are only ever read for hooks of a terminal that is now closed, so an
  // expired one is never looked up again: sweep them here instead.
  const now = Date.now();
  for (const [terminalId, entry] of restartedAwayTerminals) {
    if (now >= entry.until) restartedAwayTerminals.delete(terminalId);
  }
  restartedAwayTerminals.set(oldTerminalId, { sessionId: session.sessionId, until: now + RESTARTED_TERMINAL_TTL_MS });

  // The old agent's pid and everything it was in the middle of: none of it survives a restart.
  if (session.cachedPid) {
    pidToSession.delete(session.cachedPid);
    session.cachedPid = null;
  }
  clearApprovalTimer(session.sessionId, session);
  session.pendingTool = null;
  session.waitingDetail = null;
  session.pendingRequest = null;
  session.terminalQuestion = null;
  session.terminalNote = null;
  session.interruption = null;
  session.startupError = null;
  session.userCancelledAt = null;
  session.subagentCount = 0;
  session.backgroundTaskCount = 0;
  session.backgroundTasks = null;
  if (session.subagents?.length) session.subagents = endAllRuns(session.subagents, Date.now());

  session.status = SESSION_STATUS.CONNECTING as Session['status'];
  session.animationState = ANIMATION_STATE.WALKING;
  session.emote = EMOTE.WAVE;
  session.lastActivityAt = Date.now();
  session.events.push({
    type: 'RestartRequested',
    timestamp: Date.now(),
    detail: 'Restart requested by user',
  });
  if (session.events.length > 50) session.events.shift();
  invalidateSessionsCache();
  log.info('session', `RESTART: session ${session.sessionId.slice(0, 8)} terminal ${oldTerminalId.slice(0, 8)} closing`);
  return { ok: true, session: { ...session }, oldTerminalId };
}

/**
 * A restart that could not finish: leave an ENDED card with its last terminal
 * recorded (so RESUME / RECONNECT apply) and let the old terminal's hooks through
 * again, because if its agent survived SIGKILL it is still the card's agent.
 */
export function failSessionRestart(sessionId: string, oldTerminalId: string): Session | null {
  restartedAwayTerminals.delete(oldTerminalId);
  const resolvedId = resolveSessionId(sessionId);
  const session = resolvedId ? sessions.get(resolvedId) : undefined;
  if (!session) return null;
  session.status = SESSION_STATUS.ENDED;
  session.animationState = ANIMATION_STATE.DEATH;
  session.emote = null;
  session.endedAt = Date.now();
  session.lastActivityAt = Date.now();
  session.lastTerminalId = oldTerminalId;
  session.terminalId = null;
  session.pendingRequest = null;
  session.terminalQuestion = null;
  session.terminalNote = null;
  if (session.source === 'ssh') session.isHistorical = true;
  session.events.push({
    type: 'RestartFailed',
    timestamp: Date.now(),
    detail: 'Restart failed — the session is ended; resume it from the card',
  });
  if (session.events.length > 50) session.events.shift();
  invalidateSessionsCache();
  saveEnded(session);
  log.warn('session', `RESTART FAILED: session ${session.sessionId.slice(0, 8)} left ended (was terminal ${oldTerminalId.slice(0, 8)})`);
  return { ...session };
}

// ---- Start background monitors ----

// Auto-idle transitions. They are made on the server's clock with no hook behind them, so each
// changed session is broadcast here (broadcastSessionUpdate also dirties the snapshot cache).
startAutoIdle(
  sessions,
  (changed) => {
    for (const session of changed) void broadcastSessionUpdate(session);
  },
  (session) => (session.terminalId ? getTerminalOutputTail(session.terminalId) : null),
);

// Process liveness monitoring
startMonitoring(
  sessions,
  pidToSession,
  clearApprovalTimer,
  (sid: string) => {
    handleTeamMemberEnd(sid, sessions);
    const gone = sessions.get(sid);
    if (gone) saveEnded(gone);
  },
  broadcastAsync
);

// External-session discovery — surface live claude CLIs the dashboard didn't
// launch and that fire no hooks (started before hooks were installed).
startExternalDiscovery(sessions, pidToSession, registerDiscoveredSession, reconcileDiscoveredSessions);

// Clean up stale pendingResume entries
// A restarted or reconnected Codex its live watch saw at its input is confirmed (Dec 15 2026); never the rendered
// ring alone, which on a reused terminal can still show an older Codex's input row.
startPendingResumeCleanup(pendingResume, sessions, broadcastAsync, async (terminalId, session) => {
  if (!codexLiveReady.has(terminalId) || !CODEX_COMMAND_RE.test(launchCommandOf(session))) return false;
  noteTerminalHeard(terminalId);
  return true;
});

// ---- Re-exports from sub-modules for backward compatibility ----
// External files (apiRouter, wsManager, hookProcessor, index) should not need to change their imports
export { getAllTeams, getTeam, getTeamForSession } from './teamManager.js';
export { hasChildProcesses } from './approvalDetector.js';
