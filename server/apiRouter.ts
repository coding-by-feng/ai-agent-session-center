// apiRouter.ts — Express router for all API endpoints
import { sessionDisplayTitle } from '../src/lib/sessionDisplayTitle.js';
import { agendaForClient, agendaParentProblem, applyAgendaToggle, applyAgendaUpdate, createHeldNotes, remoteLinkProblem, reparentedChildren, supersededSuperfocus } from './agendaTaskChanges.js';
import { agendaRoomRef } from '../src/lib/agendaRooms.js';
import type { AgendaTask, AgendaTaskRoom } from '../src/types/agenda.js';
import { noteAgendaDelete, noteAgendaWrite } from './agendaSyncHooks.js';
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { isLocalRequest } from './requestLocality.js';
import { createRemoteFileGuard } from './fileRoots.js';
import { createFileOpsRouter } from './fileOps.js';
import { bindRemoteClientId } from './clientBinding.js';
import { canSeeSession, remoteSeesSession, filterVisibleSessions, countHiddenSessions } from './sessionVisibility.js';
import { hasFullComputer } from './peerControl/fullAccess.js';
import { AASC_FILE_NAMES, aascDataInside, keepInRemoteZip } from './protectedPaths.js';

// Express 5 types req.params as string | string[] and req.query similarly.
// Our routes always use single-value params. This helper safely extracts a string.
function str(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return String(val[0] ?? '');
  return val != null ? String(val) : '';
}
import { findClaudeProcess, killSession, archiveSession, setSessionGroupPrivate, setSessionTitle, setSessionCentralName, setSessionRemark, setSessionPinned, setPinnedOrder, setSessionRecap, setSessionRemoteVisible, setSessionAiPopupEnabled, setSessionHookLevel, setSessionAlertLevel, setSessionCardEffect, setSessionAccentColor, setSessionCharacterModel, setSummary, getSession, getAllSessions, detectSessionSource, createTerminalSession, findActiveSessionByConfig, deleteSessionFromMemory, clearAllSessions, resumeSession, reconnectSessionTerminal, reconnectOpsTerminal, registerSessionAlias, resolveSessionId, resumeQueueAfterCancel, syncPlanUsage, getSessionIdByTerminalId, getSessionByTerminalId, clearSessionCentral, hasSplitTwin, healSplitCard, setLaunchResumeId, resumableIdOf, setSessionAgent } from './sessionStore.js';
import { planSwitch, prepareHandoff, switchRefusal } from './agentSwitch.js';
import { noSessionIdError, relaunchLosesNothing } from './restartGuard.js';
import { config as serverConfig, CONFIG_PATH as SERVER_CONFIG_PATH, CONFIG_DIR as SERVER_DATA_DIR } from './serverConfig.js';
import { saveServerConfigKeys } from './mobile/accountEnrollSetting.js';
import { getLocalIP } from './networkInfo.js';
import { isShareNewSessionsOn, setShareNewSessions } from './shareDefault.js';
import { createPhoneSecretsRouter } from './mobile/phoneSecretsSetting.js';
import { isHeadless } from './edition.js';
import { isPasswordEnabled, getTokenLineage, isLineageAlive, extractToken, getTokenDeviceId } from './authManager.js';
import { createTerminal, closeTerminal, closeTerminalAndWait, isTmuxBackedTerminal, getTerminals, listSshKeys, listTmuxSessions, writeToTerminal, writeWhenReady, maybeInjectUltracode, attachToTmuxPane, consumePendingLink, prefillTerminalOutput, setReplayBufferBytes, getTerminalSessionId } from './sshManager.js';
import { terminateProcessTree } from './processMonitor.js';
import { restartSessionTerminal, isSessionRestarting, holdSessionClosing } from './sessionRestart.js';
import type { BuiltinSeats } from './mcp/builtinSeats.js';
import { isAgendaFolder } from './mcp/runtime.js';
import { serverBuiltinSeats } from './mcp/builtinSeatsWiring.js';
import { checkTerminalCapacity } from './terminalCapacity.js';
import { findLiveCodexPidPeers } from './sessionKillPolicy.js';
import { forkParentIdOf } from './forkParent.js';
import { createRecapService } from './sessionRecap.js';
import { createStepExplainRouter, createStepExplainService, readSubagentContext, EXPLAIN_TIMEOUT_MS } from './stepExplain.js';
import { createDailyReviewService } from './dailyReview.js';
import { runPrint } from './claudePrint.js';
import { getTeam, readTeamConfig } from './teamManager.js';
import { listKnownProjects, liveProjectActivity, rankRecentProjects, PROJECT_ACTIVITY_WINDOW_MS } from './knownProjects.js';
import { appendItem, isStaleQueueWrite } from './sessionQueueCodec.js';
import { keepAwake } from './keepAwakeService.js';
import { KEEP_AWAKE_MODES } from './keepAwake.js';
import { createQueueSentRouter, sqliteQueueSentStore, type QueueSentStore } from './queueSent.js';
import { createPromptSnippetRouter, sqliteSnippetStore, type PromptSnippetStore } from './promptSnippets.js';
import { createSubagentTranscriptRouter } from './subagentTranscript.js';
import { createSessionKeysRouter } from './sessionKeysRouter.js';
import { createSessionInterruptRouter } from './sessionInterruptRouter.js';
import type { PromptSubmitter } from './promptSubmit.js';
import { centralEscBook } from './mcp/escHold.js';
import { clearTerminalOutput, getForegroundProcess, readTerminalScreenCells } from './sshManager.js';
import { isThisMachineHost } from './thisMachine.js';
import { isSendPending, noteTerminalWrite, noteTypedInput, peekInputBox, takeInputBox, typedImagePaths, type TakeRefusal, type TakenImage } from './inputBoxCapture.js';
import { readClaudeImage } from './claudeImageCache.js';
import { isAgentProcessName, launchFolderDecision, phoneFolderKeep } from './mobile/phoneProfile.js';
import { hasFullControl, mayManageMac } from './mobile/fullControlGrant.js';
import { isCentralCard } from './mobile/phoneFullSettings.js';
import { notePhoneShellInput } from './mobile/shellLines.js';
import { terminalHeard } from './heardTerminals.js';
import { QUEUE_IMAGES_DIR, queueImageId, saveQueueImages } from './queueImages.js';
import { createQueueMediaRouter } from './queueMediaRouter.js';
import { createTerminalFilesRouter, defaultTerminalFilesDir } from './terminalFilesRouter.js';
import { createPromptImagesRouter } from './promptImagesRouter.js';
import { createRoomsService } from './roomsRouter.js';
import { alertStore } from './alerts/alertStore.js';
import { createAlertsService } from './alerts/alertsRouter.js';
import { republishNotifications } from './notifications/notificationsRouter.js';
import { createAlertLevelRouter } from './alertLevelRouter.js';
import { ALERT_LEVELS } from '../src/lib/attention.js';
import { parseRoomList, roomsViewFor } from './roomsMirror.js';
import { getStats as getHookStats, resetStats as resetHookStats } from './hookStats.js';
import * as db from './db.js';
import { saveNoteMedia, resolveNoteMedia, deleteNoteMediaForSession, MAX_MEDIA_BYTES, NOTE_MEDIA_DIR } from './noteMedia.js';
import { createAgendaMediaRouter, createAgendaMediaStore, type AgendaMediaStore } from './agendaMedia.js';
import { getMqStats } from './mqReader.js';
import * as presence from './presenceManager.js';
import { execFile } from 'child_process';
import { createAgentCliProbe } from './agentCliProbe.js';
import { createReadStream, readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync, rmSync } from 'fs';
import { readFile as readFileAsync, realpath as realpathAsync, stat as statAsync } from 'fs/promises';
import { pipeline } from 'stream';
import { join, dirname, extname, basename, resolve, sep } from 'path';
import { homedir, userInfo, networkInterfaces, hostname } from 'os';
import { fileURLToPath } from 'url';
import { hookLevelConfigOf, isLiteHookLevel } from './sessionHookLevel.js';
import { ALL_CLAUDE_HOOK_EVENTS, CODEX_DENSITY_EVENTS, CODEX_HOOK_EVENTS, DENSITY_EVENTS, SESSION_STATUS, WS_TYPES } from './constants.js';
import { reconstructPermissionFlags, appendSessionName, stripClaudeSessionName, extractSessionName, applyClaudeLaunchFlags, sanitizeModelInCommand, LOOSE_WORD } from './config.js';
import { stripCentralLaunch } from './mcp/launch.js';
import { recordQueuePut } from './mcp/queuePutRefusals.js';
import { serverQueueSender } from './queueItemSend.js';
import { MCP_CLIENT_PREFIX } from './mcp/policy.js';
import { pinCodexCommand, type CodexMode } from './mcp/codexMode.js';
import { codexPinSchema, historyAskSchema, historyCommand, historyFolder, historyLine, processNames, type HistoryAsk } from './mcp/historyOpen.js';
import { historyDeps } from './mcp/historyDeps.js';
import { restoreWorker } from './mcp/workerRestore.js';
import { workers } from './mcp/workers.js';
import { disownSession, sessionLaunchOf } from './sessionLaunch.js';
import { isMcpEnabled } from './mcp/runtime.js';
import { planPromotion } from './mcp/promote.js';
import { relaunchLineOf, TERMINAL_OPEN_CODE } from './mcp/relaunchRule.js';
import { typedAsWords } from './shellWords.js';
import { noteTerminalCloser } from './mcp/closedBy.js';
import {
  CENTRAL_LOCAL_ONLY, bareCliCommand, centralLaunchRefusal, centralRequestSchema, inertAgendaMarker, prepareCentralLaunch,
  prepareCentralRelaunch, relaunchCentralOrPlain, spawnCentralTerminal, discardCentralTerminal, logCentralDropped,
  type CentralCaller, type CentralLaunchContext, type CentralLaunchInput,
} from './mcp/centralLaunch.js';
import { centrals, renameCentralWithCard } from './mcp/centrals.js';
import { mayBringBack } from './centralBook.js';
import type { SessionCentralMarker } from '../src/types/central.js';
import type { Session } from '../src/types/session.js';
import { stripCodexLaunchFlags } from './codexNoDaemon.js';
import log from './logger.js';
import { enqueueRestoreLaunch } from './launchQueue.js';
import { searchFiles, invalidateCache, listTopEntries } from './fileIndexCache.js';
import { attachmentDisposition, parseByteRange, refusesStreamSize } from './fileStreamPolicy.js';
import { createFileTransferRouter, insideRealRoot, sendFolderZip } from './fileTransfer.js';
import { getCommandIndex } from './commandIndex.js';
import { createCommandUsage, usageForEntries, usageScope } from './commandUsage.js';
import { getCodexModelCatalog } from './codexModelCatalog.js';
import { getClaudeModelCatalog } from './claudeModelCatalog.js';
import { readClaudeTranscript, resolveResumableClaudeSessionId } from './extractPreviousAnswer.js';
import { codexRolloutOnDisk } from './codexRollout.js';
import { expandHome } from './mobile/homeFolders.js';
import { planHistoryResume } from './historyResume.js';
import { locateTranscript, transcriptCliOf } from './chat/transcriptLocator.js';
import { markTranscriptSecrets } from './chat/transcriptMarks.js';
import { clientRoleOf } from './clientRole.js';
import type { TerminalConfig } from '../src/types/terminal.js';
import type { PromptKind, SessionSearchParams } from '../src/types/api.js';
import type { Room } from '../src/types/room.js';
import { opencodePluginInstalled, readAgyHookEvents } from '../hooks/install-extra-agents.js';
import { agentKindOfCommand, extraAgentFreshLine, extraAgentResumeLine, withOpencodeStandalone, withoutOpeningPrompt } from '../src/lib/agentKinds.js';

const __apiDirname = dirname(fileURLToPath(import.meta.url));

const router = Router();

// ---------------------------------------------------------------------------
// Remote visibility gate
// ---------------------------------------------------------------------------

/** True when the request came from the machine running the server. Uses the
 *  same rule as the auth gate and the device list (`isLocalRequest`), which also
 *  treats proxied and remote-listener requests as remote. An unknown address
 *  fails CLOSED (treated remote). */
function requestIsLocal(req: Request): boolean {
  return isLocalRequest(req);
}

/**
 * Blocks a remote client from touching a session it may not see.
 *
 * Mounted ONCE on the `/sessions/:id` family rather than repeated in each of
 * the routes there. A per-route check is only as good as the newest route,
 * and the routes it must cover include `kill`, `fork` and `resume` — the cost
 * of forgetting one is a remote device destroying a session it cannot even see.
 *
 * Returns **404, not 403**, on a hidden session: a remote client must not be
 * able to distinguish "no such session" from "hidden from you", or the status
 * code becomes an oracle for enumerating session ids.
 */
/** The session that owns a terminal (PTY or ops shell), or null when it can't be attributed. */
function sessionIdOfTerminal(terminalId: string): string | null {
  return getTerminalSessionId(terminalId) ?? getSessionIdByTerminalId(terminalId);
}

/**
 * The /terminals/:id family for remote devices (AASC-25): the same rule as
 * TERMINAL_SUBSCRIBE on the live connection. A terminal reaches a remote device
 * only through a session it can see; an unattributable terminal (an ops shell
 * of no known session, a PTY whose first hook hasn't landed) fails closed. 404,
 * never 403, so "hidden" and "no such terminal" can't be told apart.
 */
function requireVisibleTerminal(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  const sessionId = sessionIdOfTerminal(str(req.params.id));
  const session = sessionId ? getSession(sessionId) : null;
  if (session && remoteSeesSession(hasFullComputer(req), session)) { next(); return; }
  log.warn('api', `Blocked remote ${req.method} ${req.path} — terminal of a hidden session`);
  res.status(404).json({ error: 'Terminal not found' });
}

/** This Mac, or a paired computer with Full control here (peerControl/fullAccess.ts): sharing doesn't limit it. */
function seesEverySession(req: Request): boolean {
  return requestIsLocal(req) || hasFullComputer(req);
}

/** May this request see this session? This Mac: anything it names. Another device: a session that exists. */
function requestSees(req: Request, session: Parameters<typeof canSeeSession>[1]): boolean {
  return requestIsLocal(req) || remoteSeesSession(hasFullComputer(req), session);
}

/**
 * Is a copy (fork, clone, AI popup) that another device asks for shared? With an ordinary device it is, as the session
 * it came from is (AASC-28), or the device couldn't see what it just made. A computer with Full control sees it anyway,
 * and may copy a session that isn't shared: the copy stays as private as that one, for every other device. A popup opened
 * inside another popup carries that one's conversation, so both must be shared.
 */
function sharedCopy(req: Request, ...origins: Array<Session | null | undefined>): { remoteVisible?: boolean } {
  if (requestIsLocal(req)) return {};
  // Said outright: left unset, this computer's "share new sessions" would share it.
  return { remoteVisible: !hasFullComputer(req) || origins.every((s) => s?.remoteVisible === true) };
}

/** Desktop-only routes: invisible (404) to every remote device. */
function requireLocalOnly(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  res.status(404).json({ error: 'Not found' });
}

/** This Mac, or a phone with Full control on a route its table opened (mobile/phoneFullRoutes.ts). */
function requireMacManager(req: Request, res: Response, next: NextFunction): void {
  if (mayManageMac(req)) { next(); return; }
  res.status(404).json({ error: 'Not found' });
}

function remoteCanSeeSessionId(sessionId: unknown): boolean {
  return typeof sessionId === 'string' && sessionId !== '' && canSeeSession(false, getSession(sessionId));
}

/**
 * A remote device may start an AI popup (a floating fork) only from a session it
 * can see (AASC-20). The fork resumes its parent's whole conversation, so a hidden
 * parent here would hand the device that session's transcript. Two parents to
 * check: the origin, and the terminal it was asked from (`spawnTerminalId`), whose
 * session the spawner forks instead when it is set. 404 for either, like a hidden
 * session anywhere under /sessions/:id.
 */
function requireVisibleFloatingOrigin(req: Request, res: Response, next: NextFunction): void {
  if (seesEverySession(req)) { next(); return; }
  const body = (req.body ?? {}) as { originSessionId?: unknown; spawnTerminalId?: unknown };
  const hostOk = body.spawnTerminalId === undefined
    || (typeof body.spawnTerminalId === 'string' && remoteCanSeeSessionId(sessionIdOfTerminal(body.spawnTerminalId)));
  if (remoteCanSeeSessionId(body.originSessionId) && hostOk) { next(); return; }
  log.warn('api', `Blocked remote ${req.method} ${req.path} — AI popup from a hidden session`);
  res.status(404).json({ error: 'Session not found' });
}

/**
 * Fixed routes directly under /sessions/ — names, not session ids — each with the
 * gate a remote device meets there. Without this the `/sessions/:id` gate below
 * read them as ids, so every one 404'd for a remote device by accident: right for
 * three of them, wrong for spawn-floating.
 *   clear-all       kills every terminal                  → the Mac only
 *   history         every persisted session, unfiltered   → the Mac only
 *   resume-command  the `claude-last` shell helper        → the Mac only
 *   spawn-floating  an AI popup                           → from a session the device can see
 * Exact paths and methods only: anything below one of these names still meets the
 * session-id check, which fails closed (no session is called "clear-all").
 */
const FIXED_SESSION_ROUTES: Readonly<Record<string, { method: string; gate: (req: Request, res: Response, next: NextFunction) => void }>> = {
  'clear-all': { method: 'POST', gate: requireLocalOnly },
  history: { method: 'GET', gate: requireLocalOnly },
  'resume-command': { method: 'GET', gate: requireLocalOnly },
  'spawn-floating': { method: 'POST', gate: requireVisibleFloatingOrigin },
};

function fixedSessionRoute(req: Request): ((req: Request, res: Response, next: NextFunction) => void) | null {
  // Express matches the route's name in any letter case, so this must too.
  const id = str(req.params.id).toLowerCase();
  const fixed = Object.hasOwn(FIXED_SESSION_ROUTES, id) ? FIXED_SESSION_ROUTES[id] : undefined;
  if (!fixed || req.method !== fixed.method) return null;
  // `req.path` is what is left below `/sessions/<id>` in a router.use mount.
  return req.path === '/' || req.path === '' ? fixed.gate : null;
}

// Also run by the prompt route (promptRouter.ts, AASC-42) and the answer route
// (requestAnswer.ts, AASC-43), which are mounted in front of this router.
export function requireVisibleSession(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  const fixedGate = fixedSessionRoute(req);
  if (fixedGate) { fixedGate(req, res, next); return; }
  const id = str(req.params.id);
  if (remoteSeesSession(hasFullComputer(req), getSession(id))) { next(); return; }
  // Full control stops a central that isn't shared (mobile/phoneFullSettings.ts), and does nothing else to it.
  if (hasFullControl(req) && req.method === 'POST' && req.path === '/kill' && isCentralCard(getSession(id))) { next(); return; }
  // Dec 19 2026 (plan D12): Resume of an archived session that was shared when archived. Its card is gone from
  // memory, so only its row can say so; nothing else about a session that is not live passes here.
  if (req.method === 'POST' && req.path === '/resume' && !getSession(id) && sharedArchivedRow(id)) { next(); return; }
  log.warn('api', `Blocked remote ${req.method} ${req.path} — session hidden`);
  res.status(404).json({ error: 'Session not found' });
}

function sharedArchivedRow(id: string): boolean {
  try {
    return db.isSharedArchivedRow(id);
  } catch {
    return false;
  }
}

router.use('/sessions/:id', requireVisibleSession);

/**
 * A restart owns its card for the few seconds it runs. Kill, resume, reconnect and
 * delete would stop, relink or remove it underneath the restart — which would then
 * re-link the card the user just killed. Answers 409 and returns true when busy.
 */
function refuseWhileRestarting(sessionId: string, res: Response): boolean {
  if (!isSessionRestarting(sessionId)) return false;
  res.status(409).json({ ok: false, success: false, error: 'This session is restarting — try again in a moment' });
  return true;
}

// ---- Multi-device identity ----

/**
 * Which device sent this request. Clients stamp every mutating call with
 * `x-aasc-client-id`; an unstamped request (curl, an old client, a hook) reads
 * as '' and is treated as an anonymous caller — it can still act on *free*
 * sessions but can never take one from a named device, and can never claim the
 * workspace restore.
 */
export function clientIdFromRequest(req: Request): string {
  const clientId = str(req.headers['x-aasc-client-id']).slice(0, 128);
  if (!clientId || requestIsLocal(req)) return clientId;
  // A remote device can't borrow a local device's id (the desktop's), nor
  // another remote device's: the id belongs to the sign-in that first used it
  // (AASC-27). Either would pass the control check on someone else's behalf.
  if (presence.getDevice(clientId)?.isLocal) return '';
  if (!bindRemoteClientId(clientId, getTokenLineage(extractToken(req)), isLineageAlive)) return '';
  return clientId;
}

function clientLabelFromRequest(req: Request): string {
  return presence.sanitizeDeviceLabel(str(req.headers['x-aasc-client-label']));
}

/** Sessions that are alive right now — the thing a destructive call would destroy. */
function liveSessionCount(): number {
  return Object.values(getAllSessions()).filter((s) => s.status !== 'ended').length;
}

// ---- Last-used Username Persistence ----

let _lastUsedUsername: string | null = null;

function getDefaultUsername(): string | null {
  if (_lastUsedUsername) return _lastUsedUsername;
  try { return userInfo().username; } catch { return null; }
}

function saveLastUsername(username: string): void {
  if (username) _lastUsedUsername = username;
}

// Build set of all addresses/hostnames that resolve to this machine.
// Matches sshManager.ts approach so local-session detection is consistent.
const LOCAL_HOSTS = new Set<string>(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
/** Ctrl-U: empties a shell's input line (kill-line in zsh and bash) before a line is typed into it. */
const CLEAR_INPUT_LINE = '\x15';
try {
  const h = hostname();
  LOCAL_HOSTS.add(h);
  LOCAL_HOSTS.add(`${h}.local`); // macOS mDNS
  const ifaces = networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) LOCAL_HOSTS.add(addr.address);
  }
} catch { /* ignore — hardcoded fallback is sufficient */ }

function isLocalHost(host: string): boolean {
  return !host || LOCAL_HOSTS.has(host);
}

/**
 * May a remote device resume this conversation? Not one known to be hidden from it: a live card it can't see, or a
 * row archived while hidden. A row with no card and no archive mark can't say (only archiving records sharing on the
 * row), and a remote workspace restore after its clear-all resumes exactly those, so it passes on to the folder rule.
 * A remote device is never shown a hidden session's id, so that gap needs the id from somewhere else.
 */
function remoteMayResume(resumeId: string): boolean {
  const live = getSession(resumeId);
  if (live) return canSeeSession(false, live);
  try {
    const row = db.getSessionRow(resumeId);
    return !(row && row.archived_at != null && row.remote_visible !== 1);
  } catch {
    return false;
  }
}

// ---- Zod Validation Schemas ----

/** Rejects shell metacharacters that could enable injection */
const SHELL_META_RE = /[;|&$`\\!><()\n\r{}[\]]/;

const noShellMeta = (maxLen: number) =>
  z.string().max(maxLen).refine(s => !SHELL_META_RE.test(s), 'contains invalid shell characters');

const noShellMetaWorkDir = z.string().max(1024).refine(
  s => !SHELL_META_RE.test(s.replace(/^~/, '')),
  'contains invalid shell characters',
);

const usernameSchema = z.string().max(128).regex(/^[a-zA-Z0-9_.\-]+$/, 'username contains invalid characters');

const authMethodSchema = z.enum(['key', 'password']).optional();

function shellEscapeSingle(value: string): string {
  return value.replace(/'/g, `'"'"'`);
}

function commandStartsWithCli(command: string | undefined | null, cli: 'claude' | 'codex'): boolean {
  const cmd = (command || '').trim().toLowerCase();
  if (!cmd) return cli === 'claude';
  return new RegExp(`(?:^|\\s|/)${cli}(?:\\s|$)`).test(cmd);
}

// UUID shape used by Claude session IDs (8-4-4-4-12 hex). We strip ONLY this
// shape from positionals so legitimate first-arg prompts or subcommands like
// `claude "draft this"` or `claude /init` aren't truncated.
const CLAUDE_SESSION_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const FORK_FLAG_RE = new RegExp(String.raw`\s+--fork-session(?:\s+'[^']*'(?:\\''[^']*')*|(?:\s+${LOOSE_WORD})+)?(?=\s|$)`, 'g');

