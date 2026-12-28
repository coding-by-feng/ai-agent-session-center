// wiring.ts — the voice call wired to the live server: the settings file, the central registry, the session store,
// the shared prompt submitter, the hook signals, the transcripts and the WebSocket broadcast. Kept apart from the
// modules it joins so each of them stays testable without the server.

import { randomBytes } from 'crypto';
import log from '../logger.js';
import WebSocket from 'ws';
import { Router } from 'express';
import type { Session } from '../../src/types/session.js';
import type { SessionCentralMarker } from '../../src/types/central.js';
import { sessionDisplayTitle } from '../../src/lib/sessionDisplayTitle.js';
import { isCodexSession } from '../sessionKillPolicy.js';
import { getAllSessions, getSession, resolveSessionId } from '../sessionStore.js';
import { onBroadcast } from '../wsManager.js';
import { onTerminalHook } from '../hookSignals.js';
import { isLocalRequest } from '../requestLocality.js';
import { mayManageMac } from '../mobile/fullControlGrant.js';
import { extractToken, getTokenLineage } from '../authManager.js';
import { PHONE_PROMPTS_PER_MINUTE } from '../mobile/phoneProfile.js';
import { canSeeSession } from '../sessionVisibility.js';
import { SESSION_STATUS, WS_TYPES } from '../constants.js';
import { createServerPromptSubmitter } from '../promptWiring.js';
import { centrals, resolveCentralSession } from '../mcp/centrals.js';
import { isMcpEnabled } from '../mcp/runtime.js';
import { serverBuiltinSeats } from '../mcp/builtinSeatsWiring.js';
import { locateTranscript } from '../chat/transcriptLocator.js';
import { readClaudeChatPage } from '../chat/claudeTranscript.js';
import { readCodexChatPage } from '../chat/codexTranscript.js';
import { ASSISTANT_TEXT_CAP_MAX } from '../chat/chatEntries.js';
import { createBrain, callableCentrals, findBrain, type BrainDeps, type BrainEntry, type BrainSession } from './brain.js';
import { createCallManager, mayControl, type CallManager, type CallOwner } from './callManager.js';
import { collectCallProgress, waitingOf, type CollectSession } from './callProgress.js';
import { createAskWindows, type AskWindows } from './askWindows.js';
import { spokenRule } from './alertSpeech.js';
import type { AlertLevel, AlertLevelOutputs } from '../../src/lib/attention.js';
import type { McpTaskState } from '../../src/types/mcpEvents.js';
import type { DigestSession } from './digest.js';
import { briefing, type ContextSession, type SkillEntry } from './voiceContext.js';
import { getCommandIndex } from '../commandIndex.js';
import { toSessionCard } from '../mcp/scope.js';
import { openGeminiCall, type LiveSocketLike } from './geminiLive.js';
import { audioPathCall, relayCallAudio, type DeviceSocketLike } from './callAudioRelay.js';
import { startVoiceCall, type VoiceCall } from './voiceCall.js';
import { createVoiceRouter, dictateBodyParser, type BrainStatus, type VoiceCallSummary } from './voiceRouter.js';
import { readVoiceSettings, saveVoiceSettings } from './voiceSettings.js';
import { transcribeAudio } from './dictation.js';
import { dbHandle } from '../db.js';
import { runPrint } from '../claudePrint.js';
import type { SqlDatabase } from '../mcp/activity.js';
import type { SettingChange } from '../mcp/runtimeChange.js';
import { sessionPrompt, settingNote } from './voiceText.js';
import { createSessionBrain, followTarget, type SessionTarget } from './sessionBrain.js';
import { ideaHandler, sessionNamed } from './ideaWiring.js';
import { callLinesOf, createCallRecords } from './callRecords.js';
import { createCallRecordsRouter } from './callRecordsRouter.js';
import type { SessionCallCheck } from './voiceRouter.js';
import { createCallMemory, memoryBlock } from './callMemory.js';
import { extractFromCall, EXTRACT_CLAUDE_ARGS, EXTRACT_TIMEOUT_MS } from './callMemoryExtract.js';
import { createMemoryRouter } from './memoryRouter.js';
import { visibleTo } from './callMemory.js';
import { LEXICON_DAYS, LEXICON_PROMPTS_MAX, LEXICON_PROMPT_CHARS, mineLexicon, readWordList } from './lexicon.js';
import { watchAsks } from '../peers/askWatch.js';
import {
  DICTATION_PROMPT_MAX, INSTRUCTIONS_VOCAB_MAX, briefingLexicon, dictationPrompt, instructionsVocabulary, packTerms,
  type PackSources,
} from './contextPack.js';