export function stripClaudeSessionFlags(command: string): string {
  return command
    .replace(/^(\S*\/)claude/, 'claude')
    // Strip a UUID-shaped positional immediately after `claude` (optionally
    // quoted). Older code stripped ANY \S+ here, which broke commands like
    // `claude "explain X"` or `claude /init` — those positionals are intent,
    // not session IDs.
    .replace(
      new RegExp(`^(claude)\\s+(?:'(${CLAUDE_SESSION_UUID_RE.source})'|"(${CLAUDE_SESSION_UUID_RE.source})"|(${CLAUDE_SESSION_UUID_RE.source}))(?=\\s|$)`, 'i'),
      '$1',
    )
    .replace(/\s+--(?:resume\s+(?:'[^']*'|\S+)|continue)(?=\s|$)/g, '')
    // With the prompt a floating fork carries, quoted or as `ps` prints it, but never the flag after it: taking the
    // `-n` left a fork's title behind as a prompt.
    .replace(FORK_FLAG_RE, '')
    .trim();
}

function stripCodexSessionSubcommand(command: string): string {
  // AASC-59: the stored command is the live CLI's `ps` args, so a dashboard-launched Codex
  // brings back its `--no-daemon` (and, since Nov 4 2026, `--no-alt-screen`). Drop them here
  // (sshManager re-applies them when the line is typed, if the installed Codex takes them):
  // left after `resume`, the strip below would eat `resume --no-daemon` and leave the old
  // thread id behind as a stray prompt.
  return stripCodexLaunchFlags(command.replace(/^(\S*\/)codex/, 'codex'))
    .replace(/\s+(?:resume|fork)(?:\s+--last)?(?:\s+'[^']*'|\s+"[^"]*"|\s+[a-zA-Z0-9_-]+)?/g, '')
    .trim();
}

/** Does the session run here, so that this disk says whether its conversation exists? */
function isOnThisMachine(session: { sshConfig?: { host?: string } }): boolean {
  const host = session.sshConfig?.host;
  return !host || host === 'localhost' || host === '127.0.0.1';
}

/**
 * True when the `|| <baseCmd>` fallback is not needed, i.e. the
 * transcript `--resume` needs is sitting on THIS machine's disk right now.
 *
 * The fallback exists only because the server usually cannot tell in advance
 * whether `--resume` will succeed — and it is expensive to carry, because it
 * duplicates the entire launch command. A realistic command is 216 characters
 * with 38% of it a verbatim copy, which wraps onto a second line in the
 * 120-column PTY and reads as garbled, duplicated text.
 *
 * And it does harm when the resumed CLI is KILLED: the shell reads that as a failed resume and starts a blank
 * agent, whose SessionStart re-keys the card away from its conversation (Jan 2 2027, 18 killed sessions).
 *
 * Deliberately conservative — it only ever REMOVES a branch we know is not wanted:
 *   - remote sessions are excluded outright (their transcript is on another host,
 *     so a local `existsSync` says nothing about it);
 *   - a *negative* answer keeps the fallback, because the encoded-project-dir
 *     lookup could be wrong and losing a resumable session is the worse error.
 * Only a positive, file-on-disk answer shortens the command.
 */
function resumeIsCertain(
  session: { projectPath?: string; transcriptPath?: string | null; sshConfig?: { host?: string } },
  sessionId: string,
): boolean {
  if (!isOnThisMachine(session)) return false;
  if (!session.projectPath) return false;
  return resolveResumableClaudeSessionId(sessionId, session.projectPath, session.transcriptPath) !== null;
}

/**
 * Resolve the raw startup command that workspace import writes verbatim into a
 * freshly-spawned PTY (the `command: '' + startupCommand: '<cmd>'` shape used
 * for commands carrying shell metacharacters).
 *
 * **Normalizing `-n` here is the point.** Every other relaunch path already
 * routes through `appendSessionName` — `buildResumeCommand` does it, so does
 * `createTerminal` for `config.command` — which repairs a malformed session
 * name (see `quoteSessionTitle`). This path did not: it passed the stored
 * string straight through. A snapshot carrying a legacy unquoted
 * `-n KTS Video` therefore re-spawned it unrepaired on EVERY workspace restore,
 * and `claude` read `Video` as a stray positional argument — an initial prompt
 * nobody typed. Twenty-six live sessions were found in exactly that state.
 *
 * `appendSessionName` is a no-op for non-Claude commands (it bails unless the
 * command starts with `claude`), so the raw-shell-command case this branch
 * exists to serve passes through untouched.
 */
export function buildStartupLaunchCommand(
  startupCommand: string | undefined | null,
  sessionTitle: string | undefined | null,
): string | null {
  if (!startupCommand) return null;
  return appendSessionName(typedAsWords(withoutOpeningPrompt(startupCommand)), sessionTitle);
}

/**
 * The line that resumes a session, built from the command it was started with. The resume route types
 * it straight into the card's live shell (`writeToTerminal`), past the launch hooks in sshManager, and
 * a central's token is in that shell's environment. So a central's MCP flags (server/mcp/launch.ts) are
 * taken off whatever comes out: the stored command is cleaned where it comes in, but a line that gets
 * typed must not depend on that, because the bare `--mcp-config {…${AASC_MCP_TOKEN}…}` that `ps`
 * records would be expanded by that shell into argv.
 */
export function buildResumeCommand(session: Parameters<typeof buildResumeLine>[0], sessionId: string): string {
  return stripCentralLaunch(buildResumeLine(session, sessionId));
}

/**
 * Reconnect's line when the card's stored line may not hold its conversation: a restored card still keyed
 * by its terminal id resumes the session its restore resumed (Session.launchResumeId), and a pair that was
 * just folded resumes its real id. Null otherwise, and for a central, whose line keeps its own path.
 */
export function reconnectResumeLine(session: Session, healed: boolean): string | null {
  if (session.central) return null;
  // A pair just folded under its real id: its stored line can be the card's fresh launch (a twin minted by a
  // non-startup hook carries none), so the line is built from the id.
  if (healed) return buildResumeCommand(session, session.sessionId);
  const resumeId = resumableIdOf(session);
  return resumeId === session.sessionId ? null : buildResumeCommand(session, resumeId);
}

/** An OpenCode or Antigravity line that starts a new conversation with the stored line's own flags. */
function freshExtraAgentLine(kind: 'opencode' | 'antigravity', storedLine: string): string {
  return withOpencodeStandalone(extraAgentFreshLine(kind, storedLine));
}

function buildResumeLine(session: { startupCommand?: string; sshCommand?: string; sshConfig?: { command?: string; host?: string }; permissionMode?: string | null; title?: string | null; model?: string; effortLevel?: string; projectPath?: string; transcriptPath?: string | null }, sessionId: string): string {
  // Cleaned before it is read, too: the rewrites below can cut a central's flag from its value (one drops
  // `--fork-session` with the word after it), and a bare value is past what the strip on the way out finds.
  const originalCmd = stripCentralLaunch(session.startupCommand || session.sshCommand || session.sshConfig?.command || '');
  const safeId = shellEscapeSingle(sessionId);
  // Only try --resume when the ID looks like a real CLI session UUID.
  // AASC-internal terminal IDs (term-*, test-*, and anything else that isn't
  // a UUID) would open Claude's interactive session picker and block the shell.
  const canUseSessionId = CLAUDE_SESSION_UUID_RE.test(sessionId);

  // OpenCode / Antigravity CLI (Nov 23 2026): `opencode -s <id>` / `agy --conversation <id>`, falling back to a
  // fresh start like the others. This line is typed into a live shell, past sshManager's launch hook, so
  // OpenCode's `--standalone` (its hooks need it: agentKinds.ts) is added here too.
  const extraKind = agentKindOfCommand(originalCmd);
  if (extraKind === 'opencode' || extraKind === 'antigravity') {
    const fresh = freshExtraAgentLine(extraKind, originalCmd);
    const resume = extraAgentResumeLine(extraKind, sessionId, originalCmd);
    return resume ? `${withOpencodeStandalone(resume)} || ${fresh}` : fresh;
  }

  if (commandStartsWithCli(originalCmd, 'codex')) {
    let baseCmd = typedAsWords(stripCodexSessionSubcommand(originalCmd || 'codex') || 'codex');
    // The session's latest model + effort replace the ones baked into its launch command.
    baseCmd = applyClaudeLaunchFlags(baseCmd, session.model, session.effortLevel, { replace: true });
    // Same rationale as the Claude branch below: fall back to a FRESH codex, NOT
    // `codex resume --last`, which would resume an UNRELATED most-recent session
    // in this dir and hijack it on restore.
    if (!canUseSessionId) return baseCmd;
    // Its rollout verified on disk: as for Claude below, no fallback. A killed resume would run it, and the card
    // would be re-keyed to the blank thread it starts.
    if (isOnThisMachine(session) && codexRolloutOnDisk(sessionId)) return `${baseCmd} resume '${safeId}'`;
    return `${baseCmd} resume '${safeId}' || ${baseCmd}`;
  }

  if (commandStartsWithCli(originalCmd, 'claude')) {
    let baseCmd = stripClaudeSessionFlags(originalCmd || 'claude') || 'claude';
    baseCmd = typedAsWords(stripClaudeSessionName(baseCmd));
    baseCmd = reconstructPermissionFlags(baseCmd, session.permissionMode);
    // Relaunch on the session's LATEST model + effort (`/model` / `/effort` write them
    // back via sessionRuntime): they replace the launch-time flags baked into the
    // stored command, which is the live CLI's `ps` args.
    baseCmd = applyClaudeLaunchFlags(baseCmd, session.model, session.effortLevel, { replace: true });
    const title = session.title ?? extractSessionName(originalCmd);
    baseCmd = appendSessionName(baseCmd, title);
    // Fallback is a FRESH `claude`, NOT `claude --continue`. When `--resume <id>`
    // fails (the session never persisted a transcript — common for short-lived
    // sessions killed before Claude's periodic flush), `--continue` would resume
    // the most-recent UNRELATED conversation in that directory (a background
    // session, or another agent's live session in the same dir) and hijack it —
    // re-keying the restored card onto that conversation's id, which corrupts the
    // session's identity and drops it out of its room on workspace restore. A
    // fresh start keeps the card's title/room/config intact (the scrollback is
    // still prefilled from the saved buffer); only the live conversation is new,
    // which is unavoidable when the original transcript is gone.
    if (!canUseSessionId) return baseCmd;  // no resumable session ID → start fresh
    // Transcript verified on disk → the fallback can never run, so omit it and
    // keep the command on one line (see resumeIsCertain).
    if (resumeIsCertain(session, sessionId)) return `${baseCmd} --resume '${safeId}'`;
    return `${baseCmd} --resume '${safeId}' || ${baseCmd}`;
  }

  return originalCmd;
}

export function buildForkCommand(session: { startupCommand?: string; sshCommand?: string; sshConfig?: { command?: string }; permissionMode?: string | null; model?: string; effortLevel?: string }, sessionId: string): string {
  const originalCmd = session.startupCommand || session.sshCommand || session.sshConfig?.command || '';
  const safeId = shellEscapeSingle(sessionId);
  const canUseSessionId = !sessionId.startsWith('term-') && /^[a-zA-Z0-9_-]+$/.test(sessionId);

  if (commandStartsWithCli(originalCmd, 'codex')) {
    let baseCmd = typedAsWords(stripCodexSessionSubcommand(originalCmd || 'codex') || 'codex');
    baseCmd = applyClaudeLaunchFlags(baseCmd, session.model, session.effortLevel, { replace: true });
    return canUseSessionId
      ? `${baseCmd} fork '${safeId}'`
      : `${baseCmd} fork --last`;
  }

  const baseForkCmd = canUseSessionId
    ? `claude --resume '${safeId}' --fork-session`
    : 'claude --continue --fork-session';
  const effectiveMode =
    session.permissionMode ||
    (originalCmd.includes('--dangerously-skip-permissions') ? 'dangerouslySkipPermissions' : null);
  // A fork rebuilds a fresh `claude --resume … --fork-session` template, so the
  // parent's model/effort would otherwise be lost — re-apply them as launch flags.
  return applyClaudeLaunchFlags(
    reconstructPermissionFlags(baseForkCmd, effectiveMode),
    session.model,
    session.effortLevel,
    { replace: true },
  );
}

const terminalCreateSchema = z.object({
  host: noShellMeta(255).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  username: usernameSchema.optional(),
  password: z.string().max(256).optional(),
  privateKeyPath: z.string().optional(),
  authMethod: authMethodSchema,
  workingDir: noShellMetaWorkDir.optional(),
  command: noShellMeta(512).optional(),
  apiKey: z.string().max(512).optional(),
  tmuxSession: z.string().regex(/^[a-zA-Z0-9_.\-]+$/, 'must be alphanumeric, dash, underscore, or dot').optional(),
  useTmux: z.boolean().optional(),
  sessionTitle: z.string().max(500).optional(),
  label: z.string().optional(),
  enableOpsTerminal: z.boolean().optional(),
  forceNew: z.boolean().optional(),
  /**
   * Refuse (400) instead of starting the shell in the home directory when `workingDir` does not exist on this
   * machine. `createTerminal` falls back to home for a missing directory (RC-6) so a workspace restore never loses a
   * card; a caller that means "a new session in THIS project" (the session strip's project frames) must not get that.
   */
  requireExistingDir: z.boolean().optional(),
  // AASC-54: a session that answers Claude's folder-trust prompt itself (a workspace restore of a phone's
  // new-folder launch). Only `false`: a caller may make a launch stricter, never turn auto-confirm back on.
  autoConfirmTrust: z.literal(false).optional(),
  // A workspace restore's saved share choice (true shared, false hidden on purpose). Only the Mac's
  // own request may set it (a remote device's launch is shared anyway; a phone can't send it).
  remoteVisible: z.boolean().optional(),
  startupCommand: z.string().max(1024).optional(),
  /** Permission mode from snapshot — used to reconstruct CLI flags when startupCommand is absent */
  permissionMode: z.string().max(100).optional(),
  /** Original session ID from workspace snapshot — used for exact-match dedup on restart */
  originalSessionId: z.string().max(200).optional(),
  /**
   * Claude session UUID to resume on restart. When provided and the base command is Claude,
   * the server rebuilds the launch command as `<baseCmd> --resume '<UUID>' || <baseCmd>`
   * so the user picks up their actual conversation if it persisted, and otherwise starts
   * FRESH (never `--continue`, which would hijack an unrelated most-recent conversation).
   * Must be alphanumeric + dashes/underscores (no shell metacharacters).
   */
  resumeSessionId: z
    .string()
    .max(200)
    .regex(/^[a-zA-Z0-9_-]+$/, 'resumeSessionId contains invalid characters')
    .optional(),
  /**
   * Set only by the workspace restore: its launch line waits for one of a few restore slots
   * (`launchQueue.ts`) instead of starting with every other restored session at once.
   */
  restoreBatch: z.boolean().optional().catch(undefined),
  /**
   * The restore's saved screen for this card (base64), put in the ring before the card is announced, so
   * the first device to open it replays the old screen (a separate prefill call raced that subscribe).
   * Honoured from this Mac only, like POST /terminals/:id/prefill-output.
   */
  prefillOutput: z.string().max(48 * 1024 * 1024).optional().catch(undefined),
  /** Effort level to auto-apply after Claude Code starts (Claude Code: low/medium/high/xhigh/max/ultracode) */
  // `minimal` is Codex-only (`model_reasoning_effort`); Claude's --effort ignores it.
  effortLevel: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode']).optional().catch(undefined),
  /**
   * Model launch override for Claude or Codex. Charset is restricted because
   * the value is interpolated unquoted into the `--model` launch flag.
   */
  model: z
    .string()
    .max(100)
    .regex(/^[a-zA-Z0-9._-]+$/, 'model contains invalid characters')
    .optional()
    // Mirror effortLevel: an invalid/contaminated model (e.g. an ANSI-leftover
    // `claude-opus-4-8[1m]`, or a non-Claude session whose `model` is its raw
    // launch command with spaces) must degrade to "no model" rather than 400 the
    // ENTIRE create — a 400 here silently drops the whole session (and its room
    // membership) on workspace restore.
    .catch(undefined),
  /** Run `/remote-control <name>` automatically after Claude Code starts. */
  remoteControlName: z
    .string()
    .max(100)
    .regex(/^[a-zA-Z0-9_.\-]+$/, 'remoteControlName must be alphanumeric, dash, underscore, or dot')
    .optional(),
  /** Session metadata from workspace snapshot — included in creation so the first WS broadcast has them */
  pinned: z.boolean().optional(),
  /** The card's place in PINNED (Session.pinOrder). A bad value is dropped, never a 400 (see above). */
  pinOrder: z.number().int().positive().max(100_000).optional().catch(undefined),
  muted: z.boolean().optional(),
  /** The person's hands-off switch (server/mcp), carried through a restore like `muted`. Only ever `true` here. */
  handsOff: z.boolean().optional(),
  /** Private from every team (Session.groupPrivate), carried through a restore and a respawn. Only ever `true`. */
  groupPrivate: z.boolean().optional(),
  /** The Automation mark (server/sessionHookLevel.ts), carried through a restore. Anything but 'lite' is dropped, never a 400. */
  hookLevel: z.literal('lite').optional().catch(undefined),
  alerted: z.boolean().optional(),
  /** The session's own alert level (src/lib/attention.ts), carried through a restore. An unknown one is dropped, never a 400. */
  alertLevel: z.enum(ALERT_LEVELS).optional().catch(undefined),
  /** The card stays still at any level, carried through a restore. */
  cardEffectOff: z.boolean().optional().catch(undefined),
  accentColor: z.string().max(50).optional(),
  characterModel: z.string().max(100).optional(),
  /** Same cap as remarkSchema — a workspace restore must not smuggle a longer one. */
  remark: z.string().max(200).optional(),
  /** Process-isolation flag for sessions spawned from another session (clone/fork/popup) — guards the kill flow's PID lookup. */
  isFork: z.boolean().optional(),
  /** Floating PiP popup flag — hidden from session lists, rendered as a floating panel. Restored from workspace snapshot so PiP sessions stay PiP after restart. */
  isFloating: z.boolean().optional(),
  /** Origin session that the fork/popup was spawned from. */
  originSessionId: z.string().max(200).optional(),
  /**
   * Start the session as a central (server/mcp): `{ kind, scopeRef? }` for a new one, the card's marker
   * (with its `centralId`) for a restore or respawn. Local callers only; never for a fork or a popup.
   */
  central: centralRequestSchema.optional(),
});

const tmuxSessionsSchema = z.object({
  host: z.string().optional(),
  port: z.number().optional(),
  username: usernameSchema.optional(),
  password: z.string().optional(),
  privateKeyPath: z.string().optional(),
  authMethod: authMethodSchema,
});

const hookInstallSchema = z.object({
  density: z.enum(['high', 'medium', 'low']),
  enabledClis: z.array(z.enum(['claude', 'codex', 'opencode', 'antigravity'])).optional(),
});

const killSessionSchema = z.object({
  confirm: z.literal(true),
  /** A central's kill: the terminal it was allowed to end (the card's fingerprint). Any other answers 409 `changed`. */
  expectTerminalId: z.string().min(1).max(200).optional(),
  /**
   * Archive instead of a plain kill (Dec 17 2026): the same kill, then the card leaves LIVE and its history
   * row keeps the room it was in (null: none), so HISTORY → Archived can resume it there.
   */
  archive: z.object({
    room: z.object({
      id: z.string().min(1).max(200),
      name: z.string().max(200),
      path: z.string().max(1000),
    }).nullable(),
  }).optional(),
});

/**
 * Restart needs the same explicit JSON body as kill. A body-less POST is a "simple"
 * cross-site request: a web page the user happens to visit could fire it with no
 * preflight and stop a running agent. A JSON body forces a preflight this server
 * never answers.
 */
const restartSessionSchema = z.object({
  confirm: z.literal(true),
  /** Come back without asking for anything (Claude's bypass): a running session can't be switched to it. */
  permissionMode: z.literal('bypassPermissions').optional(),
});

/** A request that only has to be meant. */
const confirmedSchema = z.object({ confirm: z.literal(true) });

/** Switch agent (agentSwitch.ts): the CLI the card runs next. A JSON body, so it needs a preflight, like restart. */
const switchAgentSchema = z.object({
  to: z.enum(['claude', 'codex', 'opencode', 'antigravity']),
});

const titleSchema = z.object({
  title: z.string().max(500),
});

/** Progress remark. Capped short — it renders on ONE line in the detail rail;
 *  long-form notes belong in the NOTES tab. Empty string clears it. */
const remarkSchema = z.object({
  remark: z.string().max(200),
});


/**
 * Shared-queue payload.
 *
 * `items`/`automation` are validated only as "an array" / "an object" and
 * stored as opaque JSON — see the `session_queues` table comment. Mirroring
 * the full QueueItem shape here would put a second copy of the client type on
 * the server that has to be updated in lockstep forever, and the failure mode
 * of forgetting is silent user-data loss (a new field stripped on every sync).
 * Only the queue's sender reads an item, field by field (queueItemSend.ts).
 *
 * The size cap is the real guard: queue items can embed base64 image
 * attachments (up to 5 per item), and an unbounded body would be written to
 * SQLite AND fanned out over the WebSocket to every connected device.
 */
const MAX_QUEUE_PAYLOAD_BYTES = 8 * 1024 * 1024;

const sessionQueueSchema = z.object({
  items: z.array(z.unknown()),
  automation: z.record(z.string(), z.unknown()).nullish(),
  /** Sender's WINDOW origin id (`<device id>:<window nonce>`, capped at 128
   *  characters by the client), echoed back in the broadcast so that window can
   *  ignore its own update instead of re-saving it in a loop. Per window rather
   *  than per device: two windows of one device must not drop each other's updates. */
  originClientId: z.string().max(200).nullish(),
  /** The stored version (`updatedAt`) the window built this list on. A save that names one is
   *  refused (409 + the current list) once the stored list has moved on; one that names none is
   *  written as before. */
  baseUpdatedAt: z.number().int().nonnegative().nullish(),
  /** A restored workspace puts a session's queue on its new card: the ids whose copies this list takes the place of. Left
   *  there, one would join in when the agent takes its id up again (db.ts `migrateSessionId`), with everything that left
   *  the queue meanwhile. All change in one step, so a restart in between finds the old copies or the new one. */
  replaces: z.array(z.string().min(1).max(200)).max(50).nullish(),
}).refine(
  (v) => JSON.stringify(v.items).length <= MAX_QUEUE_PAYLOAD_BYTES,
  { message: 'Queue payload too large to sync (over 8MB — likely oversized image attachments)' },
);

/** PUT /api/pinned-order: the PINNED frame's cards top to bottom, after a drag. */
const pinnedOrderSchema = z.object({
  sessionIds: z.array(z.string().min(1).max(200)).min(1).max(500),
});

const pinnedSchema = z.object({
  pinned: z.boolean(),
});

const accentColorSchema = z.object({
  color: z.string().min(1).max(50),
});

const characterModelSchema = z.object({
  model: z.string().min(1).max(50),
});

const summarizeSchema = z.object({
  context: z.string().min(1),
  promptTemplate: z.string().optional(),
  custom_prompt: z.string().max(10000).optional(),
});

// 50k rather than 10k: notes are Markdown documents now, and each embedded
// image/video costs ~40 characters of URL on top of the prose.
const noteSchema = z.object({
  text: z.string().min(1).max(50000),
});

/** Client-facing text for each `saveNoteMedia` failure. */
const NOTE_MEDIA_ERRORS: Record<string, string> = {
  'invalid-data-url': 'Not a valid base64 data URL',
  'unsupported-type': 'Unsupported file type — images (PNG/JPEG/GIF/WebP/AVIF) and video (MP4/WebM/MOV/OGV) only',
  'too-large': `File exceeds the ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB limit`,
  'write-failed': 'Could not save the file',
};

const noteMediaSchema = z.object({
  name: z.string().max(255).default(''),
  // Bytes arrive base64 in a data URL; `express.json` is configured at 50mb and
  // `saveNoteMedia` enforces MAX_MEDIA_BYTES on the decoded buffer.
  dataUrl: z.string().min(1).max(40 * 1024 * 1024),
});

const agendaCreateSchema = z.object({
  /** Chosen by the client, so a second try after a lost answer does not add the task twice. */
  id: z.string().uuid().optional(),
  title: z.string().min(1).max(500),
  description: z.string().max(5000).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  tags: z.array(z.string().max(100)).max(20).default([]),
  dueDate: z.string().optional(),
  // The room it is filed under (Dec 18 2026): one of this Mac's room ids (src/lib/agendaRooms.ts).
  roomId: z.string().min(1).max(200).optional(),
  // The task it sits under (Dec 19 2026), any depth: see agendaParentProblem.
  parentId: z.string().min(1).max(200).optional(),
});

/** A paired computer's id in an agenda link (remote-computers.md): plain text, capped. */
const AGENDA_COMPUTER_ID = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const agendaUpdateSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(5000).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  tags: z.array(z.string().max(100)).max(20).optional(),
  dueDate: z.string().nullable().optional(),
  completed: z.boolean().optional(),
  focused: z.boolean().optional(),
  // Superfocus (Dec 15 2026): one task at a time; see agendaTaskChanges.ts.
  superfocused: z.boolean().optional(),
  // In progress and the dragged place (Dec 8 2026): see agendaTaskChanges.ts.
  started: z.boolean().optional(),
  // Reviewing and the line about its step (Dec 29 2026): see agendaTaskChanges.ts.
  reviewing: z.boolean().optional(),
  statusNote: z.string().max(200).nullable().optional(),
  // The session that wrote it, from this computer only; and an Undo's "put back the note completing it cleared".
  noteBy: z.string().min(1).max(200).optional(),
  keepNote: z.boolean().optional(),
  order: z.number().finite().nullable().optional(),
  // Session links (Dec 2 2026), one at a time: see agendaTaskChanges.ts.
  // Another paired computer's session (Dec 8 2026): its computer's id and name come with it.
  linkSession: z.object({
    sessionId: z.string().min(1).max(200),
    title: z.string().min(1).max(120),
    computerId: AGENDA_COMPUTER_ID.optional(),
    computer: z.string().min(1).max(120).optional(),
  }).strict().optional(),
  unlinkSession: z.union([
    z.string().min(1).max(200),
    z.object({ sessionId: z.string().min(1).max(200), computerId: AGENDA_COMPUTER_ID.optional() }).strict(),
  ]).optional(),
  // File it under one of this Mac's rooms (Dec 18 2026), or null for Ungrouped.
  roomId: z.string().min(1).max(200).nullable().optional(),
  // Move it under another task (Dec 19 2026), or null for the top level.
  parentId: z.string().min(1).max(200).nullable().optional(),
});

/** The rooms this request's device may see: every room on this Mac, else what GET /rooms shows it (roomsViewFor). */
function agendaRoomIdsFor(req: Request): (roomId: string) => boolean {
  if (requestIsLocal(req)) return () => true;
  const ids = new Set(roomsViewFor(currentRooms(), hasFullComputer(req), getSession).map((r) => r.id));
  return (roomId) => ids.has(roomId);
}

/** A note's writer that a remote device may see: a shared session, or one that was shared when it was archived. */
function mayReadNoteOf(req: Request, sessionId: string): boolean {
  const session = getSession(sessionId);
  return session ? requestSees(req, session) : db.isSharedArchivedRow(sessionId);
}

const heldNotes = createHeldNotes();

/** The tasks as this request's device may read them: links and rooms it may see only (agendaForClient). */
function agendaView(tasks: AgendaTask[], req: Request): AgendaTask[] {
  return agendaForClient(tasks, requestIsLocal(req), (sid) => requestSees(req, getSession(sid)), agendaRoomIdsFor(req), (sid) => mayReadNoteOf(req, sid));
}

/** The room snapshot a `roomId` names now, null for Ungrouped, or 'unknown' for an id this Mac has no room for. */
function agendaRoomFor(roomId: string | null | undefined, req: Request): AgendaTaskRoom | null | undefined | 'unknown' {
  if (roomId === undefined) return undefined;
  if (roomId === null) return null;
  // A remote device may file only under a room it can see: a hidden one reads as unknown, as a made-up id does.
  if (!agendaRoomIdsFor(req)(roomId)) return 'unknown';
  return agendaRoomRef(currentRooms(), roomId) ?? 'unknown';
}

/** Helper: validate body with a Zod schema, send 400 on failure */
function validateBody<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (!result.success) {
    const msg = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
    res.status(400).json({ success: false, error: msg });
    return null;
  }
  return result.data;
}

// ---- Rate Limiting (in-memory, no external deps) ----

interface RateLimitBucket {
  count: number;
  windowStart: number;
}

// Sliding window rate limiter: tracks request counts per key per second
const rateLimitBuckets = new Map<string, RateLimitBucket>();

function isRateLimited(key: string, maxPerSecond: number): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || now - bucket.windowStart > 1000) {
    rateLimitBuckets.set(key, { count: 1, windowStart: now });
    return false;
  }
  bucket.count++;
  return bucket.count > maxPerSecond;
}

// Clean up stale rate limit buckets every 30s
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateLimitBuckets) {
    if (now - bucket.windowStart > 5000) {
      rateLimitBuckets.delete(key);
    }
  }
}, 30000);

// Concurrent request limiter for summarize endpoint
let activeSummarizeRequests = 0;
const MAX_CONCURRENT_SUMMARIZE = 2;

// Terminal creation caps live in ./terminalCapacity.ts (session budget vs
// absolute PTY ceiling — ops shells must not consume session slots).

/**
 * Hook ingestion rate limit middleware (applied to hookRouter externally).
 * Limits to 100 requests/sec per IP.
 */
export function hookRateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (isRateLimited(`hook:${ip}`, 100)) {
    res.status(429).json({ success: false, error: 'Hook rate limit exceeded (100/sec)' });
    return;
  }
  next();
}

// Hook performance stats
router.get('/hook-stats', (_req: Request, res: Response) => {
  res.json(getHookStats());
});

router.post('/hook-stats/reset', (_req: Request, res: Response) => {
  resetHookStats();
  res.json({ ok: true });
});

// Set the terminal scrollback replay buffer size (bytes) for newly created
// terminals. Pushed from the browser when the ADVANCED setting loads or changes.
// The value is clamped on the backend, so a bad value can't allocate gigabytes.
const terminalBufferSchema = z.object({ bytes: z.number().finite() });
// `mode` since Nov 27 2026; `enabled` is the older desktop window's switch (true = busy).
const keepAwakeSchema = z.union([
  z.object({ mode: z.enum(KEEP_AWAKE_MODES) }).strict(),
  z.object({ enabled: z.boolean() }).strict(),
]);

const keepAwakeState = () => ({
  mode: keepAwake.getMode(),
  enabled: keepAwake.isEnabled(),
  awake: keepAwake.isAwake(),
  /** Awake and really held: false when the platform helper should hold but stopped (see the server log). */
  holding: keepAwake.isHolding(),
  /** Chosen and saved on this computer; false = never chosen (off by default). */
  saved: serverConfig.keepAwake !== undefined,
});

/**
 * Keep this computer awake (AASC-16; three modes and saved since Nov 27 2026). This computer only: it
 * changes how the machine sleeps, which no remote device may decide but a phone with Full control.
 * The mode is saved in server-config.json so a server with no window keeps it across restarts.
 */
router.get('/config/keep-awake', requireMacManager, (_req: Request, res: Response) => {
  res.json({ success: true, data: keepAwakeState() });
});

router.post('/config/keep-awake', requireMacManager, (req: Request, res: Response) => {
  const body = validateBody(keepAwakeSchema, req.body, res);
  if (!body) return;
  // The older switch's on (a desktop window, a central's aasc_set_keep_awake) never lowers Always to busy.
  const mode = 'mode' in body ? body.mode : !body.enabled ? 'off' : keepAwake.getMode() === 'always' ? 'always' : 'busy';
  try {
    saveServerConfigKeys(SERVER_CONFIG_PATH, { keepAwake: mode });
    serverConfig.keepAwake = mode;
  } catch (err) {
    log.error('keep-awake', `Could not save the keep-awake setting: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ success: false, error: 'Couldn’t save the setting. Check that AASC can write its settings folder.' });
    return;
  }
  keepAwake.setMode(mode);
  res.json({ success: true, data: keepAwakeState() });
});

/**
 * The Mac only, like keep-awake: it sizes every terminal this machine creates. Every client used to push its
 * own Settings value on start-up, so a second device silently reset the Mac's buffer (e2e run 5, F4).
 */
router.post('/config/terminal-buffer', requireLocalOnly, (req: Request, res: Response) => {
  const body = validateBody(terminalBufferSchema, req.body, res);
  if (!body) return;
  const applied = setReplayBufferBytes(body.bytes);
  res.json({ success: true, data: { bytes: applied } });
});

// Full reset — broadcast to all connected browsers to clear their IndexedDB
router.post('/reset', async (_req: Request, res: Response) => {
  const { broadcast } = await import('./wsManager.js');
  broadcast({ type: WS_TYPES.CLEAR_BROWSER_DB });
  res.json({ ok: true, message: 'Browser DB clear signal sent' });
});

// MQ reader stats
router.get('/mq-stats', (_req: Request, res: Response) => {
  res.json(getMqStats());
});

// ---- Hook Density Management ----

const CLAUDE_SETTINGS_PATH = join(homedir(), '.claude', 'settings.json');
const CODEX_CONFIG_PATH = join(homedir(), '.codex', 'config.toml');
const INSTALL_HOOKS_SCRIPT = join(__apiDirname, '..', 'hooks', 'install-hooks.js');
const HOOK_PATTERN = 'dashboard-hook';

function inferHookDensity(installedEvents: string[], densityEvents: Record<string, string[]>): string {
  if (installedEvents.length === 0) return 'off';
  for (const [density, expected] of Object.entries(densityEvents)) {
    if (
      installedEvents.length === expected.length &&
      expected.every(e => installedEvents.includes(e))
    ) {
      return density;
    }
  }
  return 'custom';
}

function findCodexHookEvents(toml: string): string[] {
  const installed: string[] = [];
  const lines = toml.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const eventMatch = lines[i].trim().match(/^\[\[hooks\.([A-Za-z0-9_]+)\]\]$/);
    if (!eventMatch) continue;

    const event = eventMatch[1];
    const block = [lines[i]];
    i++;
    while (
      i < lines.length &&
      !/^\s*\[\[hooks\.[A-Za-z0-9_]+\]\]\s*$/.test(lines[i]) &&
      !/^\s*\[[^\[]/.test(lines[i])
    ) {
      block.push(lines[i]);
      i++;
    }
    i--;

    if (CODEX_HOOK_EVENTS.includes(event) && block.some(line => line.includes(HOOK_PATTERN))) {
      installed.push(event);
    }
  }
  return installed;
}

function readEnabledClis(): string[] {
  return Array.isArray(serverConfig.enabledClis) && serverConfig.enabledClis.length > 0
    ? serverConfig.enabledClis
    : ['claude'];
}

// Get current hooks status from ~/.claude/settings.json
router.get('/hooks/status', (_req: Request, res: Response) => {
  try {
    let claudeSettings: Record<string, unknown> = {};
    try {
      claudeSettings = JSON.parse(readFileSync(CLAUDE_SETTINGS_PATH, 'utf8'));
    } catch { /* file doesn't exist yet */ }

    const hooks = (claudeSettings.hooks || {}) as Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
    const installedEvents = ALL_CLAUDE_HOOK_EVENTS.filter(event =>
      hooks[event]?.some(group => group.hooks?.some(h => h.command?.includes(HOOK_PATTERN)))
    );

    const claudeDensity = inferHookDensity(installedEvents, DENSITY_EVENTS);

    let codexToml = '';
    try { codexToml = readFileSync(CODEX_CONFIG_PATH, 'utf8'); } catch { /* file doesn't exist yet */ }
    const codexEvents = codexToml ? findCodexHookEvents(codexToml) : [];
    const codexLegacyNotify = /^\s*notify\s*=.*dashboard-hook/m.test(codexToml);
    const codexDensity = inferHookDensity(codexEvents, CODEX_DENSITY_EVENTS);

    const opencodeInstalled = opencodePluginInstalled();
    const agyEvents: string[] = readAgyHookEvents();

    const enabledClis = readEnabledClis();
    const installed = enabledClis.some(cli => {
      if (cli === 'claude') return installedEvents.length > 0;
      if (cli === 'codex') return codexEvents.length > 0;
      if (cli === 'opencode') return opencodeInstalled;
      if (cli === 'antigravity') return agyEvents.length > 0;
      return false;
    });

    res.json({
      installed,
      density: claudeDensity !== 'off' ? claudeDensity : codexDensity,
      events: installedEvents,
      enabledClis,
      clis: {
        claude: { installed: installedEvents.length > 0, density: claudeDensity, events: installedEvents },
        codex: {
          installed: codexEvents.length > 0,
          density: codexDensity,
          events: codexEvents,
          legacyNotify: codexLegacyNotify,
        },
        opencode: { installed: opencodeInstalled, density: opencodeInstalled ? 'medium' : 'off', events: [] },
        antigravity: { installed: agyEvents.length > 0, density: agyEvents.length > 0 ? 'medium' : 'off', events: agyEvents },
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Hook status check failed: ${msg}`);
    res.status(500).json({ error: 'Failed to check hook status' });
  }
});

// Install hooks with specified density
router.post('/hooks/install', (req: Request, res: Response) => {
  const body = validateBody(hookInstallSchema, req.body, res);
  if (!body) return;
  const { density } = body;
  const enabledClis = body.enabledClis?.length ? body.enabledClis : readEnabledClis();
  // An explicit agent list is the user's choice (Settings → Hooks): keep it, so the server's startup
  // installer and the launch menus (GET /api/config) follow it. Claude stays first when chosen.
  if (body.enabledClis?.length) {
    try {
      const next = [...new Set(body.enabledClis)];
      saveServerConfigKeys(SERVER_CONFIG_PATH, { enabledClis: next });
      serverConfig.enabledClis = next;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn('api', `hooks/install: enabledClis not saved: ${msg}`);
    }
  }

  // Run install-hooks.js with --density flag
  execFile('node', [INSTALL_HOOKS_SCRIPT, '--density', density, '--clis', enabledClis.join(',')], { timeout: 15000 }, (err, stdout, stderr) => {
    if (err) {
      log.error('api', `hooks/install failed: ${err.message}`);
      res.status(500).json({ success: false, error: err.message, stdout, stderr });
      return;
    }
    log.info('api', `hooks/install: ${stdout.trim()}`);
    res.json({ ok: true, density, enabledClis, events: DENSITY_EVENTS[density as keyof typeof DENSITY_EVENTS], output: stdout });
  });
});

// Uninstall all dashboard hooks
router.post('/hooks/uninstall', (_req: Request, res: Response) => {
  // Run install-hooks.js with --uninstall flag
  execFile('node', [INSTALL_HOOKS_SCRIPT, '--uninstall'], { timeout: 15000 }, (err, stdout, stderr) => {
    if (err) {
      log.error('api', `hooks/uninstall failed: ${err.message}`);
      res.status(500).json({ success: false, error: err.message, stdout, stderr });
      return;
    }
    log.info('api', `hooks/uninstall: ${stdout.trim()}`);
    res.json({ ok: true, output: stdout });
  });
});

// ---- Session Control Endpoints ----

// Clear all sessions — kill terminals and remove from memory.
// MUST be registered before parameterized /sessions/:id routes to avoid
// Express matching "clear-all" as a session ID.
router.post('/sessions/clear-all', async (req: Request, res: Response) => {
  try {
    // GUARD — this endpoint kills every PTY and deletes every session. Its only
    // production caller is `importSnapshot`, i.e. the opening move of a workspace
    // restore. Any OTHER caller reaching it while sessions are live is the bug
    // this guard exists for: a second device (phone, tablet, another browser)
    // running `useWorkspaceAutoLoad` and wiping the workspace the first device is
    // actively using. Refuse unless the caller owns the restore claim — or the
    // server has nothing to lose (cold start, 0 live sessions).
    //
    // The claim check is deliberately NOT "is this a known device": an attacker
    // or a stale client would pass that. Only the single device the server
    // granted the restore to may destroy state.
    //
    // `replace` is a person's own answer to "Close them and import" (Header.tsx), on this Mac (requireLocalOnly):
    // after that there is nothing left to guard against. An automatic restore never sends it.
    const live = liveSessionCount();
    const confirmed = (req.body as { replace?: unknown } | undefined)?.replace === true;
    if (live > 0 && !confirmed && !presence.holdsRestoreClaim(clientIdFromRequest(req))) {
      const owner = presence.getRestoreClaim();
      log.warn(
        'api',
        `Blocked clear-all from "${clientLabelFromRequest(req)}" — ${live} live session(s); ` +
          `restore is owned by ${owner ? `"${owner.label}"` : 'nobody'}`,
      );
      res.status(409).json({
        ok: false,
        error: 'workspace-in-use',
        liveSessions: live,
        by: owner?.label ?? null,
      });
      return;
    }

    const { removed, savedOutputs } = clearAllSessions();
    // Broadcast clearBrowserDb so browsers clear their IndexedDB mirror —
    // unless the caller is the workspace-import flow, which racing against
    // new SESSION_UPDATE messages would otherwise wipe the freshly-rebuilt
    // sessions in the browser's IndexedDB mirror.
    const suppressBroadcast = req.body && req.body.suppressBroadcast === true;
    if (!suppressBroadcast) {
      try {
        const { broadcast } = await import('./wsManager.js');
        broadcast({ type: WS_TYPES.CLEAR_BROWSER_DB });
      } catch { /* ignore */ }
    }
    log.info('api', `Cleared all sessions: ${removed} removed, ${savedOutputs.length} output buffers saved${suppressBroadcast ? ' (broadcast suppressed)' : ''}`);
    res.json({ ok: true, removed, savedOutputs });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Clear all sessions failed: ${msg}`);
    res.status(500).json({ ok: false, error: msg });
  }
});

/**
 * Resume a session that is only in the HISTORY (SQLite), not in the live store: a new card on a new
 * terminal in its project folder, running the CLI's own resume command, launched the way the saved
 * conversation last ran (`historyResume.ts`). The Mac only: `requireVisibleSession` already refused a
 * remote device, to which a session the live store doesn't hold is unknown.
 */
async function resumeFromHistory(sessionId: string, req: Request, res: Response, ask: HistoryAsk | null): Promise<void> {
  const row = db.getSessionRow(sessionId);
  if (!row) { res.status(404).json({ error: 'Session not found' }); return; }

  const plan = await planHistoryResume(sessionId, row.project_path || '');
  if (!plan) {
    res.status(409).json({ error: 'No saved Claude or Codex conversation for this session, so there is nothing to resume.', code: 'NO_CONVERSATION' });
    return;
  }
  // Where it was launched (the folder `claude --resume` finds it from), else its last folder.
  const workingDir = ask ? historyFolder(plan, row.project_path) : plan.workingDir || row.project_path || homedir();
  const refusal = ask && (await historyAskRefusal(sessionId, ask, plan, workingDir, row.title ?? ''));
  if (refusal) { res.status(409).json({ error: 'That session cannot be resumed as asked.', code: refusal }); return; }
  if (!existsSync(workingDir)) {
    res.status(409).json({ error: `Its project folder no longer exists: ${workingDir}` });
    return;
  }
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) { res.status(429).json({ error: capacity.error }); return; }

  const title = row.title || undefined;
  const archiveRoom = readArchiveRoom(row.archive_room);
  const command = ask ? historyCommand(ask.cli, ask.permissionMode, ask.codex) : plan.command;
  const resumeCmd = ask
    ? command && historyLine(sessionId, command, plan, row.title)
    : buildResumeCommand({
      sshCommand: plan.command,
      sshConfig: { command: plan.command },
      permissionMode: plan.permissionMode,
      title,
      model: plan.model,
      effortLevel: plan.effortLevel,
    }, sessionId);
  if (!command || !resumeCmd) { res.status(400).json({ error: 'Invalid session ID or mode' }); return; }
  const config: TerminalConfig = {
    host: 'localhost', workingDir, command, sessionTitle: title, model: plan.model, effortLevel: plan.effortLevel,
    ...(wasHandsOff(sessionId) ? { handsOff: true } : {}),
    ...(ask?.permissionMode ? { permissionMode: ask.permissionMode } : {}),
    ...(ask?.pinned ? { pinned: true } : {}),
    ...(ask?.remark ? { remark: ask.remark } : {}),
    ...(ask?.autoConfirmTrust === false ? { autoConfirmTrust: false as const } : {}),
    // Dec 19 2026 (plan D12): an archived session that was shared comes back shared, so the device that resumed it sees it.
    ...(row.archived_at != null && row.remote_visible === 1 ? { remoteVisible: true } : {}),
  };

  try {
    // As workspace restore resumes (POST /terminals): a blank shell, since the resume line's `||` can't
    // pass launch validation, with `deferredLaunch` so createTerminal still registers this terminal's
    // pending link and another session's hooks in the same folder can't take the new card.
    const terminalId = await createTerminal({ ...config, command: '', deferredLaunch: true }, null);
    await createTerminalSession(terminalId, config);
    // Until the CLI's SessionStart re-keys the card to this id, the id names the new card (as workspace
    // restore aliases `originalSessionId`): a second click finds it running instead of opening a second
    // copy of the same conversation.
    registerSessionAlias(sessionId, terminalId);
    if (ask) setLaunchResumeId(terminalId, sessionId);
    const creator = clientIdFromRequest(req);
    if (creator) presence.noteControlActivity(terminalId, creator);
    writeWhenReady(terminalId, `${resumeCmd}\r`);
    maybeInjectUltracode(terminalId, plan.effortLevel, resumeCmd);
    // Resumed: no longer archived. The room it is going back to goes with the reply (`archiveRoom`). Best-effort:
    // the new card is already running, so a failed write must not turn this into an error.
    if (row.archived_at != null) {
      try {
        db.clearSessionArchive(sessionId);
      } catch (e: unknown) {
        log.warn('api', `Could not clear the archive mark of ${sessionId.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    log.info('api', `History resume: ${sessionId.slice(0, 8)} → terminal ${terminalId.slice(0, 16)} (${resumeCmd.slice(0, 120)}${resumeCmd.length > 120 ? '…' : ''})`);
    res.json({ ok: true, terminalId, cli: plan.cli, newTerminal: true, ...(archiveRoom ? { archiveRoom } : {}) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `History resume failed: ${msg}`);
    res.status(500).json({ error: 'Failed to create new terminal' });
  }
}

/** The room an archived row came from, or null (none, or not readable). */
function readArchiveRoom(raw: string | null | undefined): db.ArchiveRoom | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<db.ArchiveRoom>;
    return typeof v.id === 'string' && v.id ? { id: v.id, name: String(v.name ?? ''), path: String(v.path ?? '') } : null;
  } catch {
    return null;
  }
}

/** Was it hands-off when it last ran? Not known counts as not, for the person's own resume. */
function wasHandsOff(sessionId: string): boolean {
  try {
    return sessionLaunchOf(sessionId)?.handsOff === true;
  } catch {
    return false;
  }
}

/** Why a central's resume, judged and allowed a moment ago, does not go ahead now; null when it does. */
async function historyAskRefusal(
  sessionId: string,
  ask: HistoryAsk,
  plan: NonNullable<Awaited<ReturnType<typeof planHistoryResume>>>,
  workingDir: string,
  title: string,
): Promise<'REFUSED' | 'CHANGED' | 'RUNNING' | null> {
  try {
    const launch = sessionLaunchOf(sessionId);
    if (launch && (launch.handsOff || launch.kind !== 'session')) return 'REFUSED';
    if (await historyDeps().wasCentral(sessionId)) return 'REFUSED';
  } catch {
    return 'REFUSED';
  }
  if (plan.cli !== ask.cli || plan.fileId !== ask.fileId || workingDir !== ask.folder) return 'CHANGED';
  if (title !== ask.title || (plan.model ?? null) !== ask.model || (plan.effortLevel ?? null) !== ask.effort) return 'CHANGED';
  return (await processNames(sessionId)) === false ? null : 'RUNNING';
}

/** The card an open terminal resumed this conversation in, under another id (Session.launchResumeId). */
function cardResuming(conversationId: string): Session | null {
  const all = Object.values(getAllSessions());
  return all.find((s) => s.launchResumeId === conversationId && s.status !== SESSION_STATUS.ENDED && s.terminalId && isTerminalLive(s.terminalId)) ?? null;
}

/** History resumes going on, by conversation: a second one waits for the first, then finds its card. */
const historyResuming = new Map<string, Promise<void>>();

/** A workspace restore brings this conversation back: a history resume waits until that request has ended. */
function holdHistory(conversationId: string, res: Response): void {
  if (historyResuming.has(conversationId)) return;
  historyResuming.set(conversationId, new Promise<void>((done) => {
    res.once('close', () => {
      historyResuming.delete(conversationId);
      done();
    });
  }));
}

async function resumeHistoryOnce(sessionId: string, req: Request, res: Response, ask: HistoryAsk | null): Promise<void> {
  for (let before = historyResuming.get(sessionId); before; before = historyResuming.get(sessionId)) await before;
  const card = getSession(sessionId) ?? cardResuming(sessionId);
  if (card) { res.json({ ok: true, alreadyRunning: true, sessionId: card.sessionId }); return; }
  const run = resumeFromHistory(sessionId, req, res, ask);
  const settled = run.then(() => undefined, () => undefined);
  historyResuming.set(sessionId, settled);
  try {
    await run;
  } finally {
    historyResuming.delete(sessionId);
  }
}

// ---- Central sessions (server/mcp) through relaunches ----

/** A built-in session has one agent: an older card of its seat is not relaunched beside it. */
function refuseSeatHeld(session: Parameters<BuiltinSeats['heldElsewhere']>[0] | null | undefined, res: Response): boolean {
  if (!session || serverBuiltinSeats().heldElsewhere(session) === null) return false;
  res.status(409).json({ ok: false, error: 'This built-in session is already running in another card.' });
  return true;
}

/** Whether a terminal is open now. */
function isTerminalLive(terminalId: string): boolean {
  return getTerminals().some((t) => t.terminalId === terminalId);
}

/** A central's call (policy.ts), whose relaunches are judged before they reach a route. */
const fromCentralCall = (req: Request): boolean => str(req.headers['x-aasc-client-id']).startsWith(MCP_CLIENT_PREFIX);

/**
 * A central judged the card it named; folding a split pair first would relaunch the twin's command, folder and mode
 * instead. Refused: the person's own relaunch folds them.
 */
function refuseSplitCard(req: Request, id: string, res: Response): boolean {
  if (!fromCentralCall(req) || !hasSplitTwin(id)) return false;
  res.status(409).json({ ok: false, error: 'That session is split over two cards' });
  return true;
}

/** undefined: not a central's call. 'none': a central's, with no mode, so no Codex line. null: one that does not read. */
type CodexPin = CodexMode | 'none' | undefined | null;

/**
 * The Codex mode a central's relaunch names (server/mcp/codexMode.ts), put on every command the card stores: the line
 * builders below start from those, so both sides of a `||` carry it. Undefined for any other caller; null (refuse)
 * for a mode or a command that does not read.
 */
function codexPinOf(req: Request): CodexPin {
  if (!fromCentralCall(req)) return undefined;
  const asked: unknown = (req.body as { codex?: unknown } | undefined)?.codex;
  if (asked === undefined) return 'none';
  const parsed = codexPinSchema.safeParse(asked);
  return parsed.success ? parsed.data : null;
}

/** The card with its stored commands pinned to `mode`; null when one cannot be. The card itself is left as it is. */
function withCodexPin(session: Session, mode: CodexPin): Session | null {
  if (mode === undefined) return session;
  if (mode === null) return null;
  if (mode === 'none') {
    const commands = [session.startupCommand, session.sshCommand, session.sshConfig?.command];
    const codex = session.cliSource === 'codex' || commands.some((c) => typeof c === 'string' && agentKindOfCommand(c) === 'codex');
    return codex ? null : session;
  }
  const pin = (line: string | undefined): string | undefined | null => (line ? pinCodexCommand(line, mode) : line);
  const [startup, ssh, cfg] = [pin(session.startupCommand), pin(session.sshCommand), pin(session.sshConfig?.command)];
  if (startup === null || ssh === null || cfg === null || !(startup || ssh || cfg)) return null;
  return {
    ...session,
    startupCommand: startup,
    sshCommand: ssh,
    ...(session.sshConfig ? { sshConfig: { ...session.sshConfig, command: cfg } } : {}),
  } as Session;
}

const CODEX_PIN_REFUSED = { ok: false, error: 'That Codex session cannot be relaunched with the mode it was asked for' };

/** Who asks for a central's launch: this Mac or not, and the rooms this Mac has (a room central needs one). */
export function centralCaller(req: Request): CentralCaller {
  return {
    isLocal: requestIsLocal(req),
    roomExists: (roomId) => roomsService.current().some((room) => room.id === roomId),
    isTerminalLive,
  };
}

/** What a POST /terminals request that names a central asks for. */
type CentralAsk =
  | { kind: 'new'; input: CentralLaunchInput }
  | { kind: 'relaunch'; input: CentralLaunchInput & { centralId: string } }
  | { kind: 'plain'; centralId: string; reason: string };

/**
 * What a POST /terminals request that names a central asks for. Without an id, a NEW central (refused for a
 * remote device: only this Mac may start one). This Mac's own request may bring back any central id (a
 * restore: its snapshot can hold one no card has any more), as long as this AASC ran it (centralBook.ts). A remote device's may bring back only the
 * central of the card it restores (`originalSessionId`), when that card is one it can see, carries that
 * central and has no live terminal, and under that card's own kind and scope: an id taken on its word would
 * let it create a central, widen one or take one from a live session (Ruling 18). Any other id from a remote
 * device launches a plain session, never a refusal: a restore must not lose its card (Ruling 16), and the
 * same device may launch a plain session anyway.
 */
function centralAskOf(
  req: Request,
  requested: CentralLaunchInput,
  originalSessionId: string | undefined,
): CentralAsk {
  const { centralId } = requested;
  if (centralId === undefined) return { kind: 'new', input: requested };
  if (requestIsLocal(req)) {
    const held = centrals.byId(centralId) !== null || Object.values(getAllSessions()).some((s) => s.central?.centralId === centralId);
    if (!held && !mayBringBack(centralId)) return { kind: 'plain', centralId, reason: 'this AASC never ran it' };
    return { kind: 'relaunch', input: { ...requested, centralId } };
  }
  const card = originalSessionId === undefined ? null : getSession(originalSessionId);
  if (!card || card.central?.centralId !== centralId || !canSeeSession(false, card)) {
    return { kind: 'plain', centralId, reason: 'no card this device restores and can see carries it' };
  }
  if (card.terminalId && isTerminalLive(card.terminalId)) {
    return { kind: 'plain', centralId, reason: 'the card that carries it has a live terminal' };
  }
  return { kind: 'relaunch', input: { ...card.central } };
}

/**
 * The terminal the card `originalSessionId` left behind, for a request that brings that card back: its agent has
 * ended, it carries this central, and no other running card uses the terminal. Only its shell is left there, so the
 * central attached to it is the card's own to move (a pinned respawn, Jan 2 2027: two Globals came back plain,
 * refused over their own terminals). Null otherwise: a central that runs stays where it is.
 */
function leftBehindTerminal(originalSessionId: string | undefined, centralId: string): string | null {
  const card = originalSessionId === undefined ? null : getSession(originalSessionId);
  if (!card || card.status !== SESSION_STATUS.ENDED || card.central?.centralId !== centralId) return null;
  const terminalId = card.terminalId ?? card.lastTerminalId ?? null;
  if (terminalId === null) return null;
  const shared = Object.values(getAllSessions()).some((other) =>
    other.sessionId !== card.sessionId && other.status !== SESSION_STATUS.ENDED && other.terminalId === terminalId);
  return shared ? null : terminalId;
}

/**
 * How a workspace restore or a pinned respawn names the session it brings back in a log line: its saved id,
 * when that is shaped like one (the body's `originalSessionId` is not otherwise checked).
 */
function restoredSessionLabel(body: { originalSessionId?: string; resumeSessionId?: string }): string {
  const id = body.originalSessionId ?? body.resumeSessionId;
  return id !== undefined && /^[A-Za-z0-9_-]+$/.test(id) ? id : 'without a saved id';
}

// Resume an ended session — on its card, or from a HISTORY row (resumeFromHistory).
// `<cli> --resume <id>` first, falling back to a FRESH CLI (see buildResumeCommand).
router.post('/sessions/:id/resume', async (req: Request, res: Response) => {
  const requestedId = str(req.params.id);

  // Validate session ID format to prevent command injection (only allow UUID-like chars)
  if (!/^[a-zA-Z0-9_-]+$/.test(requestedId)) {
    res.status(400).json({ error: 'Invalid session ID format' });
    return;
  }

  if (refuseWhileRestarting(requestedId, res)) return;
  if (refuseSplitCard(req, requestedId, res)) return;
  // A split card resumes its twin's thread, as one card (sessionStore.healSplitCard).
  const sessionId = healSplitCard(requestedId);
  const session = getSession(sessionId);
  if (refuseSeatHeld(session, res)) return;
  // A central judged a card: what the history holds for that id was not judged.
  // Only with `history` in the body did a central judge, and the person allow, the history session.
  const central = fromCentralCall(req);
  const history: unknown = central ? (req.body as { history?: unknown } | undefined)?.history : undefined;
  const ask = history === undefined ? null : historyAskSchema.safeParse(history);
  if (ask?.success === false) { res.status(400).json({ error: 'Invalid history resume' }); return; }
  if (!session && central && !ask) { res.status(404).json({ error: 'Session not found' }); return; }
  if (!session) { await resumeHistoryOnce(sessionId, req, res, ask?.data ?? null); return; }

  const allTerminals = getTerminals();
  // Still running in its terminal: nothing to resume, and the line below would be typed into the
  // agent's own prompt and submitted (`codex resume '<id>' || codex` as a prompt). HISTORY offers
  // Resume on every row, live ones too.
  const liveTerminal = session.terminalId && allTerminals.some(t => t.terminalId === session.terminalId);
  if (session.status !== SESSION_STATUS.ENDED && liveTerminal) {
    res.json({ ok: true, alreadyRunning: true, sessionId: session.sessionId });
    return;
  }

  // A card came up meanwhile: what was judged and allowed is the history session, not this card.
  if (ask) { res.status(409).json({ error: 'That session has a card now', code: 'CHANGED' }); return; }

  const pinned = withCodexPin(session, codexPinOf(req));
  if (!pinned) { res.status(400).json(CODEX_PIN_REFUSED); return; }
  const resumeCmd = buildResumeCommand(pinned, resumableIdOf(session));
  const terminalExists = session.lastTerminalId && allTerminals.some(t => t.terminalId === session.lastTerminalId);

  if (terminalExists) {
    // A central (an `mcp:` caller) never types into a terminal that is still open (C-M7): whatever runs there now (an
    // `ssh`, an editor) would get the line. It is told so, and the person decides.
    if (str(req.headers['x-aasc-client-id']).startsWith(MCP_CLIENT_PREFIX)) {
      res.status(409).json({ ok: false, code: TERMINAL_OPEN_CODE, error: 'The session’s terminal is still open.' });
      return;
    }
    // Terminal still alive — send resume command to it
    const result = resumeSession(sessionId);
    if ('error' in result) { res.status(400).json({ error: result.error }); return; }

    // The person resumed it: a central's worker no more, in the terminal it keeps too.
    workers.release(result.terminalId, 'adopted');
    disownSession(result.terminalId);

    // Empty the shell's input line first (Ctrl-U, kill-line in zsh and bash). A CLI that exited fast leaves
    // xterm's late replies to its colour / cursor queries there as text ("1R10;rgb:…;rgb:…", Nov 2 2026), and
    // the line typed after them was glued on and failed. Its own write: the launch hooks below read the
    // line from its first word.
    writeToTerminal(result.terminalId, CLEAR_INPUT_LINE);
    // A central (server/mcp) resumed in its still-open shell is typed through the launch hooks, which put
    // its MCP flags on the line: its token is still valid and still in that shell's environment, so nothing
    // is minted. So is a Codex's, whose --no-daemon and --no-alt-screen buildResumeCommand took off: without them its
    // hooks reach no card and its output keeps no scrollback. Every other card's line is typed raw, as before.
    if (session.central || isAgendaFolder(session.projectPath) || commandStartsWithCli(resumeCmd, 'codex')) writeWhenReady(result.terminalId, `${resumeCmd}\r`);
    else writeToTerminal(result.terminalId, `${resumeCmd}\r`);
    maybeInjectUltracode(result.terminalId, session.effortLevel, resumeCmd);

    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_UPDATE, session: result.session });

    res.json({ ok: true, terminalId: result.terminalId });
    return;
  }

  // Terminal no longer exists — create a new one and run resume command
  const cfg = session.sshConfig;
  const isRemote = cfg && cfg.host && cfg.host !== 'localhost' && cfg.host !== '127.0.0.1';

  // For non-SSH (display-only) sessions, create a local terminal in the project directory
  if (!cfg || !cfg.username) {
    if (isRemote) {
      res.status(400).json({ error: 'No SSH config stored for this session — cannot reconnect to remote host' });
      return;
    }
  }

  try {
    // Create terminal with command='' to skip auto-launch (the resume command
    // contains || which can't pass shell metacharacter validation).
    // We write the command ourselves after the shell initializes.
    // The Automation mark (sessionHookLevel.ts) comes back with the agent.
    const baseConfig: TerminalConfig = cfg && cfg.username
      ? { ...cfg, workingDir: cfg.workingDir || '~', command: '', ...hookLevelConfigOf(session) }
      : { host: 'localhost', workingDir: session.projectPath || '~', command: '', ...hookLevelConfigOf(session) };
    // A central's card gets its central back in the new PTY, with a new token, or comes back as a plain
    // session when the central cannot be established again (Ruling 16).
    const plan = prepareCentralRelaunch(session, { command: resumeCmd, workingDir: baseConfig.workingDir || '~', remoteHost: !!isRemote }, centralCaller(req));
    const newConfig: TerminalConfig = plan.central ? { ...baseConfig, central: plan.central } : baseConfig;
    const newTerminalId = await spawnCentralTerminal(plan.central, () => createTerminal(newConfig, null));

    // Immediately consume the pendingLink that createTerminal registered.
    // The resume flow uses pendingResume (not pendingLinks) for session matching.
    // If we leave the pendingLink alive, ANY other Claude session in the same
    // working directory could match it via Priority 2 (tryLinkByWorkDir),
    // stealing the terminal and creating a duplicate card.
    consumePendingLink(newConfig.workingDir || session.projectPath || '');

    // Resumed as a plain session: the card is no central any more.
    if (plan.dropped !== undefined) clearSessionCentral(sessionId);
    // Update the REAL session and register pendingResume (no duplicate session)
    const result = reconnectSessionTerminal(sessionId, newTerminalId);
    if ('error' in result) {
      // The card is gone: a central's new terminal would hold a token nobody sees.
      discardCentralTerminal(plan.central, newTerminalId, closeTerminal);
      res.status(500).json({ error: result.error });
      return;
    }

    // Write the resume command once the shell is ready (prompt detected).
    // For remote sessions, export AGENT_MANAGER_TERMINAL_ID (SSH doesn't
    // forward env vars) and cd to workDir first.
    let prefix = '';
    if (isRemote) {
      prefix += `export AGENT_MANAGER_TERMINAL_ID='${newTerminalId}' && `;
      if (cfg?.workingDir) prefix += `cd '${cfg.workingDir}' && `;
    }
    writeWhenReady(newTerminalId, `${prefix}${resumeCmd}\r`);
    maybeInjectUltracode(newTerminalId, session.effortLevel, resumeCmd);

    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_UPDATE, session: result.session });

    res.json({ ok: true, terminalId: newTerminalId, newTerminal: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Resume with new terminal failed: ${msg}`);
    res.status(500).json({ error: 'Failed to create new terminal' });
  }
});

/** How a reconnect went: the card's new terminal, or the answer the route gives. */
export type ReconnectOutcome =
  | { ok: true; terminalId: string }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * A reconnect asked for again while one for the same card is under way, or this soon after one opened a terminal
 * that is still live, gets that one's terminal instead of a second (Nov 12 2026). Two callers can ask at once: the
 * browser's workspace restore after a server restart, and a phone prompt that starts the agent (promptRouter).
 */
export const RECONNECT_JOIN_MS = 15_000;
const reconnects = new Map<string, { promise: Promise<ReconnectOutcome>; settledAt: number | null; outcome: ReconnectOutcome | null }>();

/**
 * Open a new PTY for a card and start its agent in it: the stored line (SSH config or the captured startupCommand),
 * or the conversation a restored card resumed. The RECONNECT button, the workspace restore of a card that came back
 * without its PTY, and a phone prompt to a card whose agent isn't running all come here.
 */
export function reconnectCardTerminal(askedId: string, caller: CentralCaller, codex?: CodexPin): Promise<ReconnectOutcome> {
  // Follow an old id (term-* before the CLI re-keyed it) to the card, so every caller joins under one key: the restore
  // may still hold a saved id while the prompt route uses the current one.
  const requestedId = resolveSessionId(askedId) ?? askedId;
  if (isSessionRestarting(requestedId)) {
    return Promise.resolve({ ok: false, status: 409, body: { ok: false, success: false, error: 'This session is restarting — try again in a moment' } });
  }
  // A split card reconnects to its twin's thread, as one card (sessionStore.healSplitCard).
  const sessionId = healSplitCard(requestedId);
  const recent = reconnects.get(sessionId);
  if (recent) {
    if (recent.settledAt === null) return recent.promise;
    // Only while the card still runs in that terminal: a Restart since then gave it another.
    const joinable = recent.outcome?.ok === true && Date.now() - recent.settledAt < RECONNECT_JOIN_MS
      && isTerminalLive(recent.outcome.terminalId) && getSession(sessionId)?.terminalId === recent.outcome.terminalId;
    if (joinable) return recent.promise;
    reconnects.delete(sessionId);
  }
  const entry: { promise: Promise<ReconnectOutcome>; settledAt: number | null; outcome: ReconnectOutcome | null } = {
    promise: Promise.resolve({ ok: false, status: 500, body: {} }), settledAt: null, outcome: null,
  };
  entry.promise = openCardTerminal(sessionId, sessionId !== requestedId, caller, codex).then((outcome) => {
    entry.settledAt = Date.now();
    entry.outcome = outcome;
    if (!outcome.ok) reconnects.delete(sessionId);
    else setTimeout(() => { if (reconnects.get(sessionId) === entry) reconnects.delete(sessionId); }, RECONNECT_JOIN_MS).unref?.();
    return outcome;
  });
  reconnects.set(sessionId, entry);
  return entry.promise;
}

async function openCardTerminal(sessionId: string, healed: boolean, caller: CentralCaller, codex?: CodexPin): Promise<ReconnectOutcome> {
  const stored = getSession(sessionId);
  if (!stored) return { ok: false, status: 404, body: { error: 'Session not found' } };
  const session = withCodexPin(stored, codex);
  if (!session) return { ok: false, status: 400, body: CODEX_PIN_REFUSED };
  if (session.source !== 'ssh' && !session.startupCommand) {
    return { ok: false, status: 400, body: { error: 'Reconnect requires SSH config or a known startup command' } };
  }

  const cfg = session.sshConfig;

  try {
    if (cfg && cfg.username) {
      // SSH session: use stored SSH config.
      // Use command='' and write startupCommand after shell ready so that
      // the full original command (with all params) is preserved.
      // A central's stored command is typed with a bare claude / codex word (ps records Codex as its native
      // binary's path), so its MCP flags can be put on it; every other card's is typed as it was stored, except that
      // a Claude line's name is rebuilt, quoted, from the card's title (Ruling P3-36): ps printed `-n "x mcp add …"` as
      // loose words, and typed as they are `-n` takes `x` and claude runs `mcp add …`.
      const storedCmd = session.startupCommand || cfg.command || 'claude';
      // A restored card no hook has re-keyed yet resumes the conversation its restore resumed, not a fresh CLI.
      const launchCmd = reconnectResumeLine(session, healed)
        ?? relaunchLineOf(session.central ? bareCliCommand(storedCmd) : storedCmd, session.title);
      const isRemote = cfg.host && cfg.host !== 'localhost' && cfg.host !== '127.0.0.1';
      const baseConfig: TerminalConfig = { ...cfg, workingDir: cfg.workingDir || '~', command: '', ...hookLevelConfigOf(session) };
      // A central's card gets its central back in the new PTY, with a new token, or comes back as a plain
      // session when the central cannot be established again (Ruling 16).
      const plan = prepareCentralRelaunch(session, { command: launchCmd, workingDir: baseConfig.workingDir || '~', remoteHost: !!isRemote }, caller);
      const newConfig: TerminalConfig = plan.central ? { ...baseConfig, central: plan.central } : baseConfig;
      const newTerminalId = await spawnCentralTerminal(plan.central, () => createTerminal(newConfig, null));
      consumePendingLink(newConfig.workingDir || session.projectPath || '');

      // Reconnected as a plain session: the card is no central any more.
      if (plan.dropped !== undefined) clearSessionCentral(sessionId);
      const result = reconnectSessionTerminal(sessionId, newTerminalId);
      if ('error' in result) {
        // The card is gone: a central's new terminal would hold a token nobody sees.
        discardCentralTerminal(plan.central, newTerminalId, closeTerminal);
        return { ok: false, status: 500, body: { error: result.error } };
      }

      // Write the original command (with full params) once shell is ready.
      // For remote SSH, export AGENT_MANAGER_TERMINAL_ID first.
      let prefix = '';
      if (isRemote) {
        prefix += `export AGENT_MANAGER_TERMINAL_ID='${newTerminalId}' && `;
        if (cfg.workingDir) prefix += `cd '${cfg.workingDir}' && `;
      }
      writeWhenReady(newTerminalId, `${prefix}${launchCmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, launchCmd);

      const { broadcast } = await import('./wsManager.js');
      broadcast({ type: WS_TYPES.SESSION_UPDATE, session: result.session });

      return { ok: true, terminalId: newTerminalId };
    } else {
      // Non-SSH (hook-detected) session: create local terminal, write command after shell ready.
      // Use command='' to avoid shell metacharacter validation on the startup command.
      const baseConfig: TerminalConfig = {
        host: 'localhost',
        workingDir: session.projectPath || '~',
        command: '',
        ...hookLevelConfigOf(session),
      };
      // As above: a central's command with a bare claude / codex word, a Claude line's name rebuilt from the card's
      // title, and its central in the new PTY (or a plain session when the central cannot be established again).
      const storedCmd = session.startupCommand || 'claude';
      const cmd = reconnectResumeLine(session, healed)
        ?? relaunchLineOf(session.central ? bareCliCommand(storedCmd) : storedCmd, session.title);
      const plan = prepareCentralRelaunch(session, { command: cmd, workingDir: baseConfig.workingDir || '~', remoteHost: false }, caller);
      const newConfig: TerminalConfig = plan.central ? { ...baseConfig, central: plan.central } : baseConfig;
      const newTerminalId = await spawnCentralTerminal(plan.central, () => createTerminal(newConfig, null));
      consumePendingLink(newConfig.workingDir || session.projectPath || '');

      if (plan.dropped !== undefined) clearSessionCentral(sessionId);
      const result = reconnectSessionTerminal(sessionId, newTerminalId);
      if ('error' in result) {
        discardCentralTerminal(plan.central, newTerminalId, closeTerminal);
        return { ok: false, status: 500, body: { error: result.error } };
      }

      writeWhenReady(newTerminalId, `${cmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, cmd);

      const { broadcast } = await import('./wsManager.js');
      broadcast({ type: WS_TYPES.SESSION_UPDATE, session: result.session });

      return { ok: true, terminalId: newTerminalId };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Reconnect terminal failed: ${msg}`);
    return { ok: false, status: 500, body: { error: 'Failed to reconnect terminal' } };
  }
}

// Reconnect an ended session's terminal — creates a new PTY and links it
// to the existing session. Used by the RECONNECT button in the detail panel.
// Works for SSH sessions (using stored sshConfig) and hook-detected sessions
// that have a captured startupCommand.
router.post('/sessions/:id/reconnect-terminal', async (req: Request, res: Response) => {
  if (refuseSplitCard(req, resolveSessionId(str(req.params.id)) ?? str(req.params.id), res)) return;
  if (refuseSeatHeld(getSession(str(req.params.id)), res)) return;
  const outcome = await reconnectCardTerminal(str(req.params.id), centralCaller(req), codexPinOf(req));
  if (!outcome.ok) {
    res.status(outcome.status).json(outcome.body);
    return;
  }
  res.json({ ok: true, terminalId: outcome.terminalId });
});