const markerOf = (s: Session): SessionCentralMarker | undefined => (s as Session & { central?: SessionCentralMarker }).central;

const allSessions = (): Session[] => Object.values(getAllSessions());

function toBrainSession(s: Session, centralId: string): BrainSession {
  return {
    sessionId: s.sessionId,
    terminalId: s.terminalId ?? null,
    status: s.status,
    title: sessionDisplayTitle(s),
    projectName: s.projectName,
    remoteVisible: s.remoteVisible === true,
    centralId,
    lastActivityAt: s.lastActivityAt,
  };
}

/** A session's transcript entries, newest last (the same readers as the phone Chat). */
async function readEntries(b: BrainSession): Promise<readonly BrainEntry[] | null> {
  const session = getSession(b.sessionId);
  if (!session) return null;
  const location = await locateTranscript(session);
  if (!location) return null;
  const read = location.cli === 'codex' ? readCodexChatPage : readClaudeChatPage;
  const page = await read(location.path, { assistantCap: ASSISTANT_TEXT_CAP_MAX });
  return page.entries;
}

const isCleanupSeat = (centralId: string): boolean => serverBuiltinSeats().seatOf(centralId) === 'cleanup';

function brainDeps(): BrainDeps {
  const submitter = createServerPromptSubmitter();
  return {
    centrals: () => callableCentrals(centrals.list(), readVoiceSettings().brainCentralId, isCleanupSeat)
      .map((r) => ({ centralId: r.centralId, kind: r.kind })),
    preferredCentralId: () => readVoiceSettings().brainCentralId,
    sessionOfCentral: (id) => {
      const s = resolveCentralSession(id, allSessions());
      return s ? toBrainSession(s, id) : null;
    },
    submit: (req) => submitter.submit(req),
    onTerminalHook,
    readEntries,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** A session's alert level and what it does (server/alertConfig.ts), from index.ts. */
type AlertLevelOf = (session: Session) => { level: AlertLevel; outputs: AlertLevelOutputs };

/** Whether a call says this session's changes aloud (alertSpeech.ts); unknown is the old behaviour (said at a pause). */
function spokenOf(s: Session, alertLevel: AlertLevelOf | undefined): DigestSession['spoken'] {
  if (!alertLevel) return undefined;
  try {
    const { level, outputs } = alertLevel(s);
    return spokenRule(level, outputs);
  } catch (err) {
    log.warn('voice', `Reading a session's alert level failed: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** `alertLevels` gives the level reader for this one read (the rooms and the table read once, not per session). */
function digestSessions(isLocal: boolean, only?: string, alertLevels?: () => AlertLevelOf): DigestSession[] {
  let alertLevel: AlertLevelOf | undefined;
  try {
    alertLevel = alertLevels?.();
  } catch (err) {
    log.warn('voice', `Reading the alert levels failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return allSessions()
    .filter((s) => canSeeSession(isLocal, s) && (only === undefined || s.sessionId === only))
    .map((s) => {
      const spoken = spokenOf(s, alertLevel);
      return {
        sessionId: s.sessionId,
        title: sessionDisplayTitle(s),
        status: s.status,
        lastActivityAt: s.lastActivityAt,
        isCentral: markerOf(s) !== undefined,
        ...(spoken ? { spoken } : {}),
      };
    });
}

/** The project folders of the sessions this caller can see: the scopes call memory may use for it. */
function visibleProjects(isLocal: boolean): string[] {
  const out = new Set<string>();
  for (const s of allSessions()) if (canSeeSession(isLocal, s) && s.projectPath) out.add(s.projectPath);
  return [...out];
}

function contextSessions(isLocal: boolean): ContextSession[] {
  return allSessions()
    .filter((s) => canSeeSession(isLocal, s))
    .map((s) => ({
      sessionId: s.sessionId,
      title: sessionDisplayTitle(s),
      status: s.status,
      cli: toSessionCard(s, []).cli,
      projectName: s.projectName ?? '',
      remark: s.remark ?? '',
      summary: s.summary ?? '',
      prompts: (s.promptHistory ?? []).slice(-12).map((p) => p.text),
      lastActivityAt: s.lastActivityAt,
      isCentral: markerOf(s) !== undefined,
    }));
}

/**
 * The skills and commands a worker could be asked to run, from both CLIs' catalogs for the home folder (cached 30 s by
 * getCommandIndex): built-in commands left out, a plugin's under its `plugin:name` slug, one entry per name.
 */
function catalogSkills(): SkillEntry[] {
  const byName = new Map<string, SkillEntry>();
  for (const cli of ['claude', 'codex'] as const) {
    for (const e of getCommandIndex(cli, null)) {
      if (e.source === 'builtin') continue;
      const name = e.pluginName ? `${e.pluginName}:${e.name}` : e.name;
      const had = byName.get(name);
      byName.set(name, had
        ? { ...had, clis: had.clis.includes(cli) ? had.clis : [...had.clis, cli] }
        : { name, description: e.description, clis: [cli] });
    }
  }
  return [...byName.values()];
}

/** After a session call's answer, its turn ending is not announced again for this long (voiceCall.ts). */
const SESSION_CALL_FINISHED_QUIET_MS = 15_000;

/** May this caller call that session (Dec 2 2026)? A hidden one is "not here", as on every other remote read. */
function checkSessionTarget(sessionId: string, owner: { isLocal: boolean }): SessionCallCheck {
  const s = getSession(sessionId);
  if (!s || !canSeeSession(owner.isLocal, s)) return { ok: false, status: 404, code: 'not_found', error: 'That session is not here.' };
  if (s.status === 'ended' || !s.terminalId) {
    return { ok: false, status: 409, code: 'not_running', error: 'That session is not running: open it to resume it, then call.' };
  }
  const cli = toSessionCard(s, []).cli;
  if (cli !== 'claude' && cli !== 'codex') {
    return { ok: false, status: 409, code: 'not_callable', error: 'Only Claude Code and Codex sessions can be called.' };
  }
  return { ok: true, target: followTarget({ sessionId: s.sessionId, title: sessionDisplayTitle(s) }, resolveSessionId) };
}

/** A session as the brain reads it, followed by id (the store follows re-keys). */
function sessionAsBrain(sessionId: string): BrainSession | null {
  const s = getSession(sessionId);
  return s ? toBrainSession(s, '') : null;
}

/** A mined lexicon is reused this long: typing habits move slowly, and mining reads thousands of prompts. */
const LEXICON_TTL_MS = 10 * 60_000;
const lexiconCache = new Map<string, { at: number; terms: string[] }>();

/** The prompts the person typed lately: all of them on this Mac; for a remote caller only those of sessions it can see. */
function typedPrompts(isLocal: boolean, visibleIds: readonly string[]): string[] {
  const since = Date.now() - LEXICON_DAYS * 86_400_000;
  const base = `SELECT substr(text, 1, ${LEXICON_PROMPT_CHARS}) AS text FROM prompts WHERE timestamp >= ? AND text NOT LIKE '<%'`;
  const db = dbHandle();
  const rows = isLocal
    ? db.prepare(`${base} ORDER BY timestamp DESC LIMIT ?`).all(since, LEXICON_PROMPTS_MAX)
    : db.prepare(`${base} AND session_id IN (SELECT value FROM json_each(?)) ORDER BY timestamp DESC LIMIT ?`)
      .all(since, JSON.stringify(visibleIds), LEXICON_PROMPTS_MAX);
  return (rows as Array<{ text: unknown }>).map((r) => (typeof r.text === 'string' ? r.text : '')).filter(Boolean);
}

/** lexicon.ts for this caller, cached; [] when the person turned it off or the database can't be read. */
function lexiconFor(isLocal: boolean): string[] {
  if (!readVoiceSettings().vocabularyFromPrompts) return [];
  const visibleIds = isLocal ? [] : allSessions().filter((s) => canSeeSession(false, s)).map((s) => s.sessionId).sort();
  const key = isLocal ? 'local' : `remote:${visibleIds.join(',')}`;
  const hit = lexiconCache.get(key);
  if (hit && Date.now() - hit.at < LEXICON_TTL_MS) return hit.terms;
  let terms: string[] = [];
  try {
    if (isLocal || visibleIds.length > 0) {
      const isWord = readWordList() ?? (() => true);
      terms = mineLexicon(typedPrompts(isLocal, visibleIds), isWord).map((t) => t.term);
    }
  } catch (err) {
    log.warn('voice', `Reading the typed vocabulary failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (lexiconCache.size > 20) lexiconCache.clear();
  lexiconCache.set(key, { at: Date.now(), terms });
  return terms;
}

/** A kept correction short enough to be a word or name, not an explanation. */
const CORRECTION_TERM_MAX = 48;

const SESSION_MESSAGES: ReadonlySet<string> = new Set([WS_TYPES.SESSION_UPDATE, WS_TYPES.SESSION_REMOVED, WS_TYPES.SNAPSHOT]);

export interface ServerVoice {
  router: Router;
  /** Takes a WebSocket on a call's audio path (true), or leaves it to the dashboard socket (false). */
  audioSocket(ws: DeviceSocketLike, url: string | undefined): boolean;
  /** Ends every call of a remote sign-in that is gone (a revoked phone's). */
  endCallsFor(ownerKey: string): void;
  close(): void;
}

/** Where the dictate route's own body parser mounts (server/index.ts, before the global parser). */
export const DICTATE_PATH = '/api/voice/dictate';
export { dictateBodyParser };

/** A session for the call's progress: its display title, and the live card for the visibility check. */
type ProgressSession = CollectSession & { card: Session };

const toProgressSession = (s: Session): ProgressSession => ({
  sessionId: s.sessionId,
  title: sessionDisplayTitle(s),
  status: s.status,
  toolLog: s.toolLog ?? [],
  cli: isCodexSession(s) ? 'codex' : 'claude',
  card: s,
});

export interface ServerVoiceOptions {
  /** A central's tasks from the task ledger (server/mcp), for the call's progress; none when centrals are off. */
  tasks?(centralId: string): ReadonlyArray<{ taskId?: string; sessionId: string; state: McpTaskState; createdAt: number }>;
  /** Every model or effort change reaching a final state (server/mcp/runtimeChange.ts); none when centrals are off. */
  settingChanges?(listener: (change: SettingChange) => void): () => void;
  /**
   * A reader of sessions' alert levels and outputs (Dec 24 2026, server/alertConfig.ts with the Mac's rooms), made once
   * per digest so the rooms are read once: decides whether a call says a session's changes aloud. Absent: every change
   * is said, as before.
   */
  alertLevels?(): AlertLevelOf;
}

export function createServerVoice(options: ServerVoiceOptions = {}): ServerVoice {
  const bDeps = brainDeps();
  const brain = createBrain(bDeps);

  const brainStatus = (): BrainStatus => {
    if (!isMcpEnabled()) return { state: 'centrals_off', centralId: null, title: null, shared: false };
    const found = findBrain(bDeps);
    if ('problem' in found) return { state: found.problem, centralId: null, title: null, shared: false };
    return { state: 'ready', centralId: found.centralId, title: found.session.title, shared: found.session.remoteVisible };
  };

  // What calls taught, kept only once the person says so (callMemory.ts); on the server's own database.
  const memory = createCallMemory({ db: () => dbHandle() as unknown as SqlDatabase });

  /** The briefing for one request, with what the person kept that fits it and the words they often type. */
  const briefingFor = (request: string, isLocal: boolean): string => {
    const kept = memoryBlock(memory.kept(), request, visibleProjects(isLocal));
    if (kept.used.length > 0) memory.touch(kept.used);
    return briefing({
      request, sessions: contextSessions(isLocal), skills: catalogSkills(), now: Date.now(), memory: kept.text,
      lexicon: briefingLexicon(lexiconFor(isLocal)),
    });
  };

  /** Everything contextPack ranks, for this caller only; a called session's own names first. */
  const packSources = (isLocal: boolean, target: { sessionId: string } | null): PackSources => {
    const projects = visibleProjects(isLocal);
    const visible = allSessions()
      .filter((s) => canSeeSession(isLocal, s) && markerOf(s) === undefined)
      .sort((a, b) => Number(b.sessionId === target?.sessionId) - Number(a.sessionId === target?.sessionId) || b.lastActivityAt - a.lastActivityAt);
    const names = visible.flatMap((s) => [sessionDisplayTitle(s), s.projectName ?? '']).filter(Boolean);
    const corrections = memory.kept()
      .filter((i) => i.kind === 'correction' && visibleTo(i, { isLocal, projects }) && i.meant.length <= CORRECTION_TERM_MAX)
      .map((i) => i.meant);
    return { corrections, names, lexicon: lexiconFor(isLocal), skills: catalogSkills().map((k) => k.name) };
  };

  /** The voice's vocabulary lines for a call (callManager adds them to its instructions). */
  const callVocabulary = (isLocal: boolean, target: { sessionId: string } | null): string =>
    instructionsVocabulary(packTerms(packSources(isLocal, target), INSTRUCTIONS_VOCAB_MAX), readVoiceSettings().language);

  /** A dictation with this caller's glossary and pinned language; a vocabulary failure costs only the glossary. */
  const transcribeFor = (input: Parameters<typeof transcribeAudio>[0], isLocal: boolean): Promise<string> => {
    const { language } = readVoiceSettings();
    let prompt = '';
    try {
      prompt = dictationPrompt(packTerms(packSources(isLocal, null), DICTATION_PROMPT_MAX));
    } catch (err) {
      log.warn('voice', `The dictation glossary failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return transcribeAudio({ ...input, ...(prompt ? { prompt } : {}), ...(language !== 'auto' ? { language } : {}) });
  };

  /** The Voice central now, or null. */
  const brainCentral = (): string | null => {
    const found = isMcpEnabled() ? findBrain(bDeps) : null;
    return found && 'centralId' in found ? found.centralId : null;
  };

  /**
   * The sessions the Voice central gave work to for this call, session id → its newest task id: tasks it made while
   * one of this call's questions was with it (askWindows.ts), so two calls never claim each other's work.
   */
  const touchedBy = (startedAt: number, windows: AskWindows) => (): ReadonlyMap<string, string | null> => {
    const centralId = brainCentral();
    if (centralId === null) return new Map();
    const tasks = (options.tasks?.(centralId) ?? []).filter((t) => t.createdAt >= startedAt && windows.covers(t.createdAt));
    return new Map([...tasks].sort((a, b) => a.createdAt - b.createdAt).map((t) => [t.sessionId, t.taskId ?? null]));
  };

  /** Lines for the call when a change the Voice central asked for during it is final, for sessions this caller may see. */
  const settingNotes = (isLocal: boolean, windows: AskWindows) => options.settingChanges
    ? (listener: (text: string) => void) => options.settingChanges!((c) => {
        if (c.state !== 'confirmed' && c.state !== 'not-applied' && c.state !== 'expired') return;
        if (c.centralId !== brainCentral() || !windows.covers(c.askedAt)) return;
        const s = getSession(c.sessionId);
        if (!s || !canSeeSession(isLocal, s)) return;
        listener(settingNote({
          own: c.self,
          title: sessionDisplayTitle(s),
          kind: c.kind,
          value: c.value,
          applied: c.state === 'confirmed',
          reason: c.reason,
        }));
      })
    : undefined;

  /** After a call: propose what it taught (callMemoryExtract.ts); never in the way of the call itself. */
  const learnFrom = (call: VoiceCall, startedAt: number, isLocal: boolean): void => {
    call.onEnded(() => {
      void extractFromCall({
        lines: call.transcript(),
        durationMs: Date.now() - startedAt,
        context: { names: contextSessions(isLocal).map((s) => s.title).filter(Boolean), projects: visibleProjects(isLocal) },
        runModel: (prompt) => runPrint('claude', EXTRACT_CLAUDE_ARGS, prompt, EXTRACT_TIMEOUT_MS),
        memory,
        callId: `call-${startedAt}`,
      });
    });
  };

  const onSessionsChanged = (listener: () => void) => onBroadcast((m) => {
    if (SESSION_MESSAGES.has((m as { type?: string }).type ?? '')) listener();
  });

  /** A call to one session (Dec 2 2026): its own brain, its status only, no central briefing, memory or notes. */
  const startSessionCall = (input: {
    sideband: Parameters<typeof startVoiceCall>[0]['sideband'];
    owner: { isLocal: boolean };
    target: SessionTarget;
  }): VoiceCall => {
    const { submit, onTerminalHook: hook, readEntries: read, sleep } = bDeps;
    // Dec 15 2026: a new idea said on the call can go to its queue, a new session, another session, a note or the agenda.
    const idea = ideaHandler(submit, (id) => getSession(id) ?? null);
    const sessionBrain = createSessionBrain({ submit, onTerminalHook: hook, readEntries: read, sleep, session: sessionAsBrain, idea, named: sessionNamed }, input.target);
    return startVoiceCall({
      sideband: input.sideband,
      brain: sessionBrain,
      isLocal: input.owner.isLocal,
      asksPerMinute: input.owner.isLocal ? undefined : PHONE_PROMPTS_PER_MINUTE,
      sessions: () => digestSessions(input.owner.isLocal, input.target.sessionId, options.alertLevels),
      // Dec 24 2026: one read-only line about the other sessions this caller can see; never announced here.
      others: () => digestSessions(input.owner.isLocal),
      // Read at each digest: the target's id can change during the call (followTarget).
      get calledSessionId() { return input.target.sessionId; },
      compose: sessionPrompt,
      direct: true,
      finishedQuietMs: SESSION_CALL_FINISHED_QUIET_MS,
      onSessionsChanged,
    });
  };

  const callRecords = createCallRecords({ db: () => dbHandle() as unknown as SqlDatabase });
  const calls: CallManager = createCallManager({
    // Dec 20 2026: calls run on Gemini Live; the OpenAI key (apiKey) is dictation's only.
    apiKey: () => readVoiceSettings().geminiApiKey,
    voice: () => readVoiceSettings().voice,
    openLine: (input) => openGeminiCall({ ...input, connect: (url) => new WebSocket(url) as unknown as LiveSocketLike }),
    vocabulary: (owner, target) => callVocabulary(owner.isLocal, target),
    startCall: ({ sideband, owner, target }) => {
      if (target) return startSessionCall({ sideband, owner, target });
      const startedAt = Date.now();
      // Dec 24 2026: the one Voice central may serve several calls; this call's own questions mark its work.
      const windows = createAskWindows();
      const call = startVoiceCall({
      sideband,
      brain: windows.wrap(brain),
      isLocal: owner.isLocal,
      // A phone's questions count like its Sends (phoneProfile's prompt budget); this Mac's are not limited.
      asksPerMinute: owner.isLocal ? undefined : PHONE_PROMPTS_PER_MINUTE,
      sessions: () => digestSessions(owner.isLocal, undefined, options.alertLevels),
      briefing: (request) => briefingFor(request, owner.isLocal),
      touched: touchedBy(startedAt, windows),
      // Peer Control R2 (Dec 10 2026): an ask the Voice central sent to another computer, answered after it stopped waiting.
      onRemoteAsk: (listener) => {
        const centralId = brainCentral();
        return centralId === null ? () => undefined : watchAsks(centralId, startedAt, listener, { accept: windows.covers });
      },
      ...(options.settingChanges ? { onNote: settingNotes(owner.isLocal, windows) } : {}),
      onSessionsChanged: (listener) => onBroadcast((m) => {
        if (SESSION_MESSAGES.has((m as { type?: string }).type ?? '')) listener();
      }),
      });
      learnFrom(call, startedAt, owner.isLocal);
      return call;
    },
    newId: () => `call_${randomBytes(9).toString('base64url')}`,
    newTicket: () => randomBytes(24).toString('base64url'),
    now: Date.now,
    // Dec 15 2026: every finished call is kept for review (callRecords.ts): the session's CALL tab lists them.
    onCallEnded: ({ callId, startedAt, endedAt, owner, target, reason, call }) => {
      callRecords.save({
        id: callId,
        sessionId: target?.sessionId ?? null,
        title: target?.title ?? 'AASC',
        isLocal: owner.isLocal,
        ownerKey: owner.key,
        startedAt,
        endedAt,
        endReason: reason,
        lines: callLinesOf(call.transcript(), call.replies(), startedAt),
      });
    },
  });

  /** The caller's own calls for the call screens (Dec 24 2026): a called session only while the caller can still see it. */
  const listCalls = (caller: CallOwner): VoiceCallSummary[] => {
    const brainNow = brainStatus();
    const centralId = brainNow.state === 'ready' && (caller.isLocal || brainNow.shared) ? brainNow.centralId : null;
    const at = Date.now();
    return calls.calls().filter((c) => mayControl(c, caller)).map((c) => {
      const s = c.target ? getSession(c.target.sessionId) : undefined;
      const seen = s && canSeeSession(caller.isLocal, s) ? s : null;
      return {
        callId: c.callId,
        startedAt: c.startedAt,
        target: c.target ? { sessionId: c.target.sessionId, title: seen ? sessionDisplayTitle(seen) : c.target.title } : null,
        ...(c.target === null && centralId !== null ? { centralId } : {}),
        paused: c.paused,
        pausedAt: c.pausedAt,
        pausedForMs: c.pausedAt === null ? null : Math.max(0, at - c.pausedAt),
        live: c.live,
        waiting: seen ? waitingOf(seen.status) : null,
      };
    });
  };

  const router = createVoiceRouter({
    mayManage: mayManageMac,
    isLocal: (req) => isLocalRequest(req),
    callerKey: (req) => getTokenLineage(extractToken(req)) ?? '',
    settings: () => readVoiceSettings(),
    saveSettings: (patch) => saveVoiceSettings(patch),
    brain: brainStatus,
    // Plan D15: the Global centrals a caller may pick to answer calls (a remote device: shared ones only).
    centralChoices: (isLocal) => (isMcpEnabled() ? centrals.list() : [])
      // Cleanup is a global central that answers no calls: the desktop's 📞 leaves it out too.
      .filter((r) => r.kind === 'global' && !isCleanupSeat(r.centralId))
      .flatMap((r) => {
        const s = resolveCentralSession(r.centralId, allSessions());
        if (!s || !canSeeSession(isLocal, s)) return [];
        return [{ centralId: r.centralId, title: sessionDisplayTitle(s), running: !!s.terminalId && s.status !== SESSION_STATUS.ENDED }];
      }),
    startCall: (input) => calls.start(input),
    sessionTarget: (sessionId, owner) => checkSessionTarget(sessionId, owner),
    endCall: (id, caller) => calls.end(id, caller),
    calls: () => calls.calls(),
    setPaused: (id, caller, paused) => calls.setPaused(id, caller, paused),
    listCalls: (caller) => listCalls(caller),
    // The call screen's ＋ Add (Nov 24 2026): only the device that may control the call adds to it.
    callAttachments: (callId, caller) => calls.callFor(callId, caller)?.call ?? null,
    callProgress: (callId, caller) => {
      const found = calls.callFor(callId, caller);
      if (!found) return null;
      const brainNow = found.target === null && isMcpEnabled() ? findBrain(bDeps) : null;
      // A session call shows its session in the central's place, and has no tasks.
      const central = found.target !== null
        ? { centralId: '', sessionId: found.target.sessionId }
        : brainNow && 'centralId' in brainNow ? { centralId: brainNow.centralId, sessionId: brainNow.session.sessionId } : null;
      return collectCallProgress<ProgressSession>({
        call: found.call,
        startedAt: found.startedAt,
        now: Date.now(),
        central,
        tasks: (centralId) => (centralId === '' ? [] : options.tasks?.(centralId) ?? []),
        getSession: (id) => {
          const s = getSession(id);
          return s ? toProgressSession(s) : null;
        },
        canSee: (s) => canSeeSession(caller.isLocal, s.card),
      });
    },
    transcribe: (input, owner) => transcribeFor(input, owner.isLocal),
  });

  const all = Router();
  all.use(router);
  all.use(createMemoryRouter({
    isLocal: (req) => isLocalRequest(req),
    projectsFor: visibleProjects,
    memory,
    // The live call, else the newest (Dec 24 2026: several calls; a paused one can still be the one just spoken in).
    liveCall: () => {
      const all = calls.calls();
      const pick = all.find((c) => c.live) ?? all[all.length - 1];
      const found = pick ? calls.callFor(pick.callId, { isLocal: true, key: '' }) : null;
      return found ? { callId: `call-${found.startedAt}`, lines: found.call.transcript() } : null;
    },
  }));
  all.use(createCallRecordsRouter({
    isLocal: (req) => isLocalRequest(req),
    callerKey: (req) => getTokenLineage(extractToken(req)) ?? '',
    records: () => callRecords,
    sharedSession: (id) => {
      const s = getSession(id);
      return !!s && canSeeSession(false, s);
    },
  }));
  /**
   * A WebSocket on /api/voice/call/:id/audio (Dec 20 2026): the device's audio for that call, proved by its ticket
   * (callManager.claimAudio). False when `url` is not that path, so index.ts carries on with the dashboard socket.
   */
  const audioSocket = (ws: DeviceSocketLike, url: string | undefined): boolean => {
    const path = audioPathCall(url);
    if (!path) return false;
    const claimed = calls.claimAudio(path.callId, path.ticket);
    if (!claimed) {
      log.warn('voice', 'Refused a call audio socket: unknown call or ticket');
      ws.close(4001, 'Unauthorized');
      return true;
    }
    relayCallAudio(ws, claimed.line, claimed.call);
    log.info('voice', `Call ${path.callId}: the device's audio is connected`);
    return true;
  };

  return { router: all, audioSocket, endCallsFor: calls.endFor, close: () => calls.close() };
}