// Restart the agent in this card's terminal: stop it, open a fresh PTY in the same
// place and resume the same session in it (same id, title, model, effort). The
// terminal toolbar's Restart button. See sessionRestart.ts for the ordering rules.
router.post('/sessions/:id/restart-terminal', async (req: Request, res: Response) => {
  const body = validateBody(restartSessionSchema, req.body, res);
  if (!body) return;
  if (body.permissionMode && getTokenDeviceId(extractToken(req)) !== null && !hasFullControl(req)) {
    log.warn('api', 'Refused a restart in bypass mode from a paired phone');
    res.status(403).json({ ok: false, code: 'FULL_CONTROL', error: 'A phone can’t turn on Bypass permissions' });
    return;
  }
  const requestedId = str(req.params.id);
  // Same guard as /resume: the id ends up inside a shell command line.
  if (!/^[a-zA-Z0-9_-]+$/.test(requestedId)) {
    res.status(400).json({ ok: false, error: 'Invalid session ID format' });
    return;
  }
  const session = getSession(requestedId);
  if (!session) { res.status(404).json({ ok: false, error: 'Session not found' }); return; }
  if (refuseSeatHeld(session, res)) return;
  // The id that is typed is the card's own (an alias may have been followed above), so check that one too.
  if (!/^[a-zA-Z0-9_-]+$/.test(session.sessionId)) {
    res.status(400).json({ ok: false, error: 'Invalid session ID format' });
    return;
  }

  // A Claude/Codex card whose id is not a real CLI session id yet (no hook has reported one) can only be
  // relaunched blank: `buildResumeCommand` drops `--resume`. "Same session" would be a lie, so refuse.
  // A restored card still keyed by its terminal id resumes the session its restore resumed (a Codex
  // sends no hook on `codex resume` until its first prompt).
  const resumeId = resumableIdOf(session);
  const launchCommand = session.startupCommand || session.sshCommand || session.sshConfig?.command || '';
  const restartKind = agentKindOfCommand(launchCommand);
  const noResumableId = (restartKind === 'opencode' || restartKind === 'antigravity')
    ? extraAgentResumeLine(restartKind, resumeId) === null
    : (commandStartsWithCli(launchCommand, 'claude') || commandStartsWithCli(launchCommand, 'codex'))
      && !CLAUDE_SESSION_UUID_RE.test(resumeId);
  // A Codex with no prompts yet has no conversation to lose (its first prompt sends a hook), so a fresh relaunch is
  // the same session (Dec 11 2026: the Formatted view's start card restarts a Codex that failed to start). So has a
  // new OpenCode or Antigravity whose hooks reach this card; a Claude card stays refused (restartGuard.ts).
  if (noResumableId && !relaunchLosesNothing(session, launchCommand, { enabledClis: readEnabledClis(), isLocalHost })) {
    res.status(409).json({ ok: false, error: noSessionIdError(restartKind) });
    return;
  }

  if (body.permissionMode && !commandStartsWithCli(launchCommand, 'claude')) {
    res.status(400).json({ ok: false, error: 'Only a Claude session has this run mode' });
    return;
  }
  const pinned = withCodexPin(session, codexPinOf(req));
  if (!pinned) { res.status(400).json(CODEX_PIN_REFUSED); return; }
  const relaunched = body.permissionMode
    ? { ...pinned, permissionMode: body.permissionMode, startupCommand: launchCommand.replace(/\s+--permission-mode(?:\s+|=)\S+/gu, '') }
    : pinned;
  try {
    const outcome = await restartSessionTerminal(
      session.sessionId,
      buildResumeCommand(relaunched, resumeId),
      centralCaller(req),
    );
    if (!outcome.ok) {
      res.status(outcome.status).json({ ok: false, error: outcome.error });
      return;
    }
    res.json({ ok: true, terminalId: outcome.terminalId });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Restart terminal failed: ${msg}`);
    res.status(500).json({ ok: false, error: 'Failed to restart the session' });
  }
});

// Make Global Central (Jan 2 2027, mcp/promote.ts): the session is relaunched on its own card, resuming the same
// conversation, as a new Global central. Like every NEW central, only this Mac may ask for one, and a central never may.
router.post('/sessions/:id/make-global-central', async (req: Request, res: Response) => {
  // Before the body is read, as in POST /terminals. Lower-cased: the header's value is the caller's own.
  if (str(req.headers['x-aasc-client-id']).toLowerCase().startsWith(MCP_CLIENT_PREFIX)) {
    log.warn('api', 'Refused to make a session a central for a central');
    res.status(403).json({ ok: false, code: 'CENTRAL_FROM_CENTRAL', error: 'A central session cannot make another session a central.' });
    return;
  }
  if (!requestIsLocal(req)) {
    res.status(403).json({ ok: false, error: CENTRAL_LOCAL_ONLY });
    return;
  }
  // An explicit JSON body, like restart's: it needs a preflight, so no web page can fire it.
  const body = validateBody(confirmedSchema, req.body, res);
  if (!body) return;
  const session = getSession(str(req.params.id));
  if (!session) { res.status(404).json({ ok: false, error: 'Session not found' }); return; }
  if (refuseSeatHeld(session, res)) return;
  // For a fork, the conversation it has of its own, never the one it was forked from.
  const known = session.isFork ? forkParentIdOf(session) : resumableIdOf(session);
  const resumeId = session.isFork && known === session.originSessionId ? null : known;
  if (!/^[a-zA-Z0-9_-]+$/.test(session.sessionId) || (resumeId !== null && !/^[a-zA-Z0-9_-]+$/.test(resumeId))) {
    res.status(400).json({ ok: false, error: 'Invalid session ID format' });
    return;
  }
  // Sharing a session gave other devices that one session, never the reach it is about to get: it stops before the
  // new agent starts, and comes back if it does not. The person may share the central afterwards, as any session.
  // The same for teams: a grant over its folder or room would let members steer every session through it.
  const shared = session.remoteVisible === true;
  const teamPrivate = session.groupPrivate === true;
  let giveBack = false;
  try {
    const plan = await planPromotion(session, resumeId, {
      heldByAnotherCard: (id) => Object.values(getAllSessions()).some((s) => s.sessionId === id && id !== session.sessionId),
      isTerminalLive,
      isLocalHost,
      losesNothing: (card, line) => relaunchLosesNothing(card, line, { enabledClis: readEnabledClis(), isLocalHost }),
      canResumeById: (line, id) => {
        const kind = agentKindOfCommand(line);
        return (kind === 'opencode' || kind === 'antigravity') && extraAgentResumeLine(kind, id) !== null;
      },
    });
    if (!plan.ok) { res.status(plan.status).json({ ok: false, error: plan.error }); return; }
    if (shared) stopSharing(session.sessionId);
    setSessionGroupPrivate(session.sessionId, true);
    giveBack = true;
    const resumed = plan.workingDir === undefined ? session : { ...session, projectPath: plan.workingDir };
    const outcome = await restartSessionTerminal(
      session.sessionId,
      bareCliCommand(buildResumeCommand(resumed, plan.resumeId)),
      centralCaller(req),
      { makeGlobalCentral: true, workingDir: plan.workingDir },
    );
    if (!outcome.ok) { res.status(outcome.status).json({ ok: false, error: outcome.error }); return; }
    giveBack = false;
    log.info('mcp', `Session ${session.sessionId.slice(0, 8)} is now Global central ${outcome.session.central?.centralId ?? '?'}`);
    res.json({ ok: true, terminalId: outcome.terminalId, central: outcome.session.central, ...(shared ? { unshared: true } : {}) });
  } catch (err: unknown) {
    log.error('api', `Make Global central failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ ok: false, error: 'Failed to make the session a Global central' });
  } finally {
    if (giveBack) {
      if (shared && getSession(session.sessionId)?.remoteVisible === false) setVisibleEverywhere(session.sessionId, true);
      setSessionGroupPrivate(session.sessionId, teamPrivate);
    }
  }
});

// Switch agent (Dec 11 2026, agentSwitch.ts): restart the card's terminal on another CLI. The handoff file is written
// first (from the card as it is now), and its one-line prompt comes back for the client to send once the agent is up.
router.post('/sessions/:id/switch-agent', async (req: Request, res: Response) => {
  const body = validateBody(switchAgentSchema, req.body, res);
  if (!body) return;
  const session = getSession(str(req.params.id));
  if (!session) { res.status(404).json({ ok: false, error: 'Session not found' }); return; }
  if (refuseSeatHeld(session, res)) return;
  const refused = switchRefusal(session, body.to, readEnabledClis());
  if (refused) { res.status(refused.status).json({ ok: false, error: refused.error }); return; }
  try {
    const plan = planSwitch(session, body.to, resumableIdOf(session), buildResumeCommand);
    const handoff = prepareHandoff(session, plan, SERVER_DATA_DIR);
    const outcome = await restartSessionTerminal(session.sessionId, plan.line, centralCaller(req));
    if (!outcome.ok) { res.status(outcome.status).json({ ok: false, error: outcome.error }); return; }
    setSessionAgent(session.sessionId, { cliSource: plan.to, startupCommand: plan.startupCommand, agentHistory: plan.agentHistory });
    log.info('api', `Switched ${session.sessionId.slice(0, 8)} from ${plan.from} to ${plan.to}${plan.resumed ? ' (resumed its earlier conversation)' : ''}`);
    res.json({ ok: true, terminalId: outcome.terminalId, prompt: handoff.prompt, resumed: plan.resumed });
  } catch (err: unknown) {
    log.error('api', `Switch agent failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ ok: false, error: 'Failed to switch the agent' });
  }
});

/**
 * Restart a card to apply a Claude Code update (cliUpdateRestart.ts, Dec 2 2026): the toolbar Restart's
 * path, asked for by this Mac. Claude cards with a real session id only, like the route above.
 */
export async function restartForCliUpdate(sessionId: string): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || !/^[a-zA-Z0-9_-]+$/.test(session.sessionId)) return false;
  const resumeId = resumableIdOf(session);
  const launchCommand = session.startupCommand || session.sshCommand || session.sshConfig?.command || '';
  if (!commandStartsWithCli(launchCommand, 'claude') || !CLAUDE_SESSION_UUID_RE.test(resumeId)) return false;
  const outcome = await restartSessionTerminal(session.sessionId, buildResumeCommand(session, resumeId), {
    isLocal: true,
    roomExists: (roomId) => roomsService.current().some((room) => room.id === roomId),
    isTerminalLive,
  });
  if (!outcome.ok) log.warn('update-restart', `Restart of ${sessionId.slice(0, 8)} refused: ${outcome.error}`);
  return outcome.ok;
}

/**
 * Relaunch a Codex that failed to start (codexStartupRetry.ts, Dec 11 2026): the toolbar Restart's path, asked
 * for by this Mac. With a known conversation id it resumes it; without one it relaunches only a card that has
 * no prompts yet, since a fresh Codex is then the same thing (a card with history would lose its conversation).
 */
export async function restartForCodexStartup(sessionId: string): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || !/^[a-zA-Z0-9_-]+$/.test(session.sessionId)) return false;
  const resumeId = resumableIdOf(session);
  const launchCommand = session.startupCommand || session.sshCommand || session.sshConfig?.command || '';
  if (!commandStartsWithCli(launchCommand, 'codex')) return false;
  if (!CLAUDE_SESSION_UUID_RE.test(resumeId) && (session.promptHistory?.length ?? 0) > 0) return false;
  const outcome = await restartSessionTerminal(session.sessionId, buildResumeCommand(session, resumeId), {
    isLocal: true,
    roomExists: (roomId) => roomsService.current().some((room) => room.id === roomId),
    isTerminalLive,
  });
  if (!outcome.ok) log.warn('codex-start', `Relaunch of ${sessionId.slice(0, 8)} refused: ${outcome.error}`);
  return outcome.ok;
}

// Fork a Claude/Codex session in the same working directory.
router.post('/sessions/:id/fork', async (req: Request, res: Response) => {
  const sessionId = str(req.params.id);
  const session = getSession(sessionId);
  if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
  // The fork line is Claude's or Codex's; any other agent would be relaunched as Claude.
  const forkKind = agentKindOfCommand(session.startupCommand || session.sshCommand || session.sshConfig?.command || '');
  if (forkKind === 'opencode' || forkKind === 'antigravity') {
    res.status(400).json({ error: 'Fork works for Claude and Codex sessions only' });
    return;
  }

  // A fork whose own conversation is unknown is refused: `--continue` would fork the folder's newest one.
  const forkParentId = forkParentIdOf(session);
  if (!forkParentId) {
    res.status(409).json({ error: 'This copy hasn’t reported its own conversation yet, so forking it could continue the wrong one.' });
    return;
  }

  const newTitle = `Fork of ${session.title || session.projectName}`;
  // buildForkCommand produces a fresh `claude --resume ... --fork-session` template
  // (no `-n` flag). Append `-n "<newTitle>"` so the new fork has its own name
  // rather than inheriting the original session's name from the resumed state.
  // A restored card still keyed by its terminal id forks the session its restore resumed, not `fork --last`.
  const pinned = withCodexPin(session, codexPinOf(req));
  if (!pinned) { res.status(400).json(CODEX_PIN_REFUSED); return; }
  const forkCmd = appendSessionName(buildForkCommand(pinned, forkParentId), newTitle);

  try {
    const cfg = session.sshConfig;

    if (cfg && cfg.username) {
      // SSH session: create new terminal with same SSH config
      const newConfig: TerminalConfig = { ...cfg, workingDir: cfg.workingDir || '~', command: '' };
      const newTerminalId = await createTerminal(newConfig, null);
      consumePendingLink(newConfig.workingDir || session.projectPath || '');

      await createTerminalSession(newTerminalId, {
        ...newConfig,
        command: forkCmd,
        sessionTitle: newTitle,
        isFork: true,
        originSessionId: sessionId,
        // A fork a remote device asks for is shared with it (AASC-28).
        ...sharedCopy(req, session),
      });

      const isRemote = cfg.host && cfg.host !== 'localhost' && cfg.host !== '127.0.0.1';
      let prefix = '';
      if (isRemote) {
        prefix += `export AGENT_MANAGER_TERMINAL_ID='${newTerminalId}' && `;
        if (cfg.workingDir) prefix += `cd '${cfg.workingDir}' && `;
      }
      writeWhenReady(newTerminalId, `${prefix}${forkCmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, forkCmd);

      res.json({ ok: true, terminalId: newTerminalId });
    } else {
      // Non-SSH (hook-detected / local) session
      const newConfig: TerminalConfig = {
        host: 'localhost',
        workingDir: session.projectPath || '~',
        command: '',
      };
      const newTerminalId = await createTerminal(newConfig, null);
      consumePendingLink(newConfig.workingDir || session.projectPath || '');

      await createTerminalSession(newTerminalId, {
        ...newConfig,
        command: forkCmd,
        sessionTitle: newTitle,
        isFork: true,
        originSessionId: sessionId,
        // A fork a remote device asks for is shared with it (AASC-28).
        ...sharedCopy(req, session),
      });

      writeWhenReady(newTerminalId, `${forkCmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, forkCmd);

      res.json({ ok: true, terminalId: newTerminalId });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Fork session failed: ${msg}`);
    res.status(500).json({ error: 'Failed to fork session' });
  }
});

// Clone a session: create a new terminal running the same startupCommand + config.
router.post('/sessions/:id/clone', async (req: Request, res: Response) => {
  const sessionId = str(req.params.id);
  const session = getSession(sessionId);
  if (!session) { res.status(404).json({ error: 'Session not found' }); return; }

  try {
    const cfg = session.sshConfig;
    const newTitle = `Clone of ${session.title || session.projectName}`;
    const pinned = withCodexPin(session, codexPinOf(req));
    if (!pinned) { res.status(400).json(CODEX_PIN_REFUSED); return; }
    const baseCmd = pinned.startupCommand || pinned.sshConfig?.command || 'claude';
    // Strip session-specific flags (--resume, --continue, --fork-session; a Codex line's `resume <id>` /
    // `fork <id>`) so a resumed session's stored startupCommand doesn't bleed into the clone, then strip the
    // name so the clone gets its own title. A Codex line keeps its own approval flags: the permission
    // rebuild below writes Claude's.
    const isCodex = commandStartsWithCli(baseCmd, 'codex');
    const cloneKind = agentKindOfCommand(baseCmd);
    let cloneCmd: string;
    if (cloneKind === 'opencode' || cloneKind === 'antigravity') {
      // Their resume flags are their own (`-s <id>`, `--conversation <id>`): left on, the clone took over the
      // original's conversation, and its hooks went to the original's card. No Claude flag is theirs.
      cloneCmd = freshExtraAgentLine(cloneKind, baseCmd);
    } else {
      cloneCmd = isCodex
        ? typedAsWords(stripCodexSessionSubcommand(baseCmd) || 'codex')
        : reconstructPermissionFlags(typedAsWords(stripClaudeSessionName(stripClaudeSessionFlags(baseCmd))), session.permissionMode);
      // The clone starts on the session's latest model + effort, not its launch flags.
      cloneCmd = applyClaudeLaunchFlags(cloneCmd, session.model, session.effortLevel, { replace: true });
    }
    cloneCmd = appendSessionName(cloneCmd, newTitle);

    if (cfg && cfg.username) {
      const newConfig: TerminalConfig = { ...cfg, workingDir: cfg.workingDir || '~', command: '' };
      const newTerminalId = await createTerminal(newConfig, null);
      consumePendingLink(newConfig.workingDir || session.projectPath || '');
      await createTerminalSession(newTerminalId, {
        ...newConfig,
        command: cloneCmd,
        sessionTitle: newTitle,
        isFork: true,
        originSessionId: sessionId,
        // A fork a remote device asks for is shared with it (AASC-28).
        ...sharedCopy(req, session),
      });
      const isRemote = cfg.host && cfg.host !== 'localhost' && cfg.host !== '127.0.0.1';
      let prefix = '';
      if (isRemote) {
        prefix += `export AGENT_MANAGER_TERMINAL_ID='${newTerminalId}' && `;
        if (cfg.workingDir) prefix += `cd '${cfg.workingDir}' && `;
      }
      writeWhenReady(newTerminalId, `${prefix}${cloneCmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, cloneCmd);
      res.json({ ok: true, terminalId: newTerminalId });
    } else {
      const newConfig: TerminalConfig = {
        host: 'localhost',
        workingDir: session.projectPath || '~',
        command: '',
      };
      const newTerminalId = await createTerminal(newConfig, null);
      consumePendingLink(newConfig.workingDir || session.projectPath || '');
      await createTerminalSession(newTerminalId, {
        ...newConfig,
        command: cloneCmd,
        sessionTitle: newTitle,
        isFork: true,
        originSessionId: sessionId,
        // A fork a remote device asks for is shared with it (AASC-28).
        ...sharedCopy(req, session),
      });
      writeWhenReady(newTerminalId, `${cloneCmd}\r`);
      maybeInjectUltracode(newTerminalId, session.effortLevel, cloneCmd);
      res.json({ ok: true, terminalId: newTerminalId });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Clone session failed: ${msg}`);
    res.status(500).json({ error: 'Failed to clone session' });
  }
});

// Spawn a "floating" forked session pre-loaded with a synthesized translate,
// explain, vocabulary, or custom prompt. Used by selection-anchored popups and
// other surfaces that launch a focused child session.
//   modes: explain-learning | explain-native
//        | vocab-native | translate-selection-learning
//        | translate-selection-native | translate-answer | translate-file
//        | custom
router.post('/sessions/spawn-floating', async (req: Request, res: Response) => {
  const { spawnFloatingSession } = await import('./floatingSessionSpawner.js');
  const FloatingModeSchema = z.enum([
    'explain-learning',
    'explain-native',
    'vocab-native',
    'translate-selection-learning',
    'translate-selection-native',
    'translate-answer',
    'translate-file',
    'custom',
  ]);
  const SpawnFloatingSchema = z.object({
    originSessionId: z.string().min(1).max(200),
    spawnTerminalId: z.string().max(200).optional(),
    mode: FloatingModeSchema,
    selection: z.string().max(64 * 1024).optional(),
    contextLine: z.string().max(2 * 1024).optional(),
    fileContent: z.string().max(256 * 1024).optional(),
    filePath: z.string().max(2048).optional(),
    // Free-form instruction for the `custom` mode (combined with the selection).
    customPrompt: z.string().max(64 * 1024).optional(),
    nativeLanguage: z.string().min(1).max(64),
    learningLanguage: z.string().min(1).max(64),
    // The popup's answer language, for a custom prompt too. Older pages don't send it.
    answerLanguage: z.string().max(64).optional(),
    inheritContext: z.boolean().optional(),
    // Quick-settings override from the popup's Model/Effort row. Empty/absent
    // means "inherit from the origin session" (spawnFloatingSession's default).
    // Real validation (allow-list) happens downstream in sanitizeModelId /
    // FLAG_EFFORT_LEVELS — these bounds just cap payload size.
    model: z.string().max(200).optional(),
    effortLevel: z.string().max(32).optional(),
  });
  const body = validateBody(SpawnFloatingSchema, req.body, res);
  if (!body) return;
  // A popup is a PTY like any session's. Since the client keeps up to 100 (MAX_FLOATS, Nov 22 2026; was 4),
  // the cap no longer bounds them: the Mac's terminal limits do.
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) {
    res.status(429).json({ success: false, error: capacity.error });
    return;
  }
  try {
    // An AI popup a remote device asks for is shared with it, like a fork
    // (AASC-28): the phone watches it in a sheet (AASC-20). The gate above
    // already checked that the device can see the session it comes from.
    const root = getSession(body.originSessionId);
    const inside = body.spawnTerminalId ? getSessionByTerminalId(body.spawnTerminalId) : null;
    const result = await spawnFloatingSession(body, sharedCopy(req, root, inside ?? root));
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Spawn floating session failed: ${msg}`);
    res.status(400).json({ error: msg });
  }
});

// Reconnect (or create) the ops terminal for a session.
// Creates a new blank shell in the session's project directory.
router.post('/sessions/:id/reconnect-ops-terminal', async (req: Request, res: Response) => {
  const sessionId = str(req.params.id);
  const session = getSession(sessionId);
  if (!session) { res.status(404).json({ error: 'Session not found' }); return; }

  try {
    const cfg = session.sshConfig;
    const opsConfig: TerminalConfig = {
      host: cfg?.host || 'localhost',
      port: cfg?.port,
      username: cfg?.username,
      authMethod: cfg?.authMethod,
      workingDir: cfg?.workingDir || session.projectPath || '~',
      command: '',   // blank shell
      isOps: true,   // excluded from the session budget (terminalCapacity.ts)
    };

    const capacity = checkTerminalCapacity(getTerminals(), { sessions: 0, ops: 1 });
    if (!capacity.ok) { res.status(429).json({ error: capacity.error }); return; }

    const oldOpsId = session.opsTerminalId;
    const newOpsId = await createTerminal(opsConfig, null);
    const result = reconnectOpsTerminal(sessionId, newOpsId);
    if ('error' in result) { res.status(500).json({ error: result.error }); return; }
    // The shell it takes the place of would run on with no card (a phone may ask for a new one often).
    if (oldOpsId && oldOpsId !== newOpsId) closeTerminal(oldOpsId);

    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_UPDATE, session: result.session });

    res.json({ ok: true, opsTerminalId: newOpsId });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Reconnect ops terminal failed: ${msg}`);
    res.status(500).json({ error: 'Failed to reconnect ops terminal' });
  }
});

/**
 * Why a central may not kill this card, or null (Ruling P5-33). It ends a session only by closing the card's own
 * managed terminal, so: `no_safe_target` with no terminal, one AASC no longer runs, a tmux-backed one (closing it only
 * detaches) or one another live card shares; `changed` when the terminal is not the one the central was allowed to end.
 */
function centralKillRefusal(
  sessionId: string,
  mem: { terminalId?: string | null },
  expectTerminalId: string | undefined,
): 'no_safe_target' | 'changed' | null {
  const terminalId = mem.terminalId || null;
  if (!terminalId) return 'no_safe_target';
  if (expectTerminalId !== undefined && expectTerminalId !== terminalId) return 'changed';
  if (!getTerminals().some((t) => t.terminalId === terminalId)) return 'no_safe_target';
  if (isTmuxBackedTerminal(terminalId)) return 'no_safe_target';
  const shared = Object.values(getAllSessions()).some((other) =>
    other.sessionId !== sessionId && other.status !== SESSION_STATUS.ENDED && other.terminalId === terminalId);
  return shared ? 'no_safe_target' : null;
}

// Kill session process — group-terminates the agent tree (SIGTERM -> SIGKILL),
// verifies death, and only then marks the session ENDED. Reports the killed PID
// (or a survivor) truthfully instead of always claiming success.
router.post('/sessions/:id/kill', async (req: Request, res: Response) => {
  const body = validateBody(killSessionSchema, req.body, res);
  if (!body) return;
  const requestedSessionId = str(req.params.id);
  const sessionId = resolveSessionId(requestedSessionId);
  const mem = sessionId ? getSession(sessionId) : null;
  if (!sessionId || !mem) {
    res.status(404).json({ success: false, error: 'Session not found' });
    return;
  }
  if (refuseWhileRestarting(sessionId, res)) return;
  // Full control stops a central that isn't shared; filing it under Archived is more than that.
  if (body.archive && !requestSees(req, mem)) { res.status(404).json({ success: false, error: 'Session not found' }); return; }
  const cached = typeof mem.cachedPid === 'number' && mem.cachedPid > 0 ? mem.cachedPid : null;
  // A central's kill never signals a pid (Ruling P5-33): the pgrep fallback killed eight live sessions on Oct 8, and a
  // hook-reported pid can be stale, reused or planted. It ends the session only by closing the card's own managed
  // terminal and waiting for what ran in it; anything else is refused here, before anything changes.
  // A person at a paired computer's window (`peer:`, peer control Part A, Dec 19 2026) gets the same rule: a peer
  // that sees only shared sessions must never reach a process by a pid scan that can match an unshared one.
  const killerId = clientIdFromRequest(req);
  const fromCentral = killerId.startsWith(MCP_CLIENT_PREFIX) || killerId.startsWith('peer:')
    || (hasFullControl(req) && isCentralCard(mem)); // A phone's Stop on a central: the same careful way.
  if (fromCentral) {
    const refusal = centralKillRefusal(sessionId, mem, body.expectTerminalId);
    if (refusal) {
      res.status(409).json({ ok: false, error: refusal });
      return;
    }
  }
  // A restart that arrives while this kill is still waiting on the process must not re-link the card it is closing.
  res.once('close', holdSessionClosing(sessionId));
  // Resolve and validate the hook-reported PID. Claude may fall back to a cwd
  // scan only for non-forks; Codex refuses that ambiguous scan. Forks
  // share the origin's projectPath, so a cwd fallback could return the ORIGIN's
  // PID and kill the wrong process. terminateProcessTree signals the whole process GROUP
  // (agent + child tool/MCP tree), escalating SIGTERM -> SIGKILL, because `claude`
  // runs in its own process group and a single-PID/shell signal never reaches it.
  const resolvedPid = fromCentral
    ? null
    : !cached && mem.isFork
      ? null
      : findClaudeProcess(sessionId, mem.projectPath);
  const source = detectSessionSource(sessionId);
  const terminalId = mem.terminalId || null;
  const sharedPidPeers = resolvedPid
    ? findLiveCodexPidPeers(mem, Object.values(getAllSessions()), resolvedPid)
    : [];
  const processShared = sharedPidPeers.length > 0;

  // A Codex host PID can back several independent thread cards. With no
  // managed terminal there is no safe per-thread OS target, so reject instead
  // of killing siblings while only marking the selected card ended.
  if (processShared && !terminalId) {
    const peerCount = sharedPidPeers.length;
    res.status(409).json({
      ok: false,
      error: `Cannot safely kill this Codex thread individually: PID ${resolvedPid} is shared with ${peerCount} other live session${peerCount === 1 ? '' : 's'} and this card has no managed terminal`,
      sharedProcessPid: resolvedPid,
      sharedSessionIds: sharedPidPeers.map((session) => session.sessionId),
    });
    return;
  }

  // When a managed terminal exists, closing that PTY is the isolated kill
  // target. Never signal the shared Codex host PID.
  const pid = processShared ? null : resolvedPid;
  // A person's kill is never undone by re-routing a central's task elsewhere (Ruling P4-24).
  noteTerminalCloser(terminalId, clientIdFromRequest(req));

  // A kill is deliberate, so the session stops being pinned BEFORE anything
  // dies, and stays unpinned even if the process then survives SIGKILL.
  // Anything that ends the card while terminateProcessTree is still waiting
  // (say, the CLI's SessionEnd hook), or a stuck process that is only reaped
  // later, broadcasts ENDED; one that still says pinned:true makes every
  // connected client schedule a pinnedRespawn that nothing can recall.
  if (mem.pinned) setSessionPinned(sessionId, false);

  // The terminal first (it closes the login shell and reaps its descendant groups via reapPtyChildren): a
  // resumed card's shell runs `claude --resume x || claude`, so ending the agent while that shell lives
  // starts the fallback, and the killed card takes over its session. A central's kill is that close alone, and it waits: what ran in the terminal
  // must be gone before the card says ENDED.
  if (fromCentral && terminalId) {
    if (!(await closeTerminalAndWait(terminalId))) {
      log.error('api', `A process in terminal ${terminalId.slice(0, 12)} survived a central's kill of session ${sessionId.slice(0, 8)}`);
      res.status(500).json({ ok: false, error: 'A process in the session’s terminal could not be stopped' });
      return;
    }
  } else if (terminalId) {
    closeTerminal(terminalId);
  }

  let processSurvived = false;
  if (pid) {
    const dead = await terminateProcessTree(pid);
    if (!dead) {
      processSurvived = true;
      log.error('api', `PID ${pid} survived SIGKILL for session ${sessionId.slice(0, 8)}`);
    }
  }

  // Don't lie: if we resolved a PID and it outlived even SIGKILL, report failure
  // and leave the card as-is rather than flipping it to ENDED.
  if (processSurvived) {
    res.status(500).json({ ok: false, error: `Process ${pid} could not be terminated`, stillAlivePid: pid });
    return;
  }

  const session = killSession(sessionId);
  archiveSession(sessionId, true);
  if (!session && !pid) {
    res.status(404).json({ error: 'Session not found and no matching process' });
    return;
  }
  if (body.archive && (await finishArchive(sessionId, requestedSessionId, body.archive.room, session))) {
    res.json({ ok: true, archived: true, pid: pid || null, killedPid: pid || null, source, sessionId, terminalId, processShared, sharedProcessPid: processShared ? resolvedPid : null });
    return;
  }
  // Broadcast the ENDED session so all browsers update their Zustand store and
  // save the ENDED status to IndexedDB — this is what makes the card persist as
  // ENDED across page refreshes instead of disappearing.
  if (session) {
    try {
      const { broadcast } = await import('./wsManager.js');
      broadcast({
        type: WS_TYPES.SESSION_UPDATE,
        session: requestedSessionId !== sessionId
          ? { ...session, replacesId: requestedSessionId }
          : session,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      log.warn('api', `Failed to broadcast killed session update: ${msg}`);
    }
  }
  // killedPid distinguishes "terminated a real process" from "no live process
  // found" (pid === null) so the UI can say the truthful thing instead of
  // claiming "PID N/A terminated".
  res.json({
    ok: true,
    pid: pid || null,
    killedPid: pid || null,
    source,
    sessionId,
    terminalId,
    processShared,
    sharedProcessPid: processShared ? resolvedPid : null,
  });
});

/**
 * The archive half of an Archive (the kill has already ended the session): the history row keeps the room,
 * and the card leaves LIVE on every device, as a deleted one does. Its conversation stays in the history.
 */
async function finishArchive(
  sessionId: string, requestedSessionId: string, room: db.ArchiveRoom | null, session: Session | null,
): Promise<boolean> {
  // A card with no history row yet (a process-scan card, one re-keyed before any saved hook) is saved first:
  // otherwise it would leave LIVE and be in Archived nowhere. Not saved either way: it stays a plain kill.
  let marked = false;
  try {
    marked = db.markSessionArchive(sessionId, room);
    if (!marked && session) {
      db.upsertSession(session);
      marked = db.markSessionArchive(sessionId, room);
    }
  } catch (e: unknown) {
    log.warn('api', `Archive of ${sessionId.slice(0, 8)} not recorded: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!marked) return false;
  // Dec 19 2026 (plan D12): the card leaves memory now, so its row keeps whether remote devices could see it.
  try {
    db.setSessionRowRemoteVisible(sessionId, session?.remoteVisible === true);
  } catch (e: unknown) {
    log.warn('api', `Archive of ${sessionId.slice(0, 8)}: sharing not recorded: ${e instanceof Error ? e.message : String(e)}`);
  }
  deleteSessionFromMemory(sessionId);
  try {
    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_REMOVED, sessionId });
    if (requestedSessionId !== sessionId) broadcast({ type: WS_TYPES.SESSION_REMOVED, sessionId: requestedSessionId });
  } catch (e: unknown) {
    log.warn('api', `Failed to broadcast archived session removal: ${e instanceof Error ? e.message : String(e)}`);
  }
  log.info('api', `Archived session ${sessionId.slice(0, 8)}${room ? ` from room ${room.id.slice(0, 12)}` : ''}`);
  return true;
}

// Permanently delete a session — removes from memory, broadcasts removal to clients
router.delete('/sessions/:id', async (req: Request, res: Response) => {
  const requestedSessionId = str(req.params.id);
  const sessionId = resolveSessionId(requestedSessionId) ?? requestedSessionId;
  if (refuseWhileRestarting(sessionId, res)) return;
  const session = getSession(sessionId);
  // A close is final, like a kill (Dec 24 2026): unpin BEFORE the terminal closes, so the ENDED its exit
  // broadcasts never says pinned:true, which every client's pinnedRespawn would relaunch. test/closePinnedSession.test.ts
  if (session?.pinned) setSessionPinned(sessionId, false);
  // Close terminals if still active — including the ops shell, which otherwise
  // outlives the deleted card and keeps holding a slot in the terminal budget.
  if (session && session.terminalId) {
    noteTerminalCloser(session.terminalId, clientIdFromRequest(req)); // Ruling P4-24
    closeTerminal(session.terminalId);
  }
  if (session && session.opsTerminalId) {
    closeTerminal(session.opsTerminalId);
  }
  const removed = deleteSessionFromMemory(sessionId);
  // Broadcast session_removed so all connected browsers remove the card
  try {
    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_REMOVED, sessionId });
    if (requestedSessionId !== sessionId) {
      broadcast({ type: WS_TYPES.SESSION_REMOVED, sessionId: requestedSessionId });
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    log.warn('api', `Failed to broadcast session_removed: ${msg}`);
  }
  res.json({ ok: true, removed });
});

// Detect session source (vscode / terminal)
router.get('/sessions/:id/source', (req: Request, res: Response) => {
  const source = detectSessionSource(str(req.params.id));
  res.json({ source });
});

// Full interleaved conversation transcript for the CONVERSATION tab. Reads the
// real Claude Code JSONL (constrained to ~/.claude/projects by the helper) for
// untruncated fidelity. Never 500s — on any error we return an empty array so
// the client falls back to its in-memory logs. Claude sessions only: a Codex
// session's conversation is never in ~/.claude/projects (AASC-49).
router.get('/sessions/:id/transcript', async (req: Request, res: Response) => {
  try {
    const id = str(req.params.id);
    const session = getSession(id);
    if (!session || !session.projectPath || transcriptCliOf(session) !== 'claude') {
      res.json({ success: true, data: [] });
      return;
    }
    const entries = readClaudeTranscript(
      session.sessionId || id,
      session.projectPath,
      session.transcriptPath ?? null,
    );
    // Marked so the phone profile can hide a secret file's content from a paired phone (AASC-41).
    const marked = await markTranscriptSecrets(entries, await locateTranscript(session), session.projectPath);
    res.json({ success: true, data: marked });
  } catch (err) {
    log.warn('api', `transcript read failed: ${err instanceof Error ? err.message : String(err)}`);
    res.json({ success: true, data: [] });
  }
});

// One subagent's own conversation (AGENTS tab → click a subagent card). Under
// /sessions/:id, so the remote-visibility gate above applies.
router.use(createSubagentTranscriptRouter({ getSession }));

// A central's key_send and terminal_clear (MCP P3): one safe key into an agent's terminal, or a clear. This Mac only.
// Each dependency is read when a request comes, not at load: test suites mock these modules with partial factories.
router.use(createSessionKeysRouter({
  isLocal: requestIsLocal,
  getSession: (id) => getSession(id),
  writeToTerminal: (terminalId, bytes) => writeToTerminal(terminalId, bytes),
  clearTerminalOutput: (terminalId) => clearTerminalOutput(terminalId),
  broadcastTerminalCleared: (terminalId) => {
    void import('./wsManager.js').then((ws) => ws.broadcastTerminalCleared(terminalId));
  },
  foregroundIsAgent: (terminalId) => isAgentProcessName(getForegroundProcess(terminalId)),
  terminalHeard: (terminalId) => terminalHeard(terminalId),
}));

// A central's session_interrupt (MCP P5, Ruling P5-7): the server submitter's Esc, mid-turn or at a dialog only. This
// Mac only. The submitter is built on first use: promptWiring.ts imports this module, so it is loaded when asked for.
let interruptSubmitter: Promise<PromptSubmitter> | null = null;
const serverSubmitter = (): Promise<PromptSubmitter> => {
  interruptSubmitter ??= import('./promptWiring.js').then((wiring) => wiring.createServerPromptSubmitter());
  return interruptSubmitter;
};
router.use(createSessionInterruptRouter({
  isLocal: requestIsLocal,
  getSession: (id) => getSession(id),
  terminalHeard: (terminalId) => terminalHeard(terminalId),
  isCentral: (req) => clientIdFromRequest(req).startsWith(MCP_CLIENT_PREFIX),
  interrupt: async (target) => (await serverSubmitter()).interrupt(target),
  noteCentralEsc: (sessionId, terminalId) => centralEscBook.note(sessionId, terminalId),
}));

// Update session title. setSessionTitle mutates the in-memory session AND
// persists to SQLite (dbUpdateTitle); the new title rides the next SESSION_UPDATE
// broadcast (the originating browser also updates its store optimistically).
router.put('/sessions/:id/title', (req: Request, res: Response) => {
  const body = validateBody(titleSchema, req.body, res);
  if (!body) return;
  const card = setSessionTitle(str(req.params.id), body.title);
  // Dec 26 2026: a Global central is named after its card, so a rename reaches every place that names it.
  const name = renameCentralWithCard(centrals, card, body.title);
  if (card && name !== null) {
    setSessionCentralName(card.sessionId, name);
    void announceCard(card.sessionId);
  }
  res.json({ ok: true });
});

// Update the session's progress remark. Same shape as /title: setSessionRemark
// mutates the in-memory session AND persists to SQLite; the value rides the next
// SESSION_UPDATE broadcast so every open browser converges.
/** Tells every window of a card's change: one that never hears of it leaves it out of the snapshot it saves. */
async function announceCard(id: string): Promise<void> {
  const session = getSession(resolveSessionId(id) ?? id);
  if (!session) return;
  const { broadcast } = await import('./wsManager.js');
  broadcast({ type: WS_TYPES.SESSION_UPDATE, session });
}

router.put('/sessions/:id/remark', (req: Request, res: Response) => {
  const body = validateBody(remarkSchema, req.body, res);
  if (!body) return;
  setSessionRemark(str(req.params.id), body.remark);
  void announceCard(str(req.params.id));
  res.json({ ok: true });
});

// Update session pinned state
/**
 * Opt a session in/out of remote visibility.
 *
 * **Localhost only.** A remote device must never be able to unhide a session —
 * that would let anything that reaches the port grant itself access, making the
 * whole gate decorative. `requireVisibleSession` above already 404s a remote
 * client here, but this is stated explicitly rather than relying on that: a
 * session a remote device CAN see would otherwise be one it could keep visible.
 */
// ---- Shared prompt queue -------------------------------------------------
//
// The queue used to live only in each browser's IndexedDB, so the desktop app
// and a phone on the LAN kept separate queues for the same session and never
// agreed. These endpoints make the server the shared source of truth.
//
// Mounted under /sessions/:id deliberately: that path family already carries
// `requireVisibleSession`, so a remote device cannot read or write the queue
// of a session that hasn't been shared with it — without a second, separately
// maintained permission check that could drift out of step with the first.

/**
 * The session whose queue a request means. A window may still name it by the id from before a /clear or a resume, and
 * its queue moved to the new one: a list saved under the old id would be kept where no card shows it.
 */
function queueSessionId(req: Request): string {
  const id = str(req.params.id);
  return resolveSessionId(id) ?? id;
}

/** One session's shared queue. `null` fields mean "server has no record yet",
 *  which the client distinguishes from "an empty queue" — see the seeding
 *  logic in queueStore.syncFromServer. */
router.get('/sessions/:id/queue', (req: Request, res: Response) => {
  const sessionId = queueSessionId(req);
  res.json(db.getSessionQueue(sessionId) ?? { sessionId, items: null, automation: null, updatedAt: 0 });
});

/** Replace a session's queue and tell every other device. */
router.put('/sessions/:id/queue', async (req: Request, res: Response) => {
  const sessionId = queueSessionId(req);
  const body = validateBody(sessionQueueSchema, req.body, res);
  if (!body) {
    // The window keeps the list it could not save, so a central must not write over it until a save goes through.
    // The body failed validation, so its window id is read raw (only a short string counts).
    const origin: unknown = req.body?.originClientId;
    recordQueuePut(sessionId, false, typeof origin === 'string' && origin.length <= 200 ? origin : undefined);
    return;
  }

  // Not the session's list: a window from before this version lets go of the id a session had by saving an empty one
  // there, naming no version. Now that the old id leads to the session's queue, that would empty it.
  if (body.items.length === 0 && body.baseUpdatedAt == null && sessionId !== str(req.params.id)) {
    res.json({ ok: true });
    return;
  }

  // A list built on an older copy than the one stored would put back whatever changed since: a
  // phone that slept through the Mac's queue sending a prompt saves its old list and the prompt
  // returns, to be sent again (Nov 7 2026). Refuse it with the current list; the window merges its
  // own edit into that and saves again. The read and the write run in one tick, so nothing lands
  // between them.
  const current = db.getSessionQueue(sessionId);
  if (current && isStaleQueueWrite(current.updatedAt, body.baseUpdatedAt)) {
    // Not recorded as a refused save (`recordQueuePut`): the server is not missing anything this
    // window holds — it holds newer. A mark here could also never clear: a window that is closing
    // sends its last save as it goes and never sends another.
    res.status(409).json({
      success: false,
      code: 'stale',
      error: 'The queue changed since this list was loaded',
      queue: { items: current.items, automation: current.automation, updatedAt: current.updatedAt },
    });
    return;
  }

  // What the Mac's sender did meanwhile: an item being sent keeps its mark, one the agent took doesn't come back
  // (queueItemSend.ts). `newest`: this list was built on the version stored now.
  const newest = !!current && body.baseUpdatedAt === current.updatedAt;
  const healed = serverQueueSender()?.heal(sessionId, body.items, newest) ?? { items: body.items, changed: false };
  // Only this Mac restores a workspace, and only it may name a queue it isn't saving.
  const record = body.replaces && isLocalRequest(req)
    ? db.replaceSessionQueue(sessionId, body.replaces, healed.items, body.automation ?? null)
    : db.upsertSessionQueue(sessionId, healed.items, body.automation ?? null);
  recordQueuePut(sessionId, true, body.originClientId ?? undefined);

  // Fan out so other devices update live rather than only on their next
  // reload. `originClientId` lets the sender ignore its own echo — without
  // it, applying the broadcast would mark the store dirty and trigger
  // another PUT, looping indefinitely between two writers. The message carries
  // prompt text but names its session only by id, so `broadcast` resolves that id
  // itself and skips every remote client the session is hidden from
  // (`broadcastSubject`) — this route's own `requireVisibleSession` only gates
  // who may WRITE.
  const { broadcast } = await import('./wsManager.js');
  broadcast({
    type: WS_TYPES.QUEUE_UPDATE,
    sessionId,
    items: record.items,
    automation: record.automation,
    updatedAt: record.updatedAt,
    // A list that was put right is news to its own window too.
    originClientId: healed.changed ? null : body.originClientId ?? null,
  });

  res.json({ ok: true, updatedAt: record.updatedAt, ...(healed.changed ? { items: record.items } : {}) });
});

/**
 * Resume a queue held by a user cancel. After Esc (or declining a tool and
 * redirecting) the session's `userCancelledAt` holds every automatic send
 * until the user acts — their own next prompt clears it, and this is the
 * explicit "carry on" for when they don't want to type one. Lives under
 * /sessions/:id so the remote-visibility gate applies (a hidden session 404s).
 */
// ---- Shared from the Mac (AASC-20): appended items, sent-prompt records, saved prompts ----

/** Images a shared item may carry: what Claude and Codex read, at most 10 (was 4 until Oct 21 2026) of about 2 MB each, 6 MB together. */
const SHARED_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const queueAppendSchema = z.object({
  text: z.string().max(64 * 1024).transform((s) => s.trim()).optional(),
  images: z.array(z.object({
    name: z.string().max(120).transform((s) => s.replace(/[\x00-\x1F\x7F/\\]/g, '').trim() || 'shared-image'),
    dataUrl: z.string().max(2_900_000).regex(SHARED_IMAGE_DATA_URL),
  })).max(10).optional(),
})
  .refine((b) => Boolean(b.text) || Boolean(b.images?.length), { message: 'Share some text or an image' })
  // The whole queue syncs as one payload (MAX_QUEUE_PAYLOAD_BYTES): leave room for the rest of it.
  .refine((b) => (b.images ?? []).reduce((n, i) => n + i.dataUrl.length, 0) <= 6_000_000, { message: 'The images are too large together' });

/**
 * Add one prompt to a session's queue, PAUSED (`disabled`): text shared from
 * another app (the phone's share sheet) must never run on its own. A whole-queue
 * PUT would race the device that holds the queue; this reads, appends and writes
 * in one synchronous step, then broadcasts like the PUT does.
 */
router.post('/sessions/:id/queue/items', async (req: Request, res: Response) => {
  const sessionId = queueSessionId(req);
  const body = validateBody(queueAppendSchema, req.body, res);
  if (!body) return;
  const record = await appendToQueue(sessionId, [{ text: body.text ?? '', images: body.images ?? [] }], true);
  if (!record) {
    res.status(413).json({ success: false, error: 'This queue is full; remove some items first' });
    return;
  }
  res.json({ ok: true, updatedAt: record.updatedAt });
});

type QueueAddition = { text: string; images: { name: string; dataUrl: string }[] };

/** Reads, appends and writes in one synchronous step, then tells every window; null when the queue would be too large. */
async function appendToQueue(sessionId: string, added: readonly QueueAddition[], paused: boolean) {
  const { broadcast } = await import('./wsManager.js');
  const current = db.getSessionQueue(sessionId);
  const now = Date.now();
  const items = added.reduce<unknown[]>((all, a) => appendItem(all, sessionId, a.text, now, a.images, paused), [...(current?.items ?? [])]);
  if (JSON.stringify(items).length > MAX_QUEUE_PAYLOAD_BYTES) return null;
  const record = db.upsertSessionQueue(sessionId, items, current?.automation ?? null);
  broadcast({
    type: WS_TYPES.QUEUE_UPDATE,
    sessionId,
    items: record.items,
    automation: record.automation,
    updatedAt: record.updatedAt,
    originClientId: null,
  });
  return record;
}

/**
 * "Queue it" on a voice call (Jan 2 2027, server/voice/ideaWiring.ts): the rows at the end of the called session's
 * queue, switched ON, since the person sent them there. Only this server calls it; the route above stays paused-only.
 * `held`: the queue is paused or sends nothing by itself, so they wait.
 */
export async function queueFromCall(id: string, added: readonly QueueAddition[], isLocal: boolean): Promise<{ ok: boolean; held: boolean }> {
  const sessionId = resolveSessionId(id) ?? id;
  const session = getSession(sessionId);
  if (!session || !canSeeSession(isLocal, session)) return { ok: false, held: false };
  const record = await appendToQueue(sessionId, added, false);
  const automation = record?.automation as { paused?: unknown; autoSend?: unknown } | null | undefined;
  return { ok: record !== null, held: automation?.paused === true || automation?.autoSend === false };
}

// Opened on first use: tests mock db.js without the handle, and nothing should
// touch SQLite at import time.
let queueSentStore: QueueSentStore | null = null;
let snippetStore: PromptSnippetStore | null = null;

router.use(createQueueSentRouter({
  store: () => (queueSentStore ??= sqliteQueueSentStore(db.dbHandle())),
  resolveSessionId: (id) => resolveSessionId(id) ?? id,
  broadcast: (msg) => {
    void import('./wsManager.js').then(({ broadcast }) => broadcast({ type: WS_TYPES.QUEUE_SENT, ...msg }));
  },
}));

router.use(createPromptSnippetRouter({
  store: () => (snippetStore ??= sqliteSnippetStore(db.dbHandle())),
  broadcast: (list) => {
    void import('./wsManager.js').then(({ broadcast }) => broadcast({ type: WS_TYPES.SNIPPETS_UPDATE, ...list }));
  },
}));

router.post('/sessions/:id/queue/resume', (req: Request, res: Response) => {
  const id = str(req.params.id);
  if (!getSession(id)) { res.status(404).json({ error: 'Session not found' }); return; }
  const resumed = resumeQueueAfterCancel(id);
  res.json({ ok: true, resumed });
});

/**
 * Toggle the select-to-explain AI popup for one session.
 *
 * Broadcasts SESSION_UPDATE so the change reaches this user's other devices
 * live — the setting is per session, not per device, so a phone and the
 * desktop must not disagree about whether selecting text pops the AI menu.
 */
router.put('/sessions/:id/ai-popup', async (req: Request, res: Response) => {
  const id = str(req.params.id);
  if (!getSession(id)) { res.status(404).json({ error: 'Session not found' }); return; }
  const enabled = req.body?.aiPopupEnabled !== false;
  setSessionAiPopupEnabled(id, enabled);
  const updated = getSession(id);
  if (updated) {
    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_UPDATE, session: updated });
  }
  res.json({ ok: true, aiPopupEnabled: enabled });
});

/**
 * Mark a session Automation (lite hooks) or clear it: `{ hookLevel: 'lite' }` on, `{ hookLevel: null }` off
 * (server/sessionHookLevel.ts). The agent running now keeps its level until its next launch, which the reply
 * says (`appliesOnRestart`). A remote SSH session is refused: the variable lives in this Mac's PTY.
 */
const hookLevelBodySchema = z.object({ hookLevel: z.literal('lite').nullable() });

router.put('/sessions/:id/hook-level', (req: Request, res: Response) => {
  const id = str(req.params.id);
  const session = getSession(id);
  if (!session) { res.status(404).json({ success: false, error: 'Session not found' }); return; }
  const parsed = hookLevelBodySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ success: false, error: "hookLevel must be 'lite' or null" }); return; }
  const host = session.sshConfig?.host;
  if (parsed.data.hookLevel === 'lite' && host && !isLocalHost(host)) {
    res.status(409).json({ success: false, error: 'Automation (lite hooks) works for sessions on this computer only' });
    return;
  }
  const updated = setSessionHookLevel(id, parsed.data.hookLevel);
  if (!updated) { res.status(404).json({ success: false, error: 'Session not found' }); return; }
  // A running agent (in a dashboard terminal or started outside AASC) keeps its level until AASC next launches it.
  res.json({ success: true, hookLevel: updated.hookLevel ?? null, appliesOnRestart: updated.status !== 'ended' });
});

/** Sessions the person just shared: the other devices get each card and its queue, neither of which they were told of. */
async function announceShared(ids: readonly string[]): Promise<void> {
  try {
    const { broadcast } = await import('./wsManager.js');
    for (const id of ids) {
      const session = getSession(id);
      if (!session) continue;
      broadcast({ type: WS_TYPES.SESSION_UPDATE, session });
      const queue = db.getSessionQueue(session.sessionId);
      if (queue && queue.items.length > 0) broadcast({ type: WS_TYPES.QUEUE_UPDATE, ...queue, originClientId: null });
    }
  } catch (err) {
    log.warn('api', `Shared, but the other devices weren't told: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function setVisibleEverywhere(id: string, visible: boolean): void {
  setSessionRemoteVisible(id, visible);
  // Rooms name their sessions, so a remote device's copy of the room list
  // changes with the sharing: re-cut and re-send it either way. So do the alerts a central raised about it.
  roomsService.republish();
  alertsService.republish();
  republishNotifications();
}

/**
 * Un-sharing cuts remote devices off at once (AASC-27): their terminal subscriptions end and the card disappears,
 * instead of streaming on until they happen to resubscribe. wsManager is loaded lazily (see broadcastPresence).
 */
function stopSharing(id: string): void {
  setVisibleEverywhere(id, false);
  void (async () => {
    try {
      const ws = await import('./wsManager.js');
      ws.revokeRemoteSessionAccess(id);
      ws.broadcastPresence();
    } catch { /* ignore */ }
  })();
}

/** Share a central a phone just started, as its other new sessions are (index.ts). */
export function shareStartedCentral(id: string): void {
  if (!isCentralCard(getSession(id))) return;
  setVisibleEverywhere(id, true);
  void announceShared([id]);
}

router.put('/sessions/:id/remote-visible', (req: Request, res: Response) => {
  if (!requestIsLocal(req)) {
    log.warn('api', 'Blocked remote attempt to change session visibility');
    res.status(403).json({ error: 'Only the host machine can change remote visibility' });
    return;
  }
  const id = str(req.params.id);
  if (!getSession(id)) { res.status(404).json({ error: 'Session not found' }); return; }
  const visible = req.body?.remoteVisible === true;
  if (visible) {
    setVisibleEverywhere(id, true);
    void announceShared([id]);
  } else {
    stopSharing(id);
  }
  res.json({ success: true, remoteVisible: visible });
});

// ---- "Share new sessions with my devices" (Oct 2026, by request) — this Mac only ----

router.get('/sharing-default', (req: Request, res: Response) => {
  if (!requestIsLocal(req)) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ ok: true, shareNewSessions: isShareNewSessionsOn() });
});

router.put('/sharing-default', (req: Request, res: Response) => {
  if (!requestIsLocal(req)) { res.status(404).json({ error: 'Not found' }); return; }
  const on = req.body?.shareNewSessions;
  if (typeof on !== 'boolean') { res.status(400).json({ error: 'shareNewSessions must be true or false' }); return; }
  try {
    setShareNewSessions(on);
  } catch (err) {
    log.error('api', `Saving the share-new-sessions setting failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ error: 'Could not save the setting' });
    return;
  }
  log.info('api', `Share new sessions with remote devices: ${on ? 'on' : 'off'}`);
  res.json({ ok: true, shareNewSessions: on });
});

// "Show secret files on my phones" (Dec 18 2026, by request) — this Mac only (mobile/phoneSecretsSetting.ts).
router.use(createPhoneSecretsRouter(requestIsLocal, (on) => log.info('api', `Show secret files on phones: ${on ? 'on' : 'off'}`)));

/** Share every open session at once (the setting covers only sessions that appear later). */
router.post('/sessions/share-all', async (req: Request, res: Response) => {
  if (!requestIsLocal(req)) { res.status(404).json({ error: 'Not found' }); return; }
  const changed = Object.values(getAllSessions())
    .filter((s) => s.status !== 'ended' && s.remoteVisible !== true)
    .map((s) => s.sessionId);
  for (const id of changed) setSessionRemoteVisible(id, true);
  if (changed.length > 0) {
    roomsService.republish();
    alertsService.republish();
    republishNotifications();
    await announceShared(changed);
  }
  res.json({ ok: true, shared: changed.length });
});

router.put('/sessions/:id/pinned', (req: Request, res: Response) => {
  const body = validateBody(pinnedSchema, req.body, res);
  if (!body) return;
  setSessionPinned(str(req.params.id), body.pinned);
  void announceCard(str(req.params.id));
  res.json({ ok: true });
});

// The PINNED frame's order after a drag (Nov 18 2026). Not under /sessions/:id, which would read
// "pinned-order" as a session id. A remote device may only place the sessions shared with it.
router.put('/pinned-order', (req: Request, res: Response) => {
  const body = validateBody(pinnedOrderSchema, req.body, res);
  if (!body) return;
  const local = seesEverySession(req);
  if (!local && body.sessionIds.some((id) => !canSeeSession(false, getSession(id)))) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }
  // A phone (Nov 18 2026) sends only the pins it can see; the ones it can't keep their places.
  const visible = local ? undefined : (id: string) => canSeeSession(false, getSession(id));
  res.json({ ok: true, changed: setPinnedOrder(body.sessionIds, visible) });
});

// Alert levels (Nov 25 2026): the level table, a session's level, and the older Mute and Alert routes as levels.
router.use(createAlertLevelRouter({ getSession, setSessionAlertLevel, setSessionCardEffect, rooms: () => roomsService.current(), isLocal: mayManageMac }));

// Update session accent color
router.put('/sessions/:id/accent-color', (req: Request, res: Response) => {
  const body = validateBody(accentColorSchema, req.body, res);
  if (!body) return;
  setSessionAccentColor(str(req.params.id), body.color);
  res.json({ ok: true });
});

// Update session character model
router.put('/sessions/:id/character-model', (req: Request, res: Response) => {
  const body = validateBody(characterModelSchema, req.body, res);
  if (!body) return;
  setSessionCharacterModel(str(req.params.id), body.model);
  res.json({ ok: true });
});

/** What a summary is asked for when the caller gives no template of its own. */
const DEFAULT_SUMMARY_TEMPLATE = 'Summarize this Claude Code session in detail.';

/**
 * How the summarize route runs Claude, for every caller (Ruling P3-25): print mode on haiku, with no tools (`--tools`
 * and an empty string, its own argument) and no MCP servers (`--strict-mcp-config` with no `--mcp-config`). The
 * transcript is text a session wrote, so the run that reads it can do nothing but write a summary.
 */
export const SUMMARIZE_CLAUDE_ARGS: readonly string[] = ['-p', '--model', 'haiku', '--tools', '', '--strict-mcp-config'];

/**
 * Summarize session using Claude CLI.
 * The one caller is the central MCP tool `session_summarize` (the in-app Summary UI was removed Nov 6 2026);
 * a body may still carry { context, promptTemplate }.
 * If custom_prompt is provided, use it directly as the prompt template. A central's (`mcp:` caller's) custom_prompt is
 * added to AASC's own template instead, never in place of it, and its promptTemplate is not read (Ruling P3-25).
 */
router.post('/sessions/:id/summarize', async (req: Request, res: Response) => {
  // Rate limit: max 2 concurrent summarize requests
  if (activeSummarizeRequests >= MAX_CONCURRENT_SUMMARIZE) {
    res.status(429).json({ success: false, error: 'Too many concurrent summarize requests (max 2)' });
    return;
  }
  activeSummarizeRequests++;

  const sessionId = str(req.params.id);
  const body = validateBody(summarizeSchema, req.body, res);
  if (!body) {
    activeSummarizeRequests--;
    return;
  }
  const { context, promptTemplate: bodyPromptTemplate, custom_prompt: customPrompt } = body;

  // Determine prompt template: custom_prompt > bodyPromptTemplate > default; a central's prompt only adds to the default.
  const fromCentral = str(req.headers['x-aasc-client-id']).startsWith(MCP_CLIENT_PREFIX);
  const promptTemplate = fromCentral
    ? customPrompt
      ? `${DEFAULT_SUMMARY_TEMPLATE}\n\nThe summary should also cover: ${customPrompt}`
      : DEFAULT_SUMMARY_TEMPLATE
    : customPrompt || bodyPromptTemplate || DEFAULT_SUMMARY_TEMPLATE;

  const summaryPrompt = `${promptTemplate}\n\n--- SESSION TRANSCRIPT ---\n${context}`;

  try {
    const summary = await runPrint('claude', SUMMARIZE_CLAUDE_ARGS, summaryPrompt, 60000);

    // Store summary in memory
    setSummary(sessionId, summary);
    archiveSession(sessionId, true);

    activeSummarizeRequests--;
    res.json({ ok: true, summary });
  } catch (err: unknown) {
    activeSummarizeRequests--;
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Summarize error: ${msg}`);
    res.status(500).json({ success: false, error: 'Summarize failed' });
  }
});

// The peek's Summary (Nov 18 2026): a few lines on what the session has done, from its newest prompts and
// last replies only (server/sessionRecap.ts caps the input). Answers 202 at once; the summary arrives on the
// session (`recap`) as an update. It does NOT archive, unlike /summarize above. Runs the same tool-less,
// MCP-less `claude -p` on the small model.
const recapService = createRecapService({
  getSession,
  setRecap: setSessionRecap,
  runModel: (prompt) => runPrint('claude', SUMMARIZE_CLAUDE_ARGS, prompt, 60000),
});

router.post('/sessions/:id/recap', (req: Request, res: Response) => {
  const outcome = recapService.request(str(req.params.id));
  if (!outcome.ok) {
    res.status(outcome.status).json({ success: false, error: outcome.error });
    return;
  }
  res.status(202).json({ ok: true, state: outcome.state });
});

// POST /sessions/:id/explain — ✦ Explain in the AGENTS tab (stepExplain.ts): one step or one subagent in plain
// words. Under the /sessions/:id visibility gate; the same tool-less, MCP-less `claude -p` as the recap.
router.use(createStepExplainRouter(createStepExplainService({
  getSession,
  runModel: (prompt) => runPrint('claude', SUMMARIZE_CLAUDE_ARGS, prompt, EXPLAIN_TIMEOUT_MS),
  readSubagent: readSubagentContext,
})));

// ── SSH Keys ──

router.get('/ssh-keys', (_req: Request, res: Response) => {
  res.json({ keys: listSshKeys() });
});

// ── Tmux Sessions ──

router.post('/tmux-sessions', async (req: Request, res: Response) => {
  const body = validateBody(tmuxSessionsSchema, req.body, res);
  if (!body) return;
  try {
    const resolvedHost = body.host || 'localhost';
    const username = body.username || getDefaultUsername() || (isLocalHost(resolvedHost) ? 'local' : null);
    if (!username) { res.status(400).json({ error: 'username required' }); return; }
    const config: TerminalConfig = {
      host: resolvedHost,
      port: body.port || 22,
      username,
      authMethod: body.authMethod || 'key',
      privateKeyPath: body.privateKeyPath,
      workingDir: '~',
      command: '',
      password: body.password,
    };
    const sessions = await listTmuxSessions(config);
    // A phone with Full control: not the ones that hold an unshared session (mobile/phoneTmux.ts).
    const mayAttach = req.app.locals.phoneMayAttachTmux as ((name: string) => boolean) | undefined;
    const hide = hasFullControl(req) && isThisMachineHost(body.host || '');
    res.json({ sessions: hide ? sessions.filter((s) => mayAttach?.(s.name) === true) : sessions });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Tmux session list failed: ${msg}`);
    res.status(500).json({ error: 'Failed to list tmux sessions' });
  }
});

// ── Terminals ──

/**
 * Type a restored session's launch line. A workspace restore paces its launches a few at a time
 * (launchQueue.ts): 61 `claude --resume` started at once took up to 6 minutes to come up.
 */
function typeRestoredLaunch(terminalId: string, line: string, paced: boolean): void {
  if (!paced) {
    writeWhenReady(terminalId, line);
    return;
  }
  enqueueRestoreLaunch(terminalId, () => { void writeWhenReady(terminalId, line); });
}

router.post('/terminals', async (req: Request, res: Response) => {
  // A central never starts another central (Ruling P4-8): its own calls carry `mcp:<centralId>`. Looked at before
  // the body is read, on the raw header, so nothing it sends can mint one. Its plain sessions are its workers.
  if (req.body?.central !== undefined && str(req.headers['x-aasc-client-id']).startsWith(MCP_CLIENT_PREFIX)) {
    log.warn('api', 'Refused a central request from a central');
    res.status(403).json({ ok: false, code: 'CENTRAL_FROM_CENTRAL', error: 'A central session cannot start another central.' });
    return;
  }
  const body = validateBody(terminalCreateSchema, req.body, res);
  if (!body) return;

  // A central (server/mcp). A popup is never one, and a fork is not launched as one: its central request is
  // dropped rather than failing a restore. A fork that was made a Global central since (mcp/promote.ts) names the
  // central it is, and comes back as it under the same rules as any other card. A request that brings back a central (a workspace restore, a
  // pinned respawn: `centralAskOf`) is never refused over its central (Rulings 16 and 18): it comes back as
  // that central, or as a plain session. A NEW central is refused when it cannot be a working one, and only
  // this Mac may ask for one.
  const promotedFork = body.central?.kind === 'global' && body.central.centralId !== undefined;
  const centralRequest = body.isFloating || (body.isFork && !promotedFork) ? undefined : body.central;
  if (body.central && !centralRequest) log.warn('api', 'Dropped a central request for a fork or floating session');
  const centralAsk = centralRequest ? centralAskOf(req, centralRequest, body.originalSessionId) : null;
  if (centralAsk?.kind === 'new' && centralRequest?.kind === 'agenda') {
    res.status(400).json({ ok: false, error: 'The Agenda session is started from its own seat' });
    return;
  }
  if (centralAsk?.kind === 'new' && !requestIsLocal(req)) {
    res.status(403).json({ ok: false, error: CENTRAL_LOCAL_ONLY });
    return;
  }
  // Plan 18 F-1 (Dec 19 2026): a remote sign-in (password, paired computer, a paired phone after its own rule)
  // starts a session on this Mac only in a known or shared project folder, or a non-hidden, non-private folder
  // under home, never home itself; and in the real folder that was checked. This Mac itself is not narrowed.
  // A computer with Full control here isn't narrowed either.
  if (!seesEverySession(req) && body.resumeSessionId && !remoteMayResume(body.resumeSessionId)) {
    res.status(404).json({ ok: false, error: 'Session not found' });
    return;
  }
  if (!seesEverySession(req) && isThisMachineHost(body.host || '') && res.locals.phoneLaunchChecked !== true) {
    const shared = Object.values(getAllSessions())
      .filter((s) => canSeeSession(false, s))
      .map((s) => s.projectPath)
      .filter((p): p is string => typeof p === 'string' && p !== '');
    const known = listKnownProjects();
    const folder = launchFolderDecision(body.workingDir || '', [...known, ...shared], homedir(), known);
    if (!folder.ok) {
      log.warn('api', `Refused a remote session start: ${folder.reason}`);
      res.status(403).json({ ok: false, code: 'FOLDER_NOT_ALLOWED', error: folder.reason });
      return;
    }
    body.workingDir = folder.workingDir;
    body.requireExistingDir = true;
    // In a folder Claude Code has never worked in, the person answers its trust prompt (its hooks and MCP
    // servers run once trusted); the dashboard doesn't confirm it for a remote device, as for a phone.
    if (!folder.known) res.locals.phoneUntrustedFolder = true;
  }
  if (centralAsk?.kind === 'plain') logCentralDropped(restoredSessionLabel(body), centralAsk.centralId, centralAsk.reason);
  const wantsCentral = centralAsk !== null && centralAsk.kind !== 'plain';
  // Until its card exists, a central's terminal belongs to nobody: a failure before then closes it.
  let unclaimedCentralTerminal: { terminalId: string; central: SessionCentralMarker } | null = null;

  // Capacity: reserve every PTY this request will spawn. An ops shell does not
  // consume session budget, so a session created with the "Commands Terminal"
  // box ticked no longer costs two of the fifty session slots.
  const capacity = checkTerminalCapacity(getTerminals(), {
    sessions: 1,
    ops: body.enableOpsTerminal ? 1 : 0,
  });
  if (!capacity.ok) {
    res.status(429).json({ success: false, error: capacity.error });
    return;
  }

  try {
    // Normalize any local address (IP, hostname, .local) to 'localhost' so that
    // dedup matching, PTY creation, and stored sshHost are all consistent.
    const resolvedHost = isLocalHost(body.host || '') ? 'localhost' : (body.host || 'localhost');

    // Opt-in (see `requireExistingDir`): checked before anything is saved or spawned. `~` is expanded the way
    // `createTerminalSession` does it, so both sides mean the same directory. A directory on another machine
    // says nothing about this disk, so it is not checked.
    if (body.requireExistingDir && resolvedHost === 'localhost' && body.workingDir) {
      const dir = body.workingDir.startsWith('~') ? body.workingDir.replace(/^~/, homedir()) : body.workingDir;
      let isDirectory = false;
      try { isDirectory = statSync(dir).isDirectory(); } catch { /* missing or unreadable */ }
      if (!isDirectory) {
        res.status(400).json({ success: false, error: `Directory not found: ${body.workingDir}` });
        return;
      }
    }

    const username = body.username || getDefaultUsername() || (resolvedHost === 'localhost' ? 'local' : null);
    if (!username) {
      res.status(400).json({ success: false, error: 'username required — set it once in "+ NEW SESSION" and it will be reused' });
      return;
    }
    saveLastUsername(username);

    const config: TerminalConfig = {
      host: resolvedHost,
      port: body.port || 22,
      username,
      authMethod: body.authMethod || 'key',
      privateKeyPath: body.privateKeyPath,
      workingDir: body.workingDir || '~',
      command: body.command ?? 'claude',
      password: body.password,
    };

    // Tmux modes
    if (body.tmuxSession) config.tmuxSession = body.tmuxSession;
    if (body.useTmux) config.useTmux = true;
    if (body.sessionTitle) config.sessionTitle = body.sessionTitle;
    // Scrub a contaminated `--model` baked into a restored startupCommand (older
    // snapshots launched with e.g. `claude-opus-4-8[1m]`) so the raw startup-launch
    // write below and any later reconnect don't break the shell. And drop a central's MCP flags
    // (server/mcp/launch.ts) that a stored `ps` capture carries: replayed raw into a shell they are
    // mangled, and the token placeholder in them is expanded wherever the shell holds a token.
    if (body.startupCommand) config.startupCommand = stripCentralLaunch(sanitizeModelInCommand(body.startupCommand));
    if (body.permissionMode) config.permissionMode = body.permissionMode;
    if (body.effortLevel) config.effortLevel = body.effortLevel;
    if (body.model) config.model = body.model;
    if (body.remoteControlName) config.remoteControlName = body.remoteControlName;
    if (body.pinned) config.pinned = body.pinned;
    if (body.pinned && body.pinOrder !== undefined) config.pinOrder = body.pinOrder;
    if (body.muted) config.muted = body.muted;
    if (body.handsOff) config.handsOff = true;
    if (body.groupPrivate) config.groupPrivate = true;
    if (isLiteHookLevel(body.hookLevel)) config.hookLevel = 'lite';
    if (body.alerted) config.alerted = body.alerted;
    if (body.alertLevel) config.alertLevel = body.alertLevel;
    if (body.cardEffectOff) config.cardEffectOff = true;
    if (body.accentColor) config.accentColor = body.accentColor;
    if (body.characterModel) config.characterModel = body.characterModel;
    if (body.remark) config.remark = body.remark;
    if (body.isFork) config.isFork = true;
    if (body.isFloating) config.isFloating = true;
    if (body.originSessionId) config.originSessionId = body.originSessionId;
    // A paired phone's launch in a folder no agent has used (the phone profile says so):
    // the person on the phone answers Claude's folder-trust prompt, not the dashboard.
    if (res.locals.phoneUntrustedFolder === true || body.autoConfirmTrust === false) config.autoConfirmTrust = false;

    // Resolve API key from request body only (no DB lookup)
    if (body.apiKey) {
      config.apiKey = body.apiKey;
    }

    // Deduplicate: if an active session with matching config already exists, return it
    // Skip deduplication when forceNew is explicitly requested (e.g. Quick session modal)
    // A remote device is never handed a hidden session as "the one already running
    // here": its id is not the device's to learn (AASC-28). It gets a new one.
    const isLocalCaller = requestIsLocal(req);
    const reusable = (s: Parameters<typeof canSeeSession>[1]): boolean => requestSees(req, s);
    // A built-in seat that runs already is that session: a restore racing its Start must not open a second agent.
    if (centralAsk?.kind === 'relaunch') {
      const seats = serverBuiltinSeats();
      await seats.settled(centralAsk.input.centralId);
      const seated = seats.seatOf(centralAsk.input.centralId) === null ? null : seats.running(centralAsk.input.centralId);
      const card = seated === null ? null : getSession(seated);
      if (card && reusable(card)) {
        res.json({ ok: true, terminalId: card.sessionId, deduplicated: true, hasTerminal: !!card.terminalId });
        return;
      }
    }
    if (!body.forceNew) {
      // Priority 1: exact match by originalSessionId (workspace snapshot restart)
      // This correctly distinguishes multiple sessions sharing the same project path.
      if (body.originalSessionId) {
        const byId = getSession(body.originalSessionId);
        if (byId && byId.status !== SESSION_STATUS.ENDED && !byId.archived && reusable(byId)) {
          log.info('api', `Deduplicated by originalSessionId — reusing session ${byId.sessionId} for ${resolvedHost}:${config.workingDir}`);
          res.json({ ok: true, terminalId: byId.sessionId, deduplicated: true, hasTerminal: !!byId.terminalId });
          return;
        }
      }
      // Priority 2: match by config (host + path + command).
      // Skip when originalSessionId is provided — the caller (workspace import)
      // has authoritative IDs, and config-based fuzzy match can collapse distinct
      // sessions that share a workDir + command but differ only by conversation
      // UUID (e.g. multiple Claude sessions in the same project directory).
      // Skip for a central too: a session that merely runs the same command there is not the central asked for.
      if (!body.originalSessionId && !wantsCentral) {
        const existing = findActiveSessionByConfig(config);
        if (existing && reusable(existing)) {
          log.info('api', `Deduplicated terminal creation — reusing session ${existing.sessionId} for ${resolvedHost}:${config.workingDir}`);
          res.json({ ok: true, terminalId: existing.sessionId, deduplicated: true, hasTerminal: !!existing.terminalId });
          return;
        }
      }
    }

    // Workspace restore resume: rebuild Claude/Codex launch commands to resume
    // the actual conversation instead of blindly re-running sshConfig.command.
    const resumeId = body.resumeSessionId;
    if (resumeId) holdHistory(resumeId, res);
    let resumeLaunchCmd: string | null = null;
    if (resumeId) {
      const resumeFolder = expandHome(config.workingDir || '~', homedir());
      resumeLaunchCmd = buildResumeCommand(
        {
          startupCommand: config.startupCommand,
          sshCommand: config.command || 'claude',
          sshConfig: { command: config.command || 'claude', host: resolvedHost },
          // Where the conversation is filed: with its transcript found there, the line carries no blank fallback.
          // A folder that is gone keeps it: the shell opens in the home folder, where claude would not find it.
          projectPath: existsSync(resumeFolder) ? resumeFolder : undefined,
          permissionMode: body.permissionMode,
          // Re-apply the session's creation-time model + effort on resume.
          // Without threading these through, applyClaudeLaunchFlags inside
          // buildResumeCommand receives undefined and the restored session comes
          // back at the DEFAULT effort/model (workspace-restore resume was the
          // only relaunch path that dropped them).
          model: config.model,
          effortLevel: config.effortLevel,
        },
        resumeId,
      );
    }

    // Workspace import may intentionally send command='' plus startupCommand for
    // raw shell commands containing metacharacters. Keep the shell spawn blank,
    // then write the startup command after the prompt is ready.
    // A central's raw startup command is typed with a bare claude / codex word, as reconnect does (ps records
    // Codex as its native binary's path), so its MCP flags can be put on it.
    const startupCommand = wantsCentral && config.startupCommand ? bareCliCommand(config.startupCommand) : config.startupCommand;
    const startupLaunchCmd = !resumeLaunchCmd && config.command === ''
      ? buildStartupLaunchCommand(startupCommand, config.sessionTitle)
      : null;

    // A central (server/mcp) is minted here, after deduplication (a request answered with a live card must
    // not re-mint it: that would end the token its terminal holds) and right before the spawn. A restore
    // or respawn sends the card's centralId and gets the same central back with a new token, or a plain
    // session when it cannot (Ruling 16: the card is never dropped over its central). A NEW central is
    // refused up front (400 / 409) when it could not be a working one.
    if (centralAsk?.kind === 'plain' && centralRequest?.kind === 'agenda') config.central = inertAgendaMarker();
    if (centralAsk && centralAsk.kind !== 'plain') {
      const centralContext: CentralLaunchContext = {
        command: resumeLaunchCmd ?? startupLaunchCmd ?? config.command ?? '',
        permissionMode: config.permissionMode ?? null,
        workingDir: config.workingDir || '~',
        isLocal: isLocalCaller,
        roomExists: (roomId) => roomsService.current().some((room) => room.id === roomId),
        remoteHost: resolvedHost !== 'localhost',
        tmux: !!(config.useTmux || config.tmuxSession),
        title: body.sessionTitle ?? null,
      };
      if (centralAsk.kind === 'relaunch') {
        // A new card: a central live in any terminal stays where it is, unless that is the shell the card being
        // brought back left behind when its agent died.
        config.central = relaunchCentralOrPlain(centralAsk.input, centralContext, restoredSessionLabel(body), {
          own: leftBehindTerminal(body.originalSessionId, centralAsk.input.centralId),
          isLive: isTerminalLive,
        }).central;
      } else {
        try {
          config.central = prepareCentralLaunch(centralAsk.input, centralContext);
        } catch (err: unknown) {
          const refusal = centralLaunchRefusal(err, Object.values(getAllSessions()));
          if (!refusal) throw err;
          res.status(refusal.status).json(refusal.body);
          return;
        }
      }
    }

    // When resuming, spawn terminal with empty command so createTerminal skips
    // auto-launch (the resume command contains `||` which can't pass shell-metachar
    // validation). We write the actual launch command via writeWhenReady below,
    // after the shell is ready.  Set deferredLaunch=true so sshManager still
    // registers a pendingLink — without it, SessionStart hooks from sessions
    // sharing a workDir collapse onto a single card during workspace import.
    const terminalConfig: TerminalConfig = resumeLaunchCmd || startupLaunchCmd
      ? { ...config, command: '', deferredLaunch: true }
      : config;
    // A central whose terminal does not start is revoked: no PTY holds its token.
    const terminalId = await spawnCentralTerminal(config.central, () => createTerminal(terminalConfig, null));
    if (config.central) unclaimedCentralTerminal = { terminalId, central: config.central };
    if (body.prefillOutput && isLocalCaller) prefillTerminalOutput(terminalId, body.prefillOutput);

    // Create ops terminal (blank shell for manual commands) if requested
    let opsTerminalId: string | undefined;
    if (body.enableOpsTerminal) {
      const opsConfig: TerminalConfig = {
        ...config,
        command: '',          // empty = no auto-launch, just a shell prompt
        sessionTitle: undefined,
        label: undefined,
        isOps: true,          // excluded from the session budget (terminalCapacity.ts)
        central: undefined,   // a central's token goes in one PTY: the agent's, never its ops shell
        hookLevel: undefined, // the Automation mark is the agent's; an agent started by hand in the ops shell reports in full
      };
      opsTerminalId = await createTerminal(opsConfig, null);
    }

    // Create session card immediately so it appears in the dashboard.
    // Resume imports keep the original config.command while spawning a transient
    // blank shell. Raw startup-command imports intentionally store command=''
    // and keep the full launch string in startupCommand.
    // A session a remote device starts is shared with remote devices from its
    // first broadcast, or the device that asked for it could never see it
    // (AASC-28). Only the new card: a device still can't unhide another one.
    // A remote device's launch is shared with it. The Mac's restore passes the saved choice; with
    // none, the "share new sessions" default applies (sessionStore → shareDefault.ts).
    const remoteVisible = seesEverySession(req) ? body.remoteVisible : true;
    await createTerminalSession(terminalId, remoteVisible === undefined ? config : { ...config, remoteVisible }, opsTerminalId);
    unclaimedCentralTerminal = null;

    // The device that launched a session controls it. This is what makes the
    // "joining device is a spectator by default" rule fall out with no extra
    // step: the desktop app creates (or restores) the sessions, so it holds
    // every baton, and a phone that connects later finds them all taken.
    // `migrateControl` carries the claim across the term-* → UUID re-key.
    const creator = clientIdFromRequest(req);
    if (creator) presence.noteControlActivity(terminalId, creator);

    // Register alias so subsequent workspace import calls can dedup by originalSessionId.
    // Without this, sessions sharing the same workDir/command but different titles
    // (e.g. "Other Task" and "Email Tracker" both in ~/) would be incorrectly collapsed.
    if (body.originalSessionId) {
      registerSessionAlias(body.originalSessionId, terminalId);
    }
    // Until a hook re-keys the card, this is how it knows its conversation (Session.launchResumeId).
    const conversationId = resumeLaunchCmd && resumeId ? resumeId : null;
    const agent = /^(?:\S*\/)?(claude|codex)(?:\s|$)/.exec(config.command || config.startupCommand || '')?.[1] as 'claude' | 'codex' | undefined;
    // Only the device that restores the workspace, on this Mac: a request elsewhere names any id it likes.
    const restores = isLocalCaller && presence.holdsRestoreClaim(clientIdFromRequest(req));
    if (restores && body.originalSessionId && agent && !clientIdFromRequest(req)?.startsWith(MCP_CLIENT_PREFIX) && !config.central && !config.isFloating) {
      try {
        restoreWorker(
          { terminalId, conversationId, oldId: body.originalSessionId, handsOff: config.handsOff === true, folder: config.workingDir ?? '', cli: agent, now: Date.now() },
          workers,
        );
      } catch (err) {
        log.warn('mcp', `Restoring a worker's owner failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (conversationId) setLaunchResumeId(terminalId, conversationId);

    // Inject the resume command once the shell is ready.
    // For remote SSH sessions, prepend `cd` + AGENT_MANAGER_TERMINAL_ID export since
    // SSH doesn't forward env vars and createTerminal skipped its own prefix.
    if (resumeLaunchCmd && resumeId) {
      const isRemote = !!(config.host && config.host !== 'localhost' && config.host !== '127.0.0.1');
      let prefix = '';
      if (isRemote) {
        prefix += `export AGENT_MANAGER_TERMINAL_ID='${terminalId.replace(/'/g, "'\\''")}' && `;
        if (config.workingDir) prefix += `cd '${config.workingDir.replace(/'/g, "'\\''")}' && `;
      }
      typeRestoredLaunch(terminalId, `${prefix}${resumeLaunchCmd}\r`, body.restoreBatch === true);
      log.info('api', `Workspace resume: ${resumeId.slice(0, 8)} → terminal ${terminalId.slice(0, 16)} (${resumeLaunchCmd.slice(0, 120)}${resumeLaunchCmd.length > 120 ? '…' : ''})`);
      // Restore ultracode (launched at xhigh above) so a resumed session comes
      // back at the SAME effort it was created with.
      maybeInjectUltracode(terminalId, config.effortLevel, resumeLaunchCmd);
    }

    if (startupLaunchCmd) {
      const isRemote = !!(config.host && config.host !== 'localhost' && config.host !== '127.0.0.1');
      let prefix = '';
      if (isRemote) {
        prefix += `export AGENT_MANAGER_TERMINAL_ID='${terminalId.replace(/'/g, "'\\''")}' && `;
        if (config.workingDir) prefix += `cd '${config.workingDir.replace(/'/g, "'\\''")}' && `;
      }
      typeRestoredLaunch(terminalId, `${prefix}${startupLaunchCmd}\r`, body.restoreBatch === true);
      log.info('api', `Workspace startup command: terminal ${terminalId.slice(0, 16)} (${startupLaunchCmd.slice(0, 120)}${startupLaunchCmd.length > 120 ? '…' : ''})`);
    }

    res.json({ ok: true, terminalId });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Terminal creation failed: ${msg}`);
    // A central's terminal that never got its card (the ops shell or the card failed) holds a token nobody sees.
    if (unclaimedCentralTerminal) {
      discardCentralTerminal(unclaimedCentralTerminal.central, unclaimedCentralTerminal.terminalId, closeTerminal);
    }
    res.status(500).json({ success: false, error: 'Failed to create terminal' });
  }
});

router.get('/terminals', (req: Request, res: Response) => {
  const all = getTerminals();
  // A remote device lists only the terminals of sessions shared with it (AASC-25).
  const full = hasFullComputer(req);
  const terminals = requestIsLocal(req)
    ? all
    : all.filter((t) => {
      const sessionId = sessionIdOfTerminal(t.terminalId);
      const session = sessionId ? getSession(sessionId) : null;
      return remoteSeesSession(full, session);
    });
  res.json({ terminals });
});

// Register an externally-created terminal with the session store. Creates a
// session card and pending link WITHOUT spawning a PTY — the caller already owns
// the PTY process. Its one caller, the Electron IPC PTY host, was removed in
// Nov 2026; the route stays for API compatibility.
const terminalRegisterSchema = z.object({
  terminalId: z.string().min(1),
  host: z.string().default('localhost'),
  workingDir: z.string().default('~'),
  command: z.string().default('claude'),
  label: z.string().optional(),
  sessionTitle: z.string().optional(),
  source: z.string().optional(),
});

router.post('/terminals/register', requireLocalOnly, async (req: Request, res: Response) => {
  const body = validateBody(terminalRegisterSchema, req.body, res);
  if (!body) return;

  try {
    const config: TerminalConfig = {
      host: body.host,
      workingDir: body.workingDir,
      command: body.command,
      sessionTitle: body.sessionTitle,
    };

    // Create the session card (no PTY spawn — the caller owns the process)
    const session = await createTerminalSession(body.terminalId, config);

    log.info('api', `Registered external terminal ${body.terminalId} → ${body.host}:${body.workingDir}`);
    res.json({ ok: true, terminalId: body.terminalId, sessionId: session.sessionId });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `External terminal registration failed: ${msg}`);
    res.status(500).json({ ok: false, error: 'Registration failed' });
  }
});

router.delete('/terminals/:id', requireVisibleTerminal, (req: Request, res: Response) => {
  noteTerminalCloser(str(req.params.id), clientIdFromRequest(req)); // Ruling P4-24
  closeTerminal(str(req.params.id));
  res.json({ ok: true });
});

// Snapshot the ring-buffer output for a terminal. Used by the REVIEW tab to
// capture floating-session output at close time, but useful for any consumer
// that wants the current visible buffer without subscribing to the ws stream.
router.get('/terminals/:id/output', requireVisibleTerminal, async (req: Request, res: Response) => {
  const { getTerminalOutputBuffer } = await import('./sshManager.js');
  const id = str(req.params.id);
  const base64 = getTerminalOutputBuffer(id);
  if (base64 === null) {
    res.status(404).json({ error: 'Terminal not found' });
    return;
  }
  res.json({ ok: true, output: base64 });
});

// Write data to a terminal's PTY (used by queue prompt send)
const QUEUE_IMAGE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Delete queue-image files older than QUEUE_IMAGE_TTL_MS, except one a waiting prompt names. Best-effort; never throws. */
function cleanupQueueImages(): void {
  try {
    if (!existsSync(QUEUE_IMAGES_DIR)) return;
    const now = Date.now();
    const files = readdirSync(QUEUE_IMAGES_DIR);
    let queued: string | null = null;
    for (const name of files) {
      if (!name.startsWith('queue-img-')) continue;
      const fp = join(QUEUE_IMAGES_DIR, name);
      try {
        const stat = statSync(fp);
        if (now - stat.mtimeMs > QUEUE_IMAGE_TTL_MS) {
          queued ??= JSON.stringify(db.getAllSessionQueues().map((q) => q.items));
          if (queued.includes(name)) continue;
          rmSync(fp, { force: true });
        }
      } catch { /* ignore per-file errors */ }
    }
  } catch { /* directory gone or not readable */ }
}

// Sweep once on module load, then hourly thereafter.
cleanupQueueImages();
setInterval(cleanupQueueImages, 60 * 60 * 1000).unref();

/** POST /api/queue-images — save base64 images to temp files, return their paths and ids (file names) */
router.post('/queue-images', (req: Request, res: Response) => {
  const schema = z.object({
    images: z.array(z.object({
      name: z.string().max(255),
      dataUrl: z.string(),
    })).max(10),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  // Opportunistic cleanup on write — cheap when nothing is stale.
  cleanupQueueImages();
  const saved = saveQueueImages(parsed.data.images, QUEUE_IMAGES_DIR);
  const paths = saved.filter((path): path is string => path !== null);
  // `failed`: how many of them have no path here. A sender must not type a prompt without its photo.
  res.json({ ok: true, paths, ids: paths.map(queueImageId), failed: saved.length - paths.length });
});

// POST /api/queue-media — a prompt's video, streamed to the same folder (Oct 27 2026).
router.use(createQueueMediaRouter());

// POST /api/terminal-files — a file pasted into, or picked for, a terminal's prompt (Nov 26 2026).
router.use(createTerminalFilesRouter());

// GET /api/sessions/:id/prompt-images — the images a prompt was sent with, kept by AASC (Dec 4 2026).
router.use(createPromptImagesRouter(requireVisibleSession));

// Prefill a terminal's output ring buffer with saved data (base64).
// Used during workspace import to restore previous terminal scrollback.
router.post('/terminals/:id/prefill-output', requireLocalOnly, (req: Request, res: Response) => {
  const terminalId = str(req.params.id);
  const { data } = req.body || {};
  if (!data || typeof data !== 'string') {
    res.status(400).json({ error: 'Missing or invalid "data" field (base64)' });
    return;
  }
  const ok = prefillTerminalOutput(terminalId, data);
  if (!ok) {
    res.status(404).json({ error: 'Terminal not found' });
    return;
  }
  res.json({ ok: true });
});

/**
 * May this request type into the terminal? A remote device types only while it holds the session's
 * control baton, the same rule as terminal_input on the live connection (AASC-25). Unlike a socket,
 * an anonymous remote request is not arbitrated: it is refused (409, already sent).
 */
function mayTypeInto(req: Request, res: Response, terminalId: string): boolean {
  if (requestIsLocal(req)) {
    // A terminal client has no queue of its own: what it sends, a person typed.
    if (clientRoleOf(req) === 'cli') {
      workers.release(terminalId, 'adopted');
      disownSession(terminalId);
    }
    return true;
  }
  const clientId = clientIdFromRequest(req);
  const sessionId = sessionIdOfTerminal(terminalId);
  if (!clientId || !sessionId || !presence.noteControlActivity(sessionId, clientId)) {
    res.status(409).json({ error: 'This device was not recognised. Reload it and try again.', code: 'CONTROL_HELD' });
    return false;
  }
  return true;
}

router.post('/terminals/:id/write', requireVisibleTerminal, (req: Request, res: Response) => {
  const terminalId = str(req.params.id);
  if (!mayTypeInto(req, res, terminalId)) return;
  const { data } = req.body || {};
  if (!data || typeof data !== 'string') {
    res.status(400).json({ error: 'Missing or invalid "data" field' });
    return;
  }
  if (data.length > 50 * 1024 * 1024) {
    res.status(400).json({ error: 'Data too large (max 50MB)' });
    return;
  }
  const terminals = getTerminals();
  const exists = terminals.some((t) => t.terminalId === terminalId);
  if (!exists) {
    res.status(404).json({ error: 'Terminal not found' });
    return;
  }
  // A send's text half, until its Enter: the queue's take-input waits for it (inputBoxCapture.ts).
  noteTerminalWrite(terminalId, data);
  noteTypedInput(terminalId, data);
  // A phone in Commands: the line it ran goes on this Mac's list.
  if (hasFullControl(req)) notePhoneShellInput(getTokenDeviceId(extractToken(req)), terminalId, data);
  writeToTerminal(terminalId, data);
  res.json({ ok: true });
});

// Move the text in Claude's input box (typed, or dictated with hold-Space) into the queue box:
// read it off the screen, clear the box, return the text (server/inputBoxCapture.ts). It types
// Ctrl+U into the terminal, so it follows /write's rules.
/** Why a take was refused: status, code and the toast the desktop shows. */
const TAKE_REFUSALS: Record<TakeRefusal, { status: number; code: string; error: string }> = {
  'no-terminal': { status: 404, code: 'TERMINAL_NOT_FOUND', error: 'Terminal not found' },
  'no-input-box': { status: 409, code: 'NO_INPUT_BOX', error: "Couldn't find Claude's input box on screen." },
  'not-agent': { status: 409, code: 'NOT_AGENT', error: "Claude isn't running in this terminal." },
  'send-in-progress': { status: 409, code: 'SEND_IN_PROGRESS', error: 'A prompt is being sent to this terminal. Try again in a moment.' },
  'has-paste': {
    status: 409,
    code: 'HAS_PASTE',
    error: "Claude's input box holds pasted text, which isn't on screen. Move that prompt by hand.",
  },
  'unknown-image': {
    status: 409,
    code: 'UNKNOWN_IMAGE',
    error: "An image in Claude's input box can't be read. Remove it there and try again, or move that prompt by hand.",
  },
};

/** Where AASC saves the images it types into a terminal: a terminal Cmd+V or 📎, and queue sends. */
const TYPED_IMAGE_ROOTS = [defaultTerminalFilesDir(), QUEUE_IMAGES_DIR];
const TAKEN_IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
/** One image's cap; the queue box then applies its own (10 images, ~6 MB together). */
const MAX_TAKEN_IMAGE_BYTES = 6 * 1024 * 1024;

/** A typed image as a queue attachment: only a regular file inside AASC's own folders. */
async function loadTakenImage(path: string): Promise<TakenImage | null> {
  try {
    const real = await realpathAsync(path);
    const roots = await Promise.all(TYPED_IMAGE_ROOTS.map((r) => realpathAsync(r).catch(() => null)));
    if (!roots.some((r) => r && real.startsWith(r + sep))) return null;
    const mime = TAKEN_IMAGE_MIME[extname(real).toLowerCase()];
    const info = await statAsync(real);
    if (!mime || !info.isFile() || info.size > MAX_TAKEN_IMAGE_BYTES) return null;
    return { name: basename(real), dataUrl: `data:${mime};base64,${(await readFileAsync(real)).toString('base64')}` };
  } catch {
    return null;
  }
}

/** Image `n` of the local Claude conversation in this terminal, from Claude's own files. */
async function claudeImageOf(terminalId: string, n: number): Promise<TakenImage | null> {
  const card = Object.values(getAllSessions()).find((s) => s.terminalId === terminalId && s.status !== SESSION_STATUS.ENDED);
  return card ? readClaudeImage(card.sessionId, n) : null;
}

// What Claude's input box holds, read off the screen and left as it is (Dec 4 2026): the queue box offers it
// as a suggestion, and Tab moves it with take-input. Read-only, so it needs only a visible terminal.
router.get('/terminals/:id/input-box', requireVisibleTerminal, async (req: Request, res: Response) => {
  const terminalId = str(req.params.id);
  try {
    const text = await peekInputBox(terminalId, {
      readScreen: readTerminalScreenCells,
      agentInFront: (id) => isAgentProcessName(getForegroundProcess(id)),
    });
    res.json({ success: true, data: { text } });
  } catch (err) {
    log.error('input-box', err instanceof Error ? err.message : String(err));
    res.status(500).json({ success: false, error: "Couldn't read Claude's input box" });
  }
});

router.post('/terminals/:id/take-input', requireVisibleTerminal, async (req: Request, res: Response) => {
  const terminalId = str(req.params.id);
  if (!mayTypeInto(req, res, terminalId)) return;
  try {
    const result = await takeInputBox(terminalId, {
      readScreen: readTerminalScreenCells,
      write: writeToTerminal,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      agentInFront: (id) => isAgentProcessName(getForegroundProcess(id)),
      sendPending: (id) => isSendPending(id),
      typedImages: (id) => typedImagePaths(id, TYPED_IMAGE_ROOTS),
      loadImage: loadTakenImage,
      claudeImage: claudeImageOf,
    });
    if (!result.ok) {
      const refusal = TAKE_REFUSALS[result.reason];
      res.status(refusal.status).json({ success: false, code: refusal.code, error: refusal.error });
      return;
    }
    res.json({ success: true, data: { text: result.text, cleared: result.cleared, images: result.images } });
  } catch (err) {
    log.error('take-input', err instanceof Error ? err.message : String(err));
    res.status(500).json({ success: false, error: "Couldn't read Claude's input box" });
  }
});

// ── Team Endpoints ──

// Get team config from ~/.claude/teams/{teamName}/config.json
/**
 * A team reaches a remote device only through its lead session (AASC-29): the
 * config names every member, so a hidden team answers exactly like a missing one.
 */
function remoteMaySeeTeam(req: Request, team: { parentSessionId: string }): boolean {
  return requestSees(req, getSession(team.parentSessionId));
}

router.get('/teams/:teamId/config', (req: Request, res: Response) => {
  const team = getTeam(str(req.params.teamId));
  if (!team || !remoteMaySeeTeam(req, team)) {
    res.status(404).json({ error: 'Team not found' });
    return;
  }
  if (!team.teamName) {
    res.status(404).json({ error: 'Team has no name — cannot locate config' });
    return;
  }
  const config = readTeamConfig(team.teamName);
  if (!config) {
    res.json({ teamName: team.teamName, config: null });
    return;
  }
  res.json({ teamName: team.teamName, config });
});

// Attach to a team member's tmux pane terminal
router.post('/teams/:teamId/members/:sessionId/terminal', async (req: Request, res: Response) => {
  // Capacity: a tmux attach spawns one shell and shows a member's pane.
  const capacity = checkTerminalCapacity(getTerminals(), { sessions: 1 });
  if (!capacity.ok) {
    res.status(429).json({ success: false, error: capacity.error });
    return;
  }

  const teamId = str(req.params.teamId);
  const sessionId = str(req.params.sessionId);

  // Validate team exists
  const team = getTeam(teamId);
  if (!team || !remoteMaySeeTeam(req, team)) {
    res.status(404).json({ error: 'Team not found' });
    return;
  }

  // Validate session belongs to this team
  const isMember = sessionId === team.parentSessionId || team.childSessionIds.includes(sessionId);
  if (!isMember) {
    res.status(404).json({ error: 'Session is not a member of this team' });
    return;
  }

  // Get the member's session to find tmuxPaneId
  const session = getSession(sessionId);
  if (!session || !requestSees(req, session)) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }

  const tmuxPaneId = session.tmuxPaneId;
  if (!tmuxPaneId) {
    res.status(400).json({ error: 'Session does not have a tmux pane ID — member may not be running in tmux' });
    return;
  }

  try {
    const terminalId = await attachToTmuxPane(tmuxPaneId, null);
    res.json({ ok: true, terminalId, tmuxPaneId });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to attach to tmux pane ${tmuxPaneId}: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to attach to tmux pane' });
  }
});

// ---- Session History & DB endpoints (SQLite) ----

/**
 * History is a SECOND store, and hiding a live session does not hide its rows.
 *
 * `/db/search` and `/db/prompts` return prompt TEXT, so a remote client could
 * read the full content of a session that was withheld from its list — which
 * would make the visibility feature cosmetic. This mounts the same rule over
 * the history family.
 *
 * The rule for a remote client is: history is available only for sessions it
 * can currently see. An ARCHIVED session has no in-memory record to carry a
 * `remoteVisible` flag, so it resolves to hidden — deliberately. A session that
 * has ended can no longer be opted in through the UI, so treating "no live
 * record" as permissive would create a growing set of permanently readable
 * history that no control can revoke.
 *
 * Localhost is untouched: the desktop's History and Prompts views behave
 * exactly as before.
 */
function refuseHistory(req: Request, res: Response): void {
  log.warn('api', `Blocked remote ${req.method} ${req.baseUrl}${req.path} — history is host-only`);
  res.status(403).json({
    error: 'Session history is only available on the host machine',
    code: 'HISTORY_HOST_ONLY',
  });
}

/**
 * Only the session a request READS decides, never one it names on the side
 * (AASC-29). The old gate took `str(req.params.id) || str(req.query.sessionId)`,
 * but `params.id` is always empty in a `router.use` mount, so any request that
 * named a shared session in `?sessionId=` passed — and then listed, searched,
 * opened or deleted whatever its path pointed at.
 *
 *   /db/sessions               every session          → host only
 *   /db/sessions/:id[/…]       one session            → that session must be shared
 *   /db/search, /db/projects   across every session   → host only
 *   /db/prompts                the prompt trace       → only with ?session=<shared id>,
 *                                                       the filter the handler applies
 */
function requireSharedHistory(sessionOf: (req: Request) => string): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    if (requestIsLocal(req)) { next(); return; }
    const id = sessionOf(req);
    if (id && remoteSeesSession(hasFullComputer(req), getSession(id))) { next(); return; }
    refuseHistory(req, res);
  };
}

function requireLocalForHistory(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  refuseHistory(req, res);
}

/** The session id in `/db/sessions/<id>/…`, relative to the mount; '' for the list itself. */
function historyPathSessionId(req: Request): string {
  const first = req.path.split('/').filter(Boolean)[0] ?? '';
  try { return decodeURIComponent(first); } catch { return ''; }
}

const requireSharedSessionHistory = requireSharedHistory(historyPathSessionId);
router.use('/db/sessions', (req, res, next) => {
  // Full control deletes what the phone's Archived lists, too: a row archived while shared (mobile/archivedShared.ts).
  if (hasFullControl(req) && req.method === 'DELETE' && !getSession(historyPathSessionId(req)) && sharedArchivedRow(historyPathSessionId(req))) { next(); return; }
  requireSharedSessionHistory(req, res, next);
});
router.use('/db/prompts', requireSharedHistory((req) => str(req.query.session)));
router.use('/db/search', requireLocalForHistory);
router.use('/db/projects', requireLocalForHistory);

/**
 * Notes and their media are addressed by their own ids, so the /sessions/:id
 * and history gates never see a session. Resolve the owner first (AASC-29);
 * 404 for a hidden owner, the same answer as an unknown id.
 */
function requireNoteOfSharedSession(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  const id = Number(str(req.params.id));
  const owner = Number.isInteger(id) ? db.getNoteSessionId(id) : null;
  if (owner && remoteSeesSession(hasFullComputer(req), getSession(owner))) { next(); return; }
  res.status(404).json({ error: 'Note not found' });
}

function requireMediaOfSharedSession(req: Request, res: Response, next: NextFunction): void {
  if (requestIsLocal(req)) { next(); return; }
  const owner = db.getNoteMedia(str(req.params.id))?.session_id;
  if (owner && remoteSeesSession(hasFullComputer(req), getSession(owner))) { next(); return; }
  res.status(404).json({ error: 'Not found' });
}


// Search/list sessions from DB (used by history panel, replaces IndexedDB reads)
router.get('/db/sessions', (req: Request, res: Response) => {
  const { query, project, status, dateFrom, dateTo, archived, sortBy, sortDir, page, pageSize } = req.query;
  // Every param through str(): a repeated key (`?project=a&project=b`) arrives
  // as an array, which better-sqlite3 flattens into too many bound values and
  // throws — Express's default handler then answered 500 with the stack trace.
  const result = db.searchSessions({
    query: str(query) || undefined,
    project: str(project) || undefined,
    status: str(status) || undefined,
    dateFrom: str(dateFrom) ? Number(str(dateFrom)) : undefined,
    dateTo: str(dateTo) ? Number(str(dateTo)) : undefined,
    archived: str(archived) || undefined,
    // Cast only — db.searchSessions whitelists the column before it reaches SQL.
    sortBy: (str(sortBy) || 'started_at') as NonNullable<SessionSearchParams['sortBy']>,
    sortDir: (str(sortDir) || 'desc') as 'asc' | 'desc',
    page: Math.max(1, Math.min(1000, page ? parseInt(String(page), 10) || 1 : 1)),
    pageSize: Math.max(1, Math.min(200, pageSize ? parseInt(String(pageSize), 10) || 50 : 50)),
  });
  res.json(result);
});

// Get single session detail with all child records
router.get('/db/sessions/:id', (req: Request, res: Response) => {
  const detail = db.getSessionDetail(str(req.params.id));
  if (!detail) { res.status(404).json({ error: 'Session not found' }); return; }
  res.json(detail);
});

// Delete session from DB (cascade)
router.delete('/db/sessions/:id', async (req: Request, res: Response) => {
  const id = str(req.params.id);
  // A phone's History is the live list, so its ended card goes too. A running session keeps recording: not that one.
  const card = hasFullControl(req) ? getSession(id) : null;
  if (card && card.status !== SESSION_STATUS.ENDED) { res.status(409).json({ error: 'It’s still running. Close it first.' }); return; }
  if (card && refuseWhileRestarting(id, res)) return;
  // Files first: the cascade drops the notes that reference this media, after
  // which the orphan sweep can no longer tell it apart from a live upload.
  deleteNoteMediaForSession(id);
  // An ended card's shells can still be open: closed as DELETE /sessions/:id closes them. Unpinned first, as there.
  if (card?.pinned) setSessionPinned(id, false);
  if (card?.terminalId) { noteTerminalCloser(card.terminalId, clientIdFromRequest(req)); closeTerminal(card.terminalId); }
  if (card?.opsTerminalId) closeTerminal(card.opsTerminalId);
  db.deleteSessionCascade(id);
  if (card && deleteSessionFromMemory(id)) {
    const { broadcast } = await import('./wsManager.js');
    broadcast({ type: WS_TYPES.SESSION_REMOVED, sessionId: id });
  }
  res.json({ ok: true });
});

// Get distinct projects
router.get('/db/projects', (_req: Request, res: Response) => {
  res.json(db.getDistinctProjects());
});

// Plan usage: the chip's "sync" button. Re-reads the CLI's usage files now. The reply says when,
// how old the newest reading is and whether the numbers moved, and carries no percentages: those
// reach a client only on a session update, behind that session's visibility gate.
const planUsageSyncSchema = z.object({ cli: z.enum(['claude', 'codex']) });

router.post('/plan-usage/sync', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (isRateLimited(`plan-usage-sync:${ip}`, 2)) {
    res.status(429).json({ success: false, error: 'Rate limit exceeded' });
    return;
  }
  const body = validateBody(planUsageSyncSchema, req.body, res);
  if (!body) return;
  try {
    const { checkedAt, asOf, changed } = await syncPlanUsage(body.cli);
    res.json({ success: true, data: { cli: body.cli, checkedAt, asOf, changed } });
  } catch (err) {
    log.error('api', `plan-usage sync failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ success: false, error: 'Could not sync plan usage' });
  }
});

// Full-text search across prompts and responses (rate-limited: expensive)
router.get('/db/search', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (isRateLimited(`db-search:${ip}`, 5)) {
    res.status(429).json({ error: 'Rate limit exceeded' });
    return;
  }
  const { query, type, page, pageSize } = req.query;
  res.json(db.fullTextSearch({
    query: (query as string) || '',
    type: (type as string) || 'all',
    page: Math.max(1, Math.min(1000, page ? parseInt(String(page), 10) || 1 : 1)),
    pageSize: Math.max(1, Math.min(200, pageSize ? parseInt(String(pageSize), 10) || 50 : 50)),
  }));
});

/**
 * GET /api/db/prompts — the global prompt trace.
 *
 * A read view over the `prompts` table that `insertFullPrompt` has been filling
 * on every `UserPromptSubmit` all along; nothing new is recorded here.
 * Rate-limited like /db/search: the text filter is a `LIKE '%…%'` scan that no
 * index can serve.
 */
router.get('/db/prompts', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (isRateLimited(`db-prompts:${ip}`, 10)) {
    res.status(429).json({ error: 'Rate limit exceeded' });
    return;
  }
  const { query, project, session, kind, dateFrom, dateTo, sortDir, page, pageSize } = req.query;
  const rawKind = str(kind) || 'mine';
  res.json(db.searchPrompts({
    query: str(query) || undefined,
    project: str(project) || undefined,
    session: str(session) || undefined,
    kind: (['mine', 'cmd', 'agent', 'all'].includes(rawKind) ? rawKind : 'mine') as PromptKind,
    dateFrom: dateFrom ? Number(str(dateFrom)) || undefined : undefined,
    dateTo: dateTo ? Number(str(dateTo)) || undefined : undefined,
    sortDir: str(sortDir) === 'asc' ? 'asc' : 'desc',
    page: Math.max(1, Math.min(1000, page ? parseInt(str(page), 10) || 1 : 1)),
    pageSize: Math.max(1, Math.min(200, pageSize ? parseInt(str(pageSize), 10) || 50 : 50)),
  }));
});

// ---- Daily review (PROMPTS → Days, Nov 20 2026) ----
// A day crosses every session, like /db/search, so it is host only. The room of each session is the one
// it is in now: the rooms mirror's raw ids (what the prompts table holds for a session never re-keyed)
// and the same rooms mapped to current ids. The summary is the recap's tool-less `claude -p`, given
// longer because a day's input is three times a recap's.
router.use('/daily-review', requireLocalForHistory);
const DAILY_SUMMARY_TIMEOUT_MS = 120_000;
const dailyReviewService = createDailyReviewService({
  readPrompts: (from, to) => db.getTypedPromptsInRange(from, to),
  roomOf: () => {
    const byId = new Map<string, string>();
    for (const rooms of [roomsService.current(), currentRooms()]) {
      for (const room of rooms) for (const id of room.sessionIds) if (!byId.has(id)) byId.set(id, room.name);
    }
    return (id) => byId.get(id) ?? null;
  },
  getSummary: (day) => db.getDailySummary(day),
  saveSummary: (row) => db.saveDailySummary(row),
  runModel: (prompt) => runPrint('claude', SUMMARIZE_CLAUDE_ARGS, prompt, DAILY_SUMMARY_TIMEOUT_MS),
  // Dec 19 2026 (plan D14): /shared-daily-review lists a session only while a remote device may see it
  // (live and shared, or archived while shared).
  isShared: (id) => canSeeSession(false, getSession(id)) || sharedArchivedRow(id),
  // The shared day names only rooms a remote device may see (roomsViewFor), never a hidden room's name.
  sharedRoomOf: () => {
    const byId = new Map<string, string>();
    for (const room of roomsViewFor(currentRooms(), false, getSession)) for (const id of room.sessionIds) if (!byId.has(id)) byId.set(id, room.name);
    return (id) => byId.get(id) ?? null;
  },
});
router.use(dailyReviewService.router);

// ---- Notes (server-side, shared across all clients) ----

router.get('/db/sessions/:id/notes', (req: Request, res: Response) => {
  res.json(db.getNotes(str(req.params.id)));
});

router.post('/db/sessions/:id/notes', (req: Request, res: Response) => {
  const body = validateBody(noteSchema, req.body, res);
  if (!body) return;
  const note = db.addNote(str(req.params.id), body.text.trim());
  res.json(note);
});

router.put('/db/notes/:id', requireNoteOfSharedSession, (req: Request, res: Response) => {
  const body = validateBody(noteSchema, req.body, res);
  if (!body) return;
  const id = Number(str(req.params.id));
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'Invalid note id' });
    return;
  }
  const note = db.updateNote(id, body.text.trim());
  if (!note) {
    res.status(404).json({ error: 'Note not found' });
    return;
  }
  res.json(note);
});

router.delete('/db/notes/:id', requireNoteOfSharedSession, (req: Request, res: Response) => {
  db.deleteNote(Number(str(req.params.id)));
  res.json({ ok: true });
});

// ---- Note media (images / video embedded in a note) ----

/** POST /api/db/sessions/:id/note-media — persist one upload, return its URL. */
router.post('/db/sessions/:id/note-media', (req: Request, res: Response) => {
  const body = validateBody(noteMediaSchema, req.body, res);
  if (!body) return;
  const result = saveNoteMedia(str(req.params.id), body.name, body.dataUrl);
  if (!result.ok) {
    const status = result.error === 'write-failed' ? 500 : 400;
    res.status(status).json({ error: NOTE_MEDIA_ERRORS[result.error] });
    return;
  }
  res.json(result.media);
});

/**
 * GET /api/note-media/:id — serve the bytes.
 *
 * `res.sendFile` handles conditional + Range requests, which is what makes
 * `<video>` seekable; streaming the whole file instead would force a full
 * download before the user could scrub.
 */
router.get('/note-media/:id', requireMediaOfSharedSession, (req: Request, res: Response) => {
  const media = resolveNoteMedia(str(req.params.id));
  if (!media) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.type(media.mime);
  // The MIME allowlist excludes SVG, but pin the type anyway so a mislabelled
  // upload can never be sniffed into something executable.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(media.path, (err) => {
    if (err && !res.headersSent) res.status(500).end();
  });
});

/**
 * GET /api/note-media/:id/meta — what one media file is (its session, name, type and size) as JSON, for the
 * /mcp tool `note_media_get`: the route above answers the file itself, and the session is what a central's
 * scope is judged by. Only this Mac asks; a remote device gets what an unknown id gets.
 */
router.get('/note-media/:id/meta', (req: Request, res: Response) => {
  const id = str(req.params.id);
  const row = requestIsLocal(req) && /^[a-f0-9]{32}$/.test(id) ? db.getNoteMedia(id) : null;
  if (!row) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({
    id: row.id,
    sessionId: row.session_id,
    name: row.name,
    mime: row.mime,
    bytes: row.bytes,
    createdAt: row.created_at,
    url: `/api/note-media/${row.id}`,
  });
});

// Legacy endpoint (kept for backward compatibility)
router.get('/sessions/history', (req: Request, res: Response) => {
  const projectPath = str(req.query.projectPath);
  if (projectPath) {
    if (projectPath.length > 1024) {
      res.status(400).json({ error: 'Invalid projectPath' });
      return;
    }
    res.json(db.getSessionsByProjectPath(projectPath));
    return;
  }
  res.json(db.getAllPersistedSessions());
});

// ---- Known Claude Code projects (from ~/.claude/projects/), most recently active first ----

router.get('/known-projects', (_req: Request, res: Response) => {
  const stored = db.getProjectActivity(Date.now() - PROJECT_ACTIVITY_WINDOW_MS);
  // The sessions in memory too: the table's time can lag one that is running.
  const live = liveProjectActivity(Object.values(getAllSessions()));
  res.json({ paths: rankRecentProjects(listKnownProjects(), [...stored, ...live]) });
});

// ---- File Browser (Project Tab) ----

/** Allowed text extensions for file preview (binary files are rejected). */
const TEXT_EXTENSIONS = new Set([
  '.md', '.txt', '.json', '.js', '.ts', '.tsx', '.jsx', '.css', '.scss',
  '.html', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cpp', '.h',
  '.sql', '.graphql', '.prisma', '.env', '.env.example', '.env.local',
  '.gitignore', '.dockerignore', '.editorconfig', '.eslintrc',
  '.prettierrc', '.babelrc', '.nvmrc',
  '.csv', '.tsv', '.log', '.diff', '.patch', '.jsonl', '.ndjson',
  '.svelte', '.vue', '.astro', '.mdx',
  '.tex', '.bib', '.cls', '.sty', '.bst', '.ltx',
]);

/** Names that are always considered text (no extension). */
const TEXT_NAMES = new Set([
  'Dockerfile', 'Makefile', 'Gemfile', 'Rakefile', 'Procfile',
  'LICENSE', 'CHANGELOG', 'README', 'CLAUDE.md',
  '.gitignore', '.dockerignore', '.editorconfig',
]);

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

/** Extensions that can be streamed directly to the browser (not read into JSON). */
const STREAMABLE_EXTENSIONS = new Set([
  '.pdf', '.xlsx', '.xls',
  // Word documents (rendered to HTML client-side via mammoth)
  '.docx', '.doc',
  // Images
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif',
  // Videos
  '.mp4', '.webm', '.ogg', '.mov',
  // Audio
  '.mp3', '.wav', '.flac', '.aac', '.m4a',
]);

/** Directories to skip when listing. */
// Always-hidden dirs (even when showHidden=true) — large/noisy dirs with no browsing value
const HIDDEN_DIRS = new Set([
  'node_modules', '__pycache__', 'venv', 'dist', 'build', 'coverage',
]);

function isTextFile(name: string): boolean {
  if (TEXT_NAMES.has(name)) return true;
  const ext = extname(name).toLowerCase();
  return ext === '' || TEXT_EXTENSIONS.has(ext);
}

/** Validate that root is a known/safe project path — blocks dangerous roots like /. */
function isAllowedProjectRoot(root: string): boolean {
  if (!root) return false;
  // Must be an absolute path
  if (!root.startsWith('/') && !/^[A-Z]:\\/.test(root)) return false;
  // Block shallow roots: /, /etc, /home, /Users, etc.
  const segments = root.split('/').filter(Boolean);
  if (segments.length < 2) return false;
  // Block specific dangerous roots
  const blocked = ['/', '/etc', '/root', '/tmp', '/var', '/bin', '/sbin', '/usr', '/dev', '/proc', '/sys'];
  if (blocked.includes(root)) return false;
  return true;
}

/** Resolve and validate a requested path is within the project root. */
function resolveProjectPath(projectRoot: string, relPath: string): string | null {
  // Prevent traversal: resolve to absolute, then ensure it's within root
  // Strip leading '/' so path.resolve treats it as relative to projectRoot
  const cleaned = relPath.replace(/^\/+/, '');
  const rootWithSep = projectRoot.endsWith(sep) ? projectRoot : projectRoot + sep;
  const resolved = resolve(projectRoot, cleaned);
  // Must either equal the root exactly or be underneath it (with separator check)
  if (resolved !== projectRoot && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

const filePathSchema = z.object({
  path: z.string().max(1024).default('/'),
});

/**
 * Dec 16 2026 (VPS file management P1): a remote device reaches only the folders of known projects, never the home
 * folder or a home dot-folder (`server/fileRoots.ts`). Mounted before every Files route, so one added later is covered.
 */
let knownFileRoots: { at: number; roots: string[] } | null = null;
/** Read again at most every 5 s: a remote tree view sends a request per folder it opens. */
function currentKnownFileRoots(): string[] {
  if (knownFileRoots && Date.now() - knownFileRoots.at < 5000) return knownFileRoots.roots;
  const roots = [
    ...listKnownProjects(),
    ...Object.values(getAllSessions()).map((s) => s.projectPath).filter((p): p is string => typeof p === 'string' && p !== ''),
    ...db.getProjectActivity(0).map((a) => a.project_path),
  ];
  knownFileRoots = { at: Date.now(), roots };
  return roots;
}
router.use('/files', createRemoteFileGuard({
  isLocal: requestIsLocal,
  knownRoots: currentKnownFileRoots,
  onRefused: (target, reason) => log.warn('files', `A remote device was refused ${target}: ${reason}`),
}));

/** GET /api/files/list?root=<projectPath>&path=<relative> — list directory contents */
router.get('/files/list', (req: Request, res: Response) => {
  const root = str(req.query.root);
  if (!root) { res.status(400).json({ error: 'root query param required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const body = filePathSchema.safeParse({ path: str(req.query.path) || '/' });
  if (!body.success) { res.status(400).json({ error: 'Invalid path' }); return; }

  const relPath = body.data.path;
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  try {
    if (!existsSync(fullPath)) { res.status(404).json({ error: 'Directory not found' }); return; }

    const stat = statSync(fullPath);
    if (!stat.isDirectory()) { res.status(400).json({ error: 'Not a directory' }); return; }

    const entries = readdirSync(fullPath, { withFileTypes: true });
    const items: Array<{ name: string; type: 'dir' | 'file'; size?: number; mtime?: string }> = [];

    const showHidden = str(req.query.showHidden) === 'true';
    for (const entry of entries) {
      // Skip certain always-hidden dirs regardless of showHidden flag
      if (entry.isDirectory() && HIDDEN_DIRS.has(entry.name)) continue;
      // Skip dot-prefixed directories unless showHidden is set
      if (!showHidden && entry.isDirectory() && entry.name.startsWith('.')) continue;

      if (entry.isDirectory()) {
        try {
          const dirStat = statSync(join(fullPath, entry.name));
          items.push({ name: entry.name, type: 'dir', mtime: dirStat.mtime.toISOString() });
        } catch {
          items.push({ name: entry.name, type: 'dir' });
        }
      } else {
        try {
          const fileStat = statSync(join(fullPath, entry.name));
          items.push({ name: entry.name, type: 'file', size: fileStat.size, mtime: fileStat.mtime.toISOString() });
        } catch {
          items.push({ name: entry.name, type: 'file' });
        }
      }
    }

    // Sort: directories first, then files, both alphabetical
    items.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    res.json({ path: relPath, items });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `File list failed: ${msg}`);
    res.status(500).json({ error: 'Failed to list directory' });
  }
});

/** GET /api/files/read?root=<projectPath>&path=<relative> — read a file */
router.get('/files/read', (req: Request, res: Response) => {
  const root = str(req.query.root);
  if (!root) { res.status(400).json({ error: 'root query param required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const body = filePathSchema.safeParse({ path: str(req.query.path) });
  if (!body.success) { res.status(400).json({ error: 'Invalid path' }); return; }

  const relPath = body.data.path;
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  try {
    if (!existsSync(fullPath)) { res.status(404).json({ error: 'File not found' }); return; }

    const stat = statSync(fullPath);
    if (stat.isDirectory()) { res.status(400).json({ error: 'Path is a directory, not a file' }); return; }
    const name = basename(fullPath);
    const fileExt = extname(name).toLowerCase();

    // PDFs, images, Office and media: metadata with the streamable flag. Whole-file types are capped
    // at 100 MB; video/audio are played by Range request, so any size (fileStreamPolicy.ts).
    if (STREAMABLE_EXTENSIONS.has(fileExt)) {
      if (refusesStreamSize(fileExt, stat.size)) {
        res.status(413).json({ error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)} MB, max 100 MB)` });
        return;
      }
      res.json({ path: relPath, streamable: true, ext: fileExt.replace('.', ''), size: stat.size, name });
      return;
    }

    if (stat.size > MAX_FILE_SIZE) { res.status(413).json({ error: `File too large (${(stat.size / 1024 / 1024).toFixed(1)} MB, max 10 MB)` }); return; }

    if (!isTextFile(name)) {
      res.json({ path: relPath, binary: true, size: stat.size, name });
      return;
    }

    const content = readFileSync(fullPath, 'utf8');
    const ext = extname(name).toLowerCase().replace('.', '') || 'text';
    // `mtimeMs` (Dec 16 2026): the editor sends it back on save, so a file changed since is not overwritten.
    res.json({ path: relPath, content, ext, size: stat.size, name, mtimeMs: stat.mtimeMs });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `File read failed: ${msg}`);
    res.status(500).json({ error: 'Failed to read file' });
  }
});

/**
 * Pipe a file to the response and close it however the response ends: `stream.pipe(res)` left the file
 * open when the client hung up mid-transfer (Nov 7 2026 review: one descriptor per Android download tap).
 */
function sendFileStream(res: Response, stream: ReturnType<typeof createReadStream>): void {
  pipeline(stream, res, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: 'Stream error' });
  });
}

/**
 * GET /api/files/stream?root=<projectPath>&path=<relative>[&download=1] — stream a file (PDF, images, media).
 * `download=1` (the phone's Download button, Nov 7 2026) saves any file under the root as an attachment,
 * whole and uncapped (streamed, Range-resumable): the viewer's type and size limits are for showing it.
 */
router.get('/files/stream', (req: Request, res: Response) => {
  const root = str(req.query.root);
  if (!root) { res.status(400).json({ error: 'root query param required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const body = filePathSchema.safeParse({ path: str(req.query.path) });
  if (!body.success) { res.status(400).json({ error: 'Invalid path' }); return; }

  const relPath = body.data.path;
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  try {
    if (!existsSync(fullPath)) { res.status(404).json({ error: 'File not found' }); return; }

    const stat = statSync(fullPath);
    const fileExt = extname(fullPath).toLowerCase();
    const download = str(req.query.download) === '1';
    if (stat.isDirectory()) {
      if (!download) { res.status(400).json({ error: 'Path is a directory' }); return; }
      // A folder downloads as a .zip (Dec 24 2026), on this route because the phone apps save from no other.
      const phone = getTokenDeviceId(extractToken(req)) !== null;
      void insideRealRoot(root, fullPath).then((within) => (within
        ? sendFolderZip(res, fullPath, relPath, phone ? phoneFolderKeep(fullPath, homedir()) : undefined)
        : void res.status(400).json({ error: 'Path outside project root' })))
        .catch((err: unknown) => {
          log.error('api', `Folder download failed: ${err instanceof Error ? err.message : String(err)}`);
          if (!res.headersSent) res.status(500).json({ error: 'Failed to download the folder' });
        });
      return;
    }
    if (!download && !STREAMABLE_EXTENSIONS.has(fileExt)) { res.status(400).json({ error: 'File type not streamable' }); return; }
    if (!download && refusesStreamSize(fileExt, stat.size)) { res.status(413).json({ error: 'File too large' }); return; }

    const mimeMap: Record<string, string> = {
      '.pdf': 'application/pdf',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.xls': 'application/vnd.ms-excel',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.doc': 'application/msword',
      // Images
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
      '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
      // Videos
      '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogg': 'video/ogg', '.mov': 'video/quicktime',
      // Audio
      '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac',
      '.aac': 'audio/aac', '.m4a': 'audio/mp4',
    };
    const contentType = mimeMap[fileExt] || 'application/octet-stream';

    const safeName = basename(fullPath).replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', download ? attachmentDisposition(basename(fullPath)) : `inline; filename="${safeName}"`);

    // Video/audio: support HTTP Range requests so browsers can seek; a download resumes by Range too.
    const isMedia = contentType.startsWith('video/') || contentType.startsWith('audio/');
    if (isMedia || download) {
      res.setHeader('Accept-Ranges', 'bytes');
      // With no size cap on media, the Range header is all that bounds a read: parsed strictly.
      const range = parseByteRange(req.headers.range, stat.size);
      if (range === 'unsatisfiable') {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`);
        res.end();
        return;
      }
      if (range) {
        const { start, end } = range;
        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', chunkSize);
        res.setHeader('Content-Type', contentType);
        sendFileStream(res, createReadStream(fullPath, { start, end }));
        return;
      }
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', stat.size);

    sendFileStream(res, createReadStream(fullPath));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `File stream failed: ${msg}`);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to stream file' });
  }
});

/** POST /api/files/write — create or overwrite a file */
const fileWriteSchema = z.object({
  root: z.string().min(1),
  path: z.string().min(1).max(1024),
  content: z.string().max(14 * 1024 * 1024), // ~10 MB decoded (base64 overhead)
  encoding: z.enum(['utf8', 'base64']).optional(),
});

router.post('/files/write', (req: Request, res: Response) => {
  const parsed = fileWriteSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request body' }); return; }

  const { root, path: relPath, content, encoding } = parsed.data;
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  try {
    // Ensure parent directory exists
    const parentDir = dirname(fullPath);
    if (!existsSync(parentDir)) {
      mkdirSync(parentDir, { recursive: true });
    }
    if (encoding === 'base64') {
      writeFileSync(fullPath, Buffer.from(content, 'base64'));
    } else {
      writeFileSync(fullPath, content, 'utf8');
    }
    const stat = statSync(fullPath);
    invalidateCache(root);
    res.json({ ok: true, path: relPath, size: stat.size });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `File write failed: ${msg}`);
    res.status(500).json({ error: 'Failed to write file' });
  }
});

// PUT /api/files/upload (raw bytes, no base64) and GET /api/files/archive (a folder as .zip), Dec 9 2026.
router.use(createFileTransferRouter({ isAllowedRoot: isAllowedProjectRoot, resolvePath: resolveProjectPath, onWritten: invalidateCache, zipKeep: (req) => (requestIsLocal(req) ? undefined : keepInRemoteZip) }));
// Move, copy, trash with restore (Dec 16 2026, VPS file management P2). The trash is AASC's own, never in the project.
router.use(createFileOpsRouter({
  isAllowedRoot: isAllowedProjectRoot,
  resolvePath: resolveProjectPath,
  onWritten: invalidateCache,
  trashDir: () => join(process.env.APP_USER_DATA ?? join(__apiDirname, '..', 'data'), 'file-trash'),
}));

/** POST /api/files/mkdir — create a directory */
const mkdirSchema = z.object({
  root: z.string().min(1),
  path: z.string().min(1).max(1024),
});

router.post('/files/mkdir', (req: Request, res: Response) => {
  const parsed = mkdirSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request body' }); return; }

  const { root, path: relPath } = parsed.data;
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  try {
    if (existsSync(fullPath)) { res.status(409).json({ error: 'Path already exists' }); return; }
    mkdirSync(fullPath, { recursive: true });
    invalidateCache(root);
    res.json({ ok: true, path: relPath });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Mkdir failed: ${msg}`);
    res.status(500).json({ error: 'Failed to create directory' });
  }
});

/** DELETE /api/files/delete — delete a file or folder */
const deleteSchema = z.object({
  root: z.string().min(1),
  path: z.string().min(2).max(1024), // min 2 to block deleting root "/"
});

router.post('/files/delete', (req: Request, res: Response) => {
  const parsed = deleteSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request body' }); return; }

  const { root, path: relPath } = parsed.data;
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  const fullPath = resolveProjectPath(root, relPath);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }

  // Block deleting the project root itself
  if (fullPath === root || fullPath === root + sep) {
    res.status(400).json({ error: 'Cannot delete project root' });
    return;
  }

  try {
    if (!existsSync(fullPath)) { res.status(404).json({ error: 'Path not found' }); return; }
    const stat = statSync(fullPath);
    rmSync(fullPath, { recursive: stat.isDirectory(), force: false });
    invalidateCache(root);
    res.json({ ok: true, path: relPath });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Delete failed: ${msg}`);
    res.status(500).json({ error: 'Failed to delete' });
  }
});

/** GET /api/files/search?root=<projectPath>&q=<query> — fuzzy search file names (cached) */
router.get('/files/search', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (isRateLimited(`file-search:${ip}`, 20)) {
    res.status(429).json({ error: 'Rate limit exceeded' });
    return;
  }
  const root = str(req.query.root);
  const query = str(req.query.q);
  if (!root) { res.status(400).json({ error: 'root query param required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (!query.trim()) {
    // Empty query powers the initial `@`-mention dropdown: list the shallowest
    // entries (directories first) so the picker is useful before any keystroke.
    // preloadIndex is implicit in listTopEntries (ensureIndex); when the cache is
    // still cold this returns { results: [], indexing: true } and the client retries.
    try {
      const { results, indexing } = listTopEntries(root);
      res.json({ results, indexing });
    } catch (err) {
      log.error('file-search', err instanceof Error ? err.message : String(err));
      res.json({ results: [] });
    }
    return;
  }

  try {
    const { results, indexing } = searchFiles(root, query.trim());
    res.json({ results, indexing });
  } catch (err) {
    log.error('file-search', err instanceof Error ? err.message : String(err));
    res.status(500).json({ error: 'Search failed' });
  }
});

/** GET /api/files/grep?root=<projectPath>&q=<query>&glob=<pattern> — search file contents */
router.get('/files/grep', async (req: Request, res: Response) => {
  const root = str(req.query.root);
  if (!root) { res.status(400).json({ error: 'root query param required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const query = str(req.query.q).trim();
  if (!query) { res.status(400).json({ error: 'q query param required' }); return; }
  if (query.length > 500) { res.status(400).json({ error: 'Query too long' }); return; }

  const globPattern = str(req.query.glob).trim() || undefined;
  const MAX_RESULTS = 500;
  // Another device never searches AASC's own data when it is kept inside the project (the guard above refuses its paths).
  const isLocal = requestIsLocal(req);
  const dataInside = isLocal ? null : await aascDataInside(root);
  const hiddenNames = isLocal ? [] : [...AASC_FILE_NAMES, 'server-config.json'];

  // Try ripgrep first, fall back to grep
  const tryRipgrep = () => {
    const args = [
      '--no-heading',
      '--line-number',
      '--color', 'never',
      '--max-count', '5',           // max matches per file
      '--max-filesize', '1M',
      '-g', '!node_modules',
      '-g', '!.git',
      '-g', '!__pycache__',
      '-g', '!dist',
      '-g', '!build',
      '-g', '!coverage',
      '-g', '!.next',
      '-g', '!*.min.js',
      '-g', '!*.min.css',
      '-g', '!package-lock.json',
      '-g', '!yarn.lock',
      '-g', '!pnpm-lock.yaml',
    ];
    if (globPattern) {
      args.push('-g', globPattern);
    }
    // After the caller's own pattern: the last one that matches decides.
    for (const name of hiddenNames) args.push('--iglob', `!${name}`);
    if (dataInside) args.push('--iglob', `!/${dataInside.split(sep).join('/').replace(/[*?[\]{}\\!]/g, '\\$&')}/**`);
    args.push('--', query, '.');

    return new Promise<{ matches: Array<{ file: string; line: number; text: string }>; truncated: boolean }>((resolve, reject) => {
      execFile('rg', args, { cwd: root, maxBuffer: 2 * 1024 * 1024, timeout: 10000 }, (err, stdout) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new Error('rg_not_found'));
          return;
        }
        // rg exits 1 when no matches — that's OK
        const output = stdout || '';
        const lines = output.split('\n').filter(Boolean);
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const truncated = lines.length >= MAX_RESULTS;
        for (const line of lines.slice(0, MAX_RESULTS)) {
          const m = line.match(/^(.+?):(\d+):(.*)$/);
          if (m) {
            let filePath = m[1];
            if (filePath.startsWith('./')) filePath = filePath.slice(2);
            matches.push({
              file: '/' + filePath,
              line: parseInt(m[2], 10),
              text: m[3].slice(0, 300),
            });
          }
        }
        resolve({ matches, truncated });
      });
    });
  };

  const tryGrep = () => {
    const args = [
      '-rn',
      '--include=*.ts', '--include=*.tsx', '--include=*.js', '--include=*.jsx',
      '--include=*.py', '--include=*.go', '--include=*.rs', '--include=*.java',
      '--include=*.json', '--include=*.yaml', '--include=*.yml', '--include=*.md',
      '--include=*.css', '--include=*.scss', '--include=*.html', '--include=*.sql',
      '--include=*.sh', '--include=*.toml', '--include=*.xml', '--include=*.rb',
      '--include=*.c', '--include=*.cpp', '--include=*.h',
      '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=dist',
      '--exclude-dir=build', '--exclude-dir=coverage', '--exclude-dir=__pycache__',
      ...hiddenNames.map((name) => `--exclude=${name}`), ...(dataInside ? [`--exclude-dir=${basename(dataInside)}`] : []),
      '--', query, '.',
    ];

    return new Promise<{ matches: Array<{ file: string; line: number; text: string }>; truncated: boolean }>((resolve, reject) => {
      execFile('grep', args, { cwd: root, maxBuffer: 2 * 1024 * 1024, timeout: 10000 }, (err, stdout) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new Error('grep_not_found'));
          return;
        }
        const output = stdout || '';
        const lines = output.split('\n').filter(Boolean);
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const truncated = lines.length >= MAX_RESULTS;
        for (const line of lines.slice(0, MAX_RESULTS)) {
          const m = line.match(/^(.+?):(\d+):(.*)$/);
          if (m) {
            let filePath = m[1];
            if (filePath.startsWith('./')) filePath = filePath.slice(2);
            matches.push({
              file: '/' + filePath,
              line: parseInt(m[2], 10),
              text: m[3].slice(0, 300),
            });
          }
        }
        resolve({ matches, truncated });
      });
    });
  };

  tryRipgrep()
    .catch((err) => {
      if (err instanceof Error && err.message === 'rg_not_found') {
        return tryGrep();
      }
      throw err;
    })
    .then((result) => {
      res.json(result);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('api', `File grep failed: ${msg}`);
      res.status(500).json({ error: 'Grep search failed' });
    });
});

/** POST /api/files/search/invalidate — clear file search cache for a project */
router.post('/files/search/invalidate', (req: Request, res: Response) => {
  const root = str(req.body?.root);
  if (root) invalidateCache(root);
  res.json({ ok: true });
});

/**
 * GET /api/commands?cli=<claude|codex>&projectPath=<absolute>
 * Enumerate slash commands and skills for the given CLI, scoped to a project
 * root when provided. Results include project + global + plugin sources.
 * Cached server-side for 30 seconds per (cli, projectPath).
 * → { entries, usage }: `usage` maps a typed token ("/raab", "$krt-work") to how
 * many prompts in the last 90 days used it (commandUsage.ts).
 */
/** How often each command or skill is used, counted from the prompt history (one minute's cache).
 *  The reader is looked up per read, not at import: a test's `db.js` mock without it then
 *  counts nothing instead of failing the whole router's import. */
const commandUsage = createCommandUsage((sinceMs, sessionIds) => db.getPromptTextsSince(sinceMs, sessionIds));

router.get('/commands', (req: Request, res: Response) => {
  const cliRaw = str(req.query.cli).toLowerCase();
  if (cliRaw !== 'claude' && cliRaw !== 'codex') {
    res.status(400).json({ error: 'cli must be one of claude|codex' });
    return;
  }
  const projectPath = str(req.query.projectPath) || null;
  try {
    const entries = getCommandIndex(cliRaw, projectPath);
    // Token → prompts using it (Oct 21 2026), for the `/` lists' ranking; a
    // device counts only the sessions it can see (see commandUsage.ts).
    const usage = usageForEntries(commandUsage.counts(usageScope(requestIsLocal(req), getAllSessions())), entries);
    res.json({ entries, usage });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `commands list failed: ${msg}`);
    res.status(500).json({ error: 'failed to enumerate commands' });
  }
});

/** GET /api/codex/models — current account-visible models from Codex app-server. */
router.get('/codex/models', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(await getCodexModelCatalog());
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Codex model catalog failed: ${msg}`);
    res.status(503).json({ error: 'Codex model catalog unavailable' });
  }
});

/** GET /api/claude/models — the installed Claude CLI's `/model` list (aliases resolved). */
router.get('/claude/models', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(await getClaudeModelCatalog());
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Claude model catalog failed: ${msg}`);
    res.status(503).json({ error: 'Claude model catalog unavailable' });
  }
});

/**
 * GET /api/files/resolve?path=<absoluteOrTilde>
 * Expands `~`, resolves to an absolute path, classifies as file/dir,
 * and returns the suggested project root + relative path so the
 * client can open it in the file browser.
 */
router.get('/files/resolve', (req: Request, res: Response) => {
  const raw = str(req.query.path).trim();
  if (!raw) { res.status(400).json({ error: 'path required' }); return; }

  // Expand `~` and `~/` to homedir
  let expanded = raw;
  if (expanded === '~') expanded = homedir();
  else if (expanded.startsWith('~/')) expanded = join(homedir(), expanded.slice(2));

  if (!expanded.startsWith('/') && !/^[A-Z]:\\/.test(expanded)) {
    res.status(400).json({ error: 'Path must be absolute (or start with ~)' });
    return;
  }

  const absolute = resolve(expanded);
  if (!existsSync(absolute)) {
    res.status(404).json({ error: 'Path does not exist', absolute });
    return;
  }

  let kind: 'file' | 'dir';
  try {
    kind = statSync(absolute).isDirectory() ? 'dir' : 'file';
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: `stat failed: ${msg}` });
    return;
  }

  const root = kind === 'dir' ? absolute : dirname(absolute);
  if (!isAllowedProjectRoot(root)) {
    res.status(403).json({ error: 'Path is in a restricted location', absolute });
    return;
  }

  const rel = kind === 'file' ? '/' + basename(absolute) : '/';
  res.json({ absolute, kind, root, rel });
});

/** POST /api/files/reveal — open path in native file explorer (Finder / Explorer) */
router.post('/files/reveal', (req: Request, res: Response) => {
  const root = str(req.body?.root);
  if (!root) { res.status(400).json({ error: 'root required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const body = filePathSchema.safeParse({ path: req.body?.path || '/' });
  if (!body.success) { res.status(400).json({ error: 'Invalid path' }); return; }

  const fullPath = resolveProjectPath(root, body.data.path);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }
  if (!existsSync(fullPath)) { res.status(404).json({ error: 'Path not found' }); return; }

  const platform = process.platform;
  let cmd: string;
  let args: string[];

  if (platform === 'darwin') {
    cmd = 'open';
    args = statSync(fullPath).isDirectory() ? [fullPath] : ['-R', fullPath];
  } else if (platform === 'win32') {
    cmd = 'explorer';
    args = statSync(fullPath).isDirectory() ? [fullPath] : ['/select,', fullPath];
  } else {
    cmd = 'xdg-open';
    args = [statSync(fullPath).isDirectory() ? fullPath : dirname(fullPath)];
  }

  execFile(cmd, args, (err) => {
    if (err) log.error('files-reveal', err.message);
  });
  res.json({ ok: true });
});

/** POST /api/files/open-external — open file with the OS default application */
router.post('/files/open-external', (req: Request, res: Response) => {
  const root = str(req.body?.root);
  if (!root) { res.status(400).json({ error: 'root required' }); return; }
  if (!isAllowedProjectRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }

  const body = filePathSchema.safeParse({ path: req.body?.path || '/' });
  if (!body.success) { res.status(400).json({ error: 'Invalid path' }); return; }

  const fullPath = resolveProjectPath(root, body.data.path);
  if (!fullPath) { res.status(400).json({ error: 'Path outside project root' }); return; }
  if (!existsSync(fullPath)) { res.status(404).json({ error: 'Path not found' }); return; }

  const platform = process.platform;
  let cmd: string;
  let args: string[];

  if (platform === 'darwin') {
    cmd = 'open';
    args = [fullPath];
  } else if (platform === 'win32') {
    // `start` is a cmd builtin; the empty string is the (ignored) window title.
    cmd = 'cmd';
    args = ['/c', 'start', '', fullPath];
  } else {
    cmd = 'xdg-open';
    args = [fullPath];
  }

  execFile(cmd, args, (err) => {
    if (err) log.error('files-open-external', err.message);
  });
  res.json({ ok: true });
});

// ---- Health & Config ----

router.get('/health-check', (_req: Request, res: Response) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// The agent CLIs a login shell finds on this computer (Dec 8 2026): the + NEW menu offers an installed agent
// even when it is off in Settings, and turns it on (its hooks) first. This computer only.
const agentCliProbe = createAgentCliProbe();
router.get('/agents/installed', requireLocalOnly, async (_req: Request, res: Response) => {
  try {
    res.json({ ok: true, installed: await agentCliProbe.installed() });
  } catch (err: unknown) {
    log.warn('api', `agents/installed: ${err instanceof Error ? err.message : String(err)}`);
    res.json({ ok: true, installed: [] });
  }
});

router.get('/config', (_req: Request, res: Response) => {
  res.json({
    port: serverConfig.port,
    hookDensity: serverConfig.hookDensity,
    debug: serverConfig.debug,
    enabledClis: serverConfig.enabledClis,
    // The LAN-reachable IPv4 for THIS machine (null if none found) — lets the
    // client show "connect a phone at http://<localIP>:<port>" without the
    // user shelling out to `ipconfig getifaddr en0` themselves. Computed
    // fresh per request (interfaces can change, e.g. a Wi-Fi reconnect)
    // rather than cached at startup.
    localIP: getLocalIP(),
    // Whether a password is configured — NOT the password or its hash. Lets
    // the client explain *why* a phone can't connect (remote access is
    // refused outright without one) instead of showing a stale warning after
    // the user has set one.
    passwordEnabled: isPasswordEnabled(),
    // Is the central-session feature (server/mcp) on in this run? Every device reads it here, the phone too:
    // while it is off nothing central is shown (src/stores/centralFeatureStore.ts). A saved Settings choice
    // waits for the next start, so this is this run's answer, not that choice.
    centralSessions: isMcpEnabled(),
    // A headless aasc-server (no screen of its own)? The remote "not shared" card names
    // `aasc-server share-default on` there instead of the host's panel (serverEditionStore.ts).
    headless: isHeadless(),
  });
});

// ---- Sessions list ----

/**
 * Every session's shared queue, for one-shot hydration on client boot.
 *
 * NOT under `/sessions/:id`, so it does NOT inherit `requireVisibleSession` —
 * it must filter for itself. Getting this wrong would leak the prompt text of
 * every hidden session to any remote device in a single request, which is
 * exactly the class of hole the six-path audit in sessionVisibility.ts exists
 * to prevent; a bulk endpoint added later is precisely where that audit stops
 * covering you.
 */
router.get('/queues', (req: Request, res: Response) => {
  const isLocal = seesEverySession(req);
  const all = db.getAllSessionQueues();
  const visible = isLocal
    ? all
    : all.filter((q) => canSeeSession(false, getSession(q.sessionId)));
  res.json({ queues: visible });
});

router.get('/sessions', (req: Request, res: Response) => {
  const all = getAllSessions();
  const isLocal = seesEverySession(req);
  // Express serializes the record directly, so filtering here is the only
  // thing standing between a remote device and every session's full state.
  res.json(filterVisibleSessions(isLocal, all));
  if (!isLocal) {
    const hidden = countHiddenSessions(false, all);
    if (hidden) log.debug('api', `GET /sessions withheld ${hidden} session(s) from remote client`);
  }
});

// Returns the resume command for the most recent non-ended session at a given path.
// Used by the `claude-last` shell function as a server-side fallback.
router.get('/sessions/resume-command', (req: Request, res: Response) => {
  const projectPath = str(req.query.path as string | undefined);
  if (!projectPath) { res.status(400).json({ error: 'path is required' }); return; }

  // Prefer live in-memory session (has full metadata); fall back to DB
  const live = Object.values(getAllSessions()).find(
    (s) => s.projectPath === projectPath && s.status !== 'ended',
  );
  const sessionId = live?.sessionId ?? db.getSessionsByProjectPath(projectPath)[0]?.id;
  if (!sessionId || sessionId.startsWith('term-')) {
    res.status(404).json({ error: 'No resumable session found for this path' }); return;
  }

  // Use full buildResumeCommand when live session metadata is available;
  // otherwise fall back to a plain --resume command (DB doesn't store startupCommand).
  const resumeCommand = live
    ? buildResumeCommand(live, sessionId)
    : `claude --resume '${shellEscapeSingle(sessionId)}' || claude --continue`;
  res.json({ sessionId, resumeCommand });
});

// ---- Workspace snapshot save/load ----

const WORKSPACE_SNAPSHOT_PATH = process.env.APP_USER_DATA
  ? join(process.env.APP_USER_DATA, 'workspace-snapshot.json')
  : join(__apiDirname, '..', 'data', 'workspace-snapshot.json');

router.post('/workspace/save', (req: Request, res: Response) => {
  try {
    // Only ONE device may persist the shared snapshot. Auto-save is mounted on
    // every client, and the snapshot carries the ROOM LAYOUT — which lives in
    // each client's own localStorage. A phone that has never seen the desktop's
    // rooms would otherwise overwrite them with its own empty set, and the
    // existing "never save an empty snapshot" guard would not catch it (the
    // session list is fully populated; only the rooms are wrong).
    // A terminal client (`X-AASC-Role: cli`) never saves, connected or not (D10, clientRole.ts).
    if (clientRoleOf(req) === 'cli' || !presence.canWriteWorkspace(clientIdFromRequest(req))) {
      res.status(409).json({ ok: false, error: 'not-workspace-writer' });
      return;
    }

    const snapshot = req.body;
    if (!snapshot || !snapshot.version || !Array.isArray(snapshot.sessions)) {
      res.status(400).json({ error: 'Invalid workspace snapshot' });
      return;
    }
    // Deduplicate sessions by title + SSH config + startupCommand + originalSessionId
    // before saving.  originalSessionId is required as the 8th field so that two
    // sessions sharing the same SSH config (e.g. multiple Claude conversations in
    // the same workdir) are NOT collapsed into one — the snapshot's authoritative
    // identity is the originalSessionId, not the launch command.
    const seen = new Set<string>();
    const deduped: unknown[] = [];
    for (const s of snapshot.sessions as { title?: string; startupCommand?: string; originalSessionId?: string; sshConfig?: { host?: string; port?: number; username?: string; workingDir?: string; command?: string } }[]) {
      const key = [
        s.title ?? '',
        s.sshConfig?.host ?? '',
        s.sshConfig?.port ?? '',
        s.sshConfig?.username ?? '',
        s.sshConfig?.workingDir ?? '',
        s.sshConfig?.command ?? '',
        s.startupCommand ?? '',
        s.originalSessionId ?? '',
      ].join('\0');
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(s);
    }
    const cleaned = { ...snapshot, sessions: deduped };
    writeFileSync(WORKSPACE_SNAPSHOT_PATH, JSON.stringify(cleaned, null, 2), 'utf8');
    const removed = snapshot.sessions.length - deduped.length;
    log.info('api', `Workspace snapshot saved (${deduped.length} sessions${removed > 0 ? `, ${removed} duplicates removed` : ''})`);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Workspace save failed: ${msg}`);
    res.status(500).json({ error: 'Failed to save workspace snapshot' });
  }
});

router.get('/workspace/load', (_req: Request, res: Response) => {
  try {
    if (!existsSync(WORKSPACE_SNAPSHOT_PATH)) {
      res.status(404).json({ error: 'No workspace snapshot found' });
      return;
    }
    const raw = readFileSync(WORKSPACE_SNAPSHOT_PATH, 'utf8');
    const snapshot = JSON.parse(raw);
    res.json(snapshot);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Workspace load failed: ${msg}`);
    res.status(500).json({ error: 'Failed to load workspace snapshot' });
  }
});

// ---- Rooms (AASC-20) ----

/**
 * The rooms of the last saved workspace: what the room list starts as until the
 * writer's window pushes its own, so a phone that connects first still has room
 * names. A missing or malformed snapshot is no rooms.
 */
function savedSnapshotRooms() {
  if (!existsSync(WORKSPACE_SNAPSHOT_PATH)) return [];
  const snapshot = JSON.parse(readFileSync(WORKSPACE_SNAPSHOT_PATH, 'utf8')) as { rooms?: unknown };
  return parseRoomList({ rooms: snapshot?.rooms ?? [] }) ?? [];
}

/**
 * The device that applies room changes asked for by others: the workspace
 * writer, unless that is a paired phone — its profile refuses PUT /rooms, so it
 * could apply nothing (the case when only phones are connected).
 */
async function roomOwner(): Promise<string | null> {
  const writer = presence.getWorkspaceWriter();
  if (!writer) return null;
  const ws = await import('./wsManager.js');
  return ws.isPairedPhoneClient(writer) ? null : writer;
}

const roomsService = createRoomsService({
  seed: savedSnapshotRooms,
  isLocal: requestIsLocal,
  seesAll: seesEverySession,
  clientId: clientIdFromRequest,
  canWriteRooms: (clientId) => presence.canWriteWorkspace(clientId),
  roomOwner,
  getSession,
  publish: async (local, remote) => {
    const ws = await import('./wsManager.js');
    ws.broadcastByLocality(local, remote, local);
  },
  sendToClient: async (clientId, msg) => {
    const ws = await import('./wsManager.js');
    return ws.sendToClientId(clientId, msg);
  },
});

router.use(roomsService.router);

// Alerts centrals raise for the person (Nov 26 2026): the bell's list, cut per device like the rooms.
const alertsService = createAlertsService({
  store: alertStore,
  isLocal: requestIsLocal,
  clientId: clientIdFromRequest,
  getSession,
  canSee: canSeeSession,
  seesAll: seesEverySession,
  publish: async (local, remote, full) => {
    const ws = await import('./wsManager.js');
    ws.broadcastByLocality(local, remote, full);
  },
});

router.use(alertsService.router);

/**
 * The Mac's whole room list as GET /rooms answers this Mac: the rooms mirror with each room's session ids
 * mapped to the sessions' current ids, so a session re-keyed since the room was saved (term-* to the CLI's
 * own id) is still its room's; an id no session answers to stays as saved. A new array of new rooms. The
 * /mcp endpoint scopes room centrals with it (server/index.ts): the service is private here.
 * `roomsService.current()` itself stays raw, for the callers that want the ids as stored.
 */
export function currentRooms(): Room[] {
  return roomsViewFor(roomsService.current(), true, getSession);
}

// ---- Workspace restore ownership + device presence ----

/**
 * Claim the right to run the workspace restore. Exactly one device per server
 * lifetime may do so; everyone else is told who owns it and must NOT restore.
 *
 * This is the gate that stops a second device from clearing and rebuilding a
 * workspace the first device is using — see `presenceManager` for the rules.
 */
router.post('/workspace/restore-claim', (req: Request, res: Response) => {
  const clientId = clientIdFromRequest(req);
  if (clientRoleOf(req) === 'cli') {
    // The first DASHBOARD restores; a terminal client never does (D10, clientRole.ts).
    res.json({ granted: false, liveSessions: liveSessionCount() });
    return;
  }
  if (!clientId) {
    // An unidentified caller must never be granted a destructive, global,
    // once-per-boot operation — there would be no way to tell it apart from
    // the next unidentified caller.
    res.status(400).json({ granted: false, error: 'missing-client-id' });
    return;
  }
  const result = presence.claimWorkspaceRestore({
    clientId,
    label: clientLabelFromRequest(req),
    liveSessionCount: liveSessionCount(),
    runningTerminals: getTerminals().filter((t) => !t.isOps).length,
  });
  res.json({ ...result, liveSessions: liveSessionCount() });
});

/** Give the claim back after a failed import so a retry is possible. */
router.post('/workspace/restore-claim/release', (req: Request, res: Response) => {
  const released = presence.releaseWorkspaceRestore(clientIdFromRequest(req));
  res.json({ ok: true, released });
});

router.get('/presence', (req: Request, res: Response) => {
  const snapshot = presence.presenceSnapshot();
  // Remote devices don't learn hidden sessions' ids from the baton list (AASC-27).
  const data = requestIsLocal(req)
    ? snapshot
    : { ...snapshot, controllers: snapshot.controllers.filter((c) => remoteSeesSession(hasFullComputer(req), getSession(c.sessionId))) };
  res.json({ ok: true, data });
});

/**
 * Control (baton) actions name a session. A remote device may only act on a
 * session it can see: claiming a hidden session's baton would lock the desktop
 * out of typing there (AASC-27). 404, like every other hidden-session route.
 */
function mayControlSession(req: Request, res: Response, sessionId: string): boolean {
  if (requestSees(req, getSession(sessionId))) return true;
  res.status(404).json({ ok: false, error: 'Session not found' });
  return false;
}

const ControlActionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  force: z.boolean().optional(),
});

/** Take the write baton for a session (`force` honours the idle-takeover window). */
router.post('/presence/control/claim', (req: Request, res: Response) => {
  const parsed = ControlActionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  if (!mayControlSession(req, res, parsed.data.sessionId)) return;
  const clientId = clientIdFromRequest(req);
  if (!clientId) {
    res.status(400).json({ ok: false, error: 'missing-client-id' });
    return;
  }
  const result = presence.claimControl(parsed.data.sessionId, clientId, {
    label: clientLabelFromRequest(req),
    force: parsed.data.force,
  });
  broadcastPresence();
  res.status(result.ok ? 200 : 409).json({ ...result });
});

/** Hand the baton back so another device can take it without waiting out the idle window. */
router.post('/presence/control/release', (req: Request, res: Response) => {
  const parsed = ControlActionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  if (!mayControlSession(req, res, parsed.data.sessionId)) return;
  const released = presence.releaseControl(parsed.data.sessionId, clientIdFromRequest(req));
  broadcastPresence();
  res.json({ ok: true, released });
});

/** Release every session this device holds ("Release all"). */
router.post('/presence/control/release-all', (req: Request, res: Response) => {
  const released = presence.releaseAllControls(clientIdFromRequest(req));
  broadcastPresence();
  res.json({ ok: true, released });
});

/**
 * Ask the current holder to hand over. Relayed to every client; the holder's UI
 * surfaces a Grant action. Purely cooperative — the requester still cannot write
 * until the holder grants or the idle window opens a force-takeover.
 */
router.post('/presence/control/request', (req: Request, res: Response) => {
  const parsed = ControlActionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  if (!mayControlSession(req, res, parsed.data.sessionId)) return;
  const holder = presence.getController(parsed.data.sessionId);
  if (!holder) {
    res.json({ ok: false, error: 'session-is-free' });
    return;
  }
  void (async () => {
    try {
      const { broadcast } = await import('./wsManager.js');
      broadcast({
        type: WS_TYPES.CONTROL_REQUESTED,
        sessionId: parsed.data.sessionId,
        fromClientId: clientIdFromRequest(req),
        fromLabel: clientLabelFromRequest(req),
        toClientId: holder.clientId,
      });
    } catch { /* ignore */ }
  })();
  res.json({ ok: true, holder });
});

/** The holder grants a pending request, transferring the baton to `toClientId`. */
router.post('/presence/control/grant', (req: Request, res: Response) => {
  const parsed = ControlActionSchema.extend({ toClientId: z.string().min(1).max(128) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid request' });
    return;
  }
  const { sessionId, toClientId } = parsed.data;
  if (!mayControlSession(req, res, sessionId)) return;
  // Only the current holder may give it away; anyone else granting would be a
  // way to hand a session to a third device you don't control.
  const holder = presence.getController(sessionId);
  if (holder && holder.clientId !== clientIdFromRequest(req)) {
    res.status(403).json({ ok: false, error: 'not-holder' });
    return;
  }
  presence.releaseControl(sessionId, clientIdFromRequest(req));
  const result = presence.claimControl(sessionId, toClientId);
  broadcastPresence();
  res.json({ ...result });
});

/**
 * Push the current presence state to every connected client.
 *
 * Delegates to wsManager's exported `broadcastPresence` rather than rebuilding
 * the message here — that snapshot shape is also sent on connect and on
 * disconnect, and a second construction site would drift. wsManager is imported
 * dynamically because apiRouter is loaded before it during server boot.
 */
function broadcastPresence(): void {
  void (async () => {
    try {
      const ws = await import('./wsManager.js');
      ws.broadcastPresence();
    } catch { /* ignore */ }
  })();
}

// ---- Agenda Tasks ----

/** Every device re-reads its list. The write is done by now, so a failure here never fails the request. */
function announceAgendaChange(): void {
  import('./wsManager.js')
    .then(({ broadcast }) => broadcast({ type: WS_TYPES.AGENDA_UPDATE }))
    .catch((err: unknown) => log.warn('api', `Agenda update not announced: ${err instanceof Error ? err.message : String(err)}`));
}

router.get('/agenda', (_req: Request, res: Response) => {
  try {
    const completedParam = str(_req.query.completed);
    const completed = completedParam === 'true' ? true : completedParam === 'false' ? false : undefined;
    const tasks = db.getAllAgendaTasks(completed);
    res.json({ ok: true, data: agendaView(tasks, _req) });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to list agenda tasks: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to list agenda tasks' });
  }
});

router.post('/agenda', (req: Request, res: Response) => {
  const body = validateBody(agendaCreateSchema, req.body, res);
  if (!body) return;
  try {
    const already = body.id ? db.getAgendaTaskById(body.id) : null;
    if (already) {
      res.json({ ok: true, data: agendaView([already], req)[0] });
      return;
    }
    const room = agendaRoomFor(body.roomId, req);
    if (room === 'unknown') {
      res.status(400).json({ success: false, error: 'There is no room with that id' });
      return;
    }
    const parentProblem = agendaParentProblem(body.parentId === undefined ? [] : db.getAllAgendaTasks(), undefined, body.parentId);
    if (parentProblem) {
      res.status(400).json({ success: false, error: parentProblem });
      return;
    }
    const now = new Date().toISOString();
    const task = {
      id: body.id ?? crypto.randomUUID(),
      title: body.title,
      description: body.description,
      priority: body.priority,
      tags: body.tags,
      dueDate: body.dueDate,
      ...(room ? { room } : {}),
      ...(body.parentId ? { parentId: body.parentId } : {}),
      completed: false,
      createdAt: now,
      updatedAt: now,
    };
    db.upsertAgendaTask(task);
    noteAgendaWrite(task.id);
    announceAgendaChange();
    res.json({ ok: true, data: task });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to create agenda task: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to create agenda task' });
  }
});

router.put('/agenda/:id', (req: Request, res: Response) => {
  const body = validateBody(agendaUpdateSchema, req.body, res);
  if (!body) return;
  const isLocal = requestIsLocal(req);
  try {
    const id = str(req.params.id);
    const existing = db.getAgendaTaskById(id);
    if (!existing) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }
    // A remote device reads only the links it may see, and changes only those (Dec 19 2026: was a 403 for every one).
    const linkProblem = isLocal ? null : remoteLinkProblem(body, (sid) => requestSees(req, getSession(sid)), existing.sessions);
    if (linkProblem) {
      res.status(linkProblem.status).json({ success: false, error: linkProblem.error });
      return;
    }
    // Its link's name is the session's own, never one a remote device typed.
    if (!isLocal && body.linkSession) {
      const named = sessionDisplayTitle(getSession(body.linkSession.sessionId)).slice(0, 120);
      if (named) body.linkSession = { ...body.linkSession, title: named };
    }
    const room = agendaRoomFor(body.roomId, req);
    if (room === 'unknown') {
      res.status(400).json({ success: false, error: 'There is no room with that id' });
      return;
    }
    const parentProblem = agendaParentProblem(body.parentId == null ? [] : db.getAllAgendaTasks(), id, body.parentId);
    if (parentProblem) {
      res.status(400).json({ success: false, error: parentProblem });
      return;
    }
    const { roomId: _roomId, keepNote, noteBy, ...asked } = body;
    const changes = {
      ...asked,
      ...(isLocal && noteBy ? { noteBy } : {}),
      ...(keepNote && asked.completed === false && asked.statusNote === undefined && existing.completed ? heldNotes.of(id) : {}),
    };
    const now = new Date().toISOString();
    const updated = applyAgendaUpdate(existing, room === undefined ? changes : { ...changes, room }, now);
    db.upsertAgendaTask(updated);
    heldNotes.remember(existing, updated);
    noteAgendaWrite(updated.id);
    // Superfocus is one task: the one that had it stays in Focus without it (Dec 15 2026).
    if (updated.superfocusedAt !== undefined && existing.superfocusedAt === undefined) {
      for (const other of supersededSuperfocus(db.getAllAgendaTasks(false), updated.id)) db.upsertAgendaTask(other);
    }
    announceAgendaChange();
    res.json({ ok: true, data: agendaView([updated], req)[0] });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to update agenda task: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to update agenda task' });
  }
});

router.delete('/agenda/:id', (req: Request, res: Response) => {
  try {
    const id = str(req.params.id);
    const existing = db.getAgendaTaskById(id);
    if (!existing) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }
    db.deleteAgendaTask(id);
    // Its subtasks move up to its own parent (Dec 19 2026). Not a cloud write: the cloud does not carry the parent.
    for (const child of reparentedChildren(db.getAllAgendaTasks(), existing)) db.upsertAgendaTask(child);
    noteAgendaDelete(id);
    announceAgendaChange();
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to delete agenda task: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to delete agenda task' });
  }
});

// ---- Agenda attachments (Dec 19 2026, agendaMedia.ts): files beside note-media, swept hourly once in use ----
let agendaMediaStore: AgendaMediaStore | null = null;
function agendaMedia(): AgendaMediaStore {
  if (agendaMediaStore) return agendaMediaStore;
  const store = createAgendaMediaStore({
    db: db.dbHandle(),
    dir: join(dirname(NOTE_MEDIA_DIR), 'agenda-media'),
    taskExists: (id) => db.getAgendaTaskById(id) !== null,
  });
  agendaMediaStore = store;
  const sweep = () => {
    try {
      const n = store.sweep((id) => db.getAgendaTaskById(id) !== null);
      if (n > 0) log.info('api', `agenda media: swept ${n} file(s) with no task`);
    } catch (err: unknown) {
      log.warn('api', `agenda media sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();
  return store;
}
router.use(createAgendaMediaRouter(agendaMedia, announceAgendaChange));

router.patch('/agenda/:id/toggle', (req: Request, res: Response) => {
  try {
    const id = str(req.params.id);
    const existing = db.getAgendaTaskById(id);
    if (!existing) {
      res.status(404).json({ success: false, error: 'Task not found' });
      return;
    }
    const now = new Date().toISOString();
    const toggled = applyAgendaToggle(existing, now);
    db.upsertAgendaTask(toggled);
    heldNotes.remember(existing, toggled);
    noteAgendaWrite(toggled.id);
    announceAgendaChange();
    res.json({ ok: true, data: agendaView([toggled], req)[0] });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('api', `Failed to toggle agenda task: ${msg}`);
    res.status(500).json({ success: false, error: 'Failed to toggle agenda task' });
  }
});

export default router;
