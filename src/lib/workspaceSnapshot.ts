/**
 * workspaceSnapshot.ts — Export/import live workspace state.
 * Captures session configs, project tab layouts, room assignments,
 * and session metadata so the workspace can be recreated later.
 */
import type { Session, SessionCentralMarker, SessionHookLevel, SshConfig } from '@/types';
import { isAlertLevel, type AlertLevel } from '@/lib/attention';
import { useRoomStore } from '@/stores/roomStore';
import type { Room } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { canWriteWorkspace } from '@/stores/presenceStore';
import { keptItemIds } from '@/lib/queueItemIds';
import { cutOffMark } from '@/lib/queueStep';
import { useQueueStore } from '@/stores/queueStore';
import type { QueueItem, QueueAutomationConfig } from '@/stores/queueStore';
import { useFloatingSessionsStore } from '@/stores/floatingSessionsStore';
import { useUiStore } from '@/stores/uiStore';

// ---------------------------------------------------------------------------
// Snapshot shape
// ---------------------------------------------------------------------------

/** A single project file-view sub-tab (matches ProjectTabContainer's SubTab) */
export interface ProjectSubTab {
  id: string;
  label: string;
  /** User-set name that persists until renamed again or tab is closed */
  customLabel?: string;
  projectPath: string;
  initialPath?: string;
  /** True if initialPath points to a file (not a directory) */
  initialIsFile?: boolean;
}

export interface SessionSnapshot {
  /** Original session ID — used to remap room assignments on import */
  originalSessionId: string;
  /** Current PTY identity, used to reconcile a temporary terminal card with its hook UUID. */
  terminalId?: string;
  /** Prior hook IDs already folded into this session's resume/re-key lineage. */
  previousSessionIds?: string[];
  title: string;
  /** Session status at export time (e.g. 'idle', 'working', 'ended') */
  status?: string;
  accentColor?: string;
  characterModel?: string;
  pinned?: boolean;
  /** Its place in PINNED (Session.pinOrder). */
  pinOrder?: number;
  muted?: boolean;
  /**
   * The person's hands-off switch (server/mcp): no central may type into, task or queue for this session. Only
   * ever `true`: absent already means a central may steer it. A restore sends it back with the new terminal.
   */
  handsOff?: boolean;
  /** The Automation mark (lite hooks, server/sessionHookLevel.ts). Only ever `'lite'`; a restore relaunches with it. */
  hookLevel?: SessionHookLevel;
  alerted?: boolean;
  /**
   * The session's own alert level (Nov 25 2026, lib/attention.ts); absent when it follows its room and the default.
   * `muted` / `alerted` stay beside it for older builds; a restore sends all three and the level wins.
   */
  alertLevel?: AlertLevel;
  enableOpsTerminal: boolean;
  sshConfig: SshConfig;
  /** Original startup command with full params (e.g. 'claude --model opus', 'codex --full-auto') */
  startupCommand?: string;
  /** Permission mode at export time — used to reconstruct CLI flags when startupCommand is absent */
  permissionMode?: string | null;
  /** AI model + effort level chosen when the session was created (e.g. effort
   *  'ultracode'). Without these a resumed session comes back at the DEFAULT
   *  effort/model after an AASC restart — on resume they are re-applied the same
   *  way creation applies them: standard levels via the `--effort`/`--model`
   *  launch flags, `ultracode` via the post-startup `/effort ultracode` slash
   *  command typed into the terminal. */
  effortLevel?: string;
  model?: string;
  /** AASC-54: the session answers Claude's folder-trust prompt itself (a phone's launch in a new
   *  folder). Kept so a restore never answers it; only ever `false`. */
  autoConfirmTrust?: false;
  /** The share choice: true = shared (📡, or started from a phone), false = hidden on purpose.
   *  Absent = never chosen, so a restore applies the Mac's "share new sessions" default. */
  remoteVisible?: boolean;
  /** User's progress remark. Without this the note is lost on every workspace
   *  export/import — which is the app's canonical restart path. */
  remark?: string | null;
  projectTabs: { tabs: ProjectSubTab[]; active: string } | null;
  /** Open file tabs per project sub-tab: key = subTabId, value = { tabs, active } */
  fileTabs?: Record<string, { tabs: { path: string; name: string }[]; active: string | null }>;
  /** Queued prompts at export time. Carries the full loop/schedule automation
   *  so a restored loop keeps looping — previously only text/position/images
   *  survived, so a loop came back with no `type` (→ treated as 'once') and was
   *  consumed/deleted on its first fire. */
  queueItems?: Array<
    Pick<
      QueueItem,
      | 'text'
      | 'position'
      | 'createdAt'
      | 'images'
      | 'type'
      | 'intervalMs'
      | 'runAt'
      | 'beforeChain'
      | 'afterChain'
      | 'excludeWindows'
      | 'firstFireOfDay'
      | 'disabled'
      | 'totalFires'
      | 'send'
    > & {
      /** Its id, so a restored item is the same item (src/lib/queueItemIds.ts). Absent in an older snapshot. */
      id?: number;
    }
  >;
  /** Per-session queue automation (paused / quiet-hours / auto-send / auto-enter).
   *  Carried through restore so a session the user paused or silenced stays
   *  that way — without this, the config reset to defaults on every restart and
   *  a paused loop came back armed and fired one interval later. */
  automation?: QueueAutomationConfig;
  /** Process-isolation marker (clone/fork/popup). Restored so the kill flow keeps guarding the origin's PID after restart. */
  isFork?: boolean;
  /**
   * True for floating Explain/Translate popup sessions — kept out of the agents
   * list and rendered as PiP windows. Always written by new exports (false for
   * clone/fork sessions); absent only in legacy snapshots, where
   * `isFork && originSessionId` is the fallback floating heuristic.
   */
  isFloating?: boolean;
  /** Origin session ID — required to re-attach the floating window to its parent after restart. */
  originSessionId?: string;
  /**
   * The session was a central (server/mcp): its marker, never a token. A restore sends it back and the
   * server mints the same central again, under this id, for the new terminal.
   */
  central?: SessionCentralMarker;
}

export interface WorkspaceSnapshot {
  version: 1;
  exportedAt: number;
  sessions: SessionSnapshot[];
  rooms: Room[];
}

/**
 * Whether a snapshot entry is a floating PiP popup. Legacy snapshots (exported
 * before isFloating existed) never carry the field — for those, fall back to
 * the old `isFork && originSessionId` heuristic, matching how those sessions
 * behaved before the upgrade. New snapshots always write the field, so clones
 * (isFloating: false) restore as visible sessions.
 */
export function isFloatingSnapshot(s: SessionSnapshot): boolean {
  return s.isFloating ?? !!(s.isFork && s.originSessionId);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function getProjectTabs(sessionId: string): { tabs: ProjectSubTab[]; active: string } | null {
  try {
    const raw = localStorage.getItem(`agent-manager:project-tabs:session:${sessionId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) return parsed;
    }
  } catch { /* ignore */ }
  return null;
}

/** Collect open file tabs for each project sub-tab of a session */
function getFileTabs(sessionId: string, projectTabs: { tabs: ProjectSubTab[] } | null): Record<string, { tabs: { path: string; name: string }[]; active: string | null }> | undefined {
  if (!projectTabs) return undefined;
  const result: Record<string, { tabs: { path: string; name: string }[]; active: string | null }> = {};
  let found = false;
  for (const subTab of projectTabs.tabs) {
    try {
      const raw = localStorage.getItem(`agent-manager:file-tabs:${sessionId}:${subTab.id}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
          result[subTab.id] = { tabs: parsed.tabs, active: parsed.active ?? null };
          found = true;
        }
      }
    } catch { /* ignore */ }
  }
  return found ? result : undefined;
}

export function buildSnapshot(
  sessions: Map<string, Session>,
  rooms: Room[],
): WorkspaceSnapshot {
  const sessionSnapshots: SessionSnapshot[] = [];
  // Live id → the id it is saved under (savedIdentityOf); rooms follow it.
  const exportedSessionIds = new Map<string, string>();
  const identityAliases = buildSessionIdentityAliases(sessions);
  const splitCards = findSplitCards(sessions, identityAliases);

  for (const live of sessions.values()) {
    const canonicalId = resolveIdentityAlias(live.sessionId, identityAliases);
    if (canonicalId !== live.sessionId) continue;
    const splitCard = live.sshConfig ? undefined : splitCards.get(live.sessionId);
    const session = splitCard ? foldSplitCard(splitCard, live) : live;
    // Only export sessions that have SSH config (can be recreated)
    if (!session.sshConfig) continue;
    // Never recreate sessions that were explicitly killed or archived by the user
    if (session.archived) continue;
    // Skip ended sessions — they can't be meaningfully restored. A session AASC put to sleep
    // (server/sessionSleep.ts) reads as ended but is still the person's: it is kept, and resumed.
    if (session.status === 'ended' && !session.asleepAt) continue;

    const savedId = savedIdentityOf(session);
    exportedSessionIds.set(session.sessionId, savedId);
    // A split card's tabs are under its terminal id (findSplitCards).
    const tabsId = splitCard && !getProjectTabs(session.sessionId) ? splitCard.sessionId : session.sessionId;
    const projectTabs = getProjectTabs(tabsId);
    // Capture the per-session automation config only when it deviates from the
    // defaults — a default config carries no information and just bloats the
    // snapshot. A restored config keeps a paused/silenced session that way.
    const queueState = useQueueStore.getState();
    const rawAutomation = queueState.automation.get(session.sessionId) ?? (splitCard && queueState.automation.get(splitCard.sessionId));
    const automation =
      rawAutomation &&
      (rawAutomation.paused ||
        !rawAutomation.autoSend ||
        !rawAutomation.autoEnter ||
        !rawAutomation.idleGuard ||
        !rawAutomation.skipWhenPrompting ||
        (rawAutomation.loopExcludeWindows?.length ?? 0) > 0)
        ? { ...rawAutomation }
        : undefined;
    const rawQueue = queueState.queues.get(session.sessionId)?.length
      ? queueState.queues.get(session.sessionId)
      : splitCard && queueState.queues.get(splitCard.sessionId);
    const queueItems = rawQueue && rawQueue.length > 0
      ? rawQueue.map((q) => ({
          id: q.id,
          text: q.text,
          position: q.position,
          createdAt: q.createdAt,
          images: q.images,
          // Automation metadata — required for a loop/schedule to survive a
          // restore as the same type instead of degrading to a 'once' item.
          type: q.type,
          intervalMs: q.intervalMs,
          runAt: q.runAt,
          beforeChain: q.beforeChain,
          afterChain: q.afterChain,
          excludeWindows: q.excludeWindows,
          firstFireOfDay: q.firstFireOfDay,
          disabled: q.disabled,
          totalFires: q.totalFires,
          ...(q.send ? { send: q.send } : {}),
        }))
      : undefined;
    const previousIds = [
      ...(session.previousSessions?.map((previous) => previous.sessionId) ?? []),
      ...(splitCard ? [splitCard.sessionId] : []),
      ...(savedId !== session.sessionId ? [session.sessionId] : []),
    ];
    sessionSnapshots.push({
      originalSessionId: savedId,
      terminalId: session.terminalId || session.lastTerminalId || undefined,
      previousSessionIds: previousIds.length > 0 ? previousIds : undefined,
      title: session.title,
      status: session.asleepAt ? 'idle' : session.status,
      accentColor: session.accentColor,
      characterModel: session.characterModel,
      pinned: session.pinned,
      ...(session.pinned && session.pinOrder !== undefined ? { pinOrder: session.pinOrder } : {}),
      muted: session.muted,
      ...(session.handsOff === true ? { handsOff: true as const } : {}),
      ...(session.hookLevel === 'lite' ? { hookLevel: 'lite' as const } : {}),
      alerted: session.alerted,
      ...(session.alertLevel ? { alertLevel: session.alertLevel } : {}),
      enableOpsTerminal: !!session.opsTerminalId || !!session.hadOpsTerminal,
      sshConfig: { ...session.sshConfig },
      startupCommand: session.startupCommand,
      permissionMode: session.permissionMode,
      effortLevel: session.effortLevel,
      ...(session.sshConfig?.autoConfirmTrust === false ? { autoConfirmTrust: false as const } : {}),
      ...(typeof session.remoteVisible === 'boolean' ? { remoteVisible: session.remoteVisible } : {}),
      // Only persist a clean model id. For non-Claude sessions `session.model`
      // is the raw launch command (contains spaces/flags) and for contaminated
      // Claude ids it may carry brackets — either would fail the server's `model`
      // regex and (before the `.catch(undefined)` safety net) 400 the whole
      // restore. The model only re-applies to Claude via `--model` anyway.
      model: session.model && /^[a-zA-Z0-9._-]+$/.test(session.model) ? session.model : undefined,
      remark: session.remark,
      projectTabs,
      fileTabs: getFileTabs(tabsId, projectTabs),
      queueItems,
      automation,
      isFork: session.isFork,
      // Explicit false (not undefined) so import can tell a new-format clone
      // from a legacy-snapshot float (the field is absent entirely pre-isFloating).
      isFloating: !!session.isFloating,
      originSessionId: session.originSessionId,
      ...(session.central ? { central: { ...session.central } } : {}),
    });
  }

  // A popup's origin follows the id its origin card was saved under (savedIdentityOf, a folded split
  // card), or the restore drops it as an orphan.
  const withOrigins = sessionSnapshots.map((snap) => {
    const savedOrigin = snap.originSessionId
      && exportedSessionIds.get(resolveIdentityAlias(snap.originSessionId, identityAliases));
    return savedOrigin && savedOrigin !== snap.originSessionId ? { ...snap, originSessionId: savedOrigin } : snap;
  });

  // Only include rooms that reference exported sessions.
  // Filter out stale session IDs (hook-only, ended, or excluded sessions)
  // so the snapshot stays clean and importable without orphaned references.
  const snapshotRooms = rooms.map((r) => ({
    ...r,
    sessionIds: [...new Set(
      r.sessionIds
        .map((id) => exportedSessionIds.get(resolveIdentityAlias(id, identityAliases)))
        .filter((id): id is string => id !== undefined),
    )],
  }));

  return {
    version: 1,
    exportedAt: Date.now(),
    sessions: deduplicateSessions(withOrigins),
    rooms: snapshotRooms,
  };
}

// ---------------------------------------------------------------------------
// Download as JSON file
// ---------------------------------------------------------------------------

export function downloadSnapshot(snapshot: WorkspaceSnapshot): void {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const date = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.download = `workspace-snapshot-${date}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Save to AASC config (server-side)
// ---------------------------------------------------------------------------

export async function saveToConfig(snapshot: WorkspaceSnapshot): Promise<void> {
  const res = await fetch('/api/workspace/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(data.error || 'Failed to save workspace');
  }
}

// ---------------------------------------------------------------------------
// Load from AASC config (server-side)
// ---------------------------------------------------------------------------

async function sessionsForSnapshotReconciliation(): Promise<Map<string, Session>> {
  const hydrated = useSessionStore.getState().sessions;
  if (hydrated.size > 0) return hydrated;

  // Workspace auto-load can run before the WebSocket snapshot hydrates Zustand.
  // Ask the server directly so its terminal ownership and previous-session
  // lineage can clean the saved snapshot on the very first cold start.
  try {
    const response = await fetch('/api/sessions');
    if (!response.ok) return hydrated;
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return hydrated;
    const entries = Object.entries(data).filter(
      (entry): entry is [string, Session] =>
        !!entry[1] && typeof entry[1] === 'object' && typeof (entry[1] as Session).sessionId === 'string',
    );
    return new Map(entries);
  } catch {
    return hydrated;
  }
}

export async function loadFromConfig(): Promise<WorkspaceSnapshot | null> {
  const res = await fetch('/api/workspace/load');
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || !data.version) return null;
  return reconcileWorkspaceSnapshot(data as WorkspaceSnapshot, await sessionsForSnapshotReconciliation());
}

// ---------------------------------------------------------------------------
// Load from file
// ---------------------------------------------------------------------------

export function loadFromFile(file: File): Promise<WorkspaceSnapshot> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result as string);
        if (!parsed.version || !Array.isArray(parsed.sessions)) {
          reject(new Error('Invalid workspace snapshot file'));
          return;
        }
        resolve(reconcileWorkspaceSnapshot(parsed as WorkspaceSnapshot, useSessionStore.getState().sessions));
      } catch {
        reject(new Error('Failed to parse snapshot file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(file);
  });
}

// ---------------------------------------------------------------------------
// Deduplication — remove duplicate sessions by title + SSH config
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Saved terminal scrollback — claim buffers without cross-injecting them
// ---------------------------------------------------------------------------

/** One saved scrollback buffer returned by POST /api/sessions/clear-all. */
export interface SavedOutputEntry {
  key: string;
  /** Owning live session id. Older servers omit it — then `key` alone decides. */
  sessionId?: string;
  data: string;
}

/**
 * Buffers grouped by their (non-unique) `title\0workDir` key. Entries are
 * REMOVED as they are claimed, so one buffer can never be handed to two
 * sessions.
 */
export type SavedOutputIndex = Map<string, SavedOutputEntry[]>;

export function buildSavedOutputIndex(entries: SavedOutputEntry[]): SavedOutputIndex {
  const index: SavedOutputIndex = new Map();
  for (const e of entries) {
    if (!e || !e.key || !e.data) continue;
    const bucket = index.get(e.key);
    if (bucket) bucket.push(e);
    else index.set(e.key, [e]);
  }
  return index;
}

/**
 * The order a restore creates its sessions in, which is the order the server starts their CLIs
 * (a few at a time, server/launchQueue.ts): pinned sessions first, in pin order, then the rest as
 * saved. Floating popups keep their place among the rest.
 */
export function restoreLaunchOrder<T extends Pick<SessionSnapshot, 'pinned' | 'pinOrder'>>(sessions: readonly T[]): T[] {
  const pinned = sessions
    .filter((s) => s.pinned)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.pinOrder ?? Number.MAX_SAFE_INTEGER) - (b.s.pinOrder ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .map(({ s }) => s);
  return [...pinned, ...sessions.filter((s) => !s.pinned)];
}

/**
 * Claim the scrollback belonging to one restored session, removing it from the
 * index so no other session can receive the same bytes.
 *
 * Matching order:
 *  1. Exact `sessionId === originalSessionId` — correct whenever the snapshot
 *     was saved from these same live sessions (auto-save → restart).
 *  2. First remaining entry under the key — the export→import case, where ids
 *     were reminted and `title\0workDir` is the only surviving identity.
 *
 * Returns undefined when nothing is left to claim. Previously this was a plain
 * non-consuming `Map.get()` over a LAST-WINS map: two sessions sharing a title
 * in one workDir both received the same (foreign) buffer, which
 * `prefillTerminalOutput` then concatenated AHEAD of the new PTY's own output —
 * so the terminal replayed another session's scrollback followed by its own
 * banner.
 */
export function claimSavedOutput(
  index: SavedOutputIndex,
  key: string,
  originalSessionId?: string,
): string | undefined {
  const bucket = index.get(key);
  if (!bucket || bucket.length === 0) return undefined;

  let pick = 0;
  if (originalSessionId) {
    const exact = bucket.findIndex((e) => e.sessionId === originalSessionId);
    if (exact !== -1) pick = exact;
  }

  const [claimed] = bucket.splice(pick, 1);
  if (bucket.length === 0) index.delete(key);
  return claimed?.data;
}

function sessionDedupeKey(snap: SessionSnapshot): string {
  const cfg = snap.sshConfig;
  // 8-field formula matching the server (RC-2 fix). Adding originalSessionId
  // ensures sessions with identical title+workdir+command but different IDs
  // (e.g. multiple Claude resume sessions on the same project) are kept apart.
  return [
    snap.title ?? '',
    cfg?.host ?? '',
    cfg?.port ?? '',
    cfg?.username ?? '',
    cfg?.workingDir ?? '',
    cfg?.command ?? '',
    snap.startupCommand ?? '',
    snap.originalSessionId ?? '',
  ].join('\0');
}

export function deduplicateSessions(sessions: SessionSnapshot[]): SessionSnapshot[] {
  const seen = new Set<string>();
  const result: SessionSnapshot[] = [];
  for (const snap of sessions) {
    const key = sessionDedupeKey(snap);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(snap);
  }
  return result;
}

function sessionIdentityRank(session: Session): number {
  const hookId = /^(?:term|pty)-/.test(session.sessionId) ? 0 : 1;
  const live = session.status === 'ended' && !session.asleepAt ? 0 : 1;
  return hookId * 1e15 + live * 1e14 + (session.lastActivityAt || session.startedAt || 0);
}

/**
 * The id a card is saved under: its own, or, while it is still keyed by its terminal id, the session
 * its restore resumed (Session.launchResumeId). Codex sends no hook until its first prompt, so an
 * unprompted restored Codex card was saved under its terminal id and came back fresh (Oct 30 2026).
 */
function savedIdentityOf(session: Session): string {
  return isSyntheticTerminalId(session.sessionId) && session.launchResumeId ? session.launchResumeId : session.sessionId;
}

/**
 * Split pairs, keyed by the twin's id (Oct 30 2026). A card whose first hook was lost stays keyed
 * by its terminal while a twin under the real session id takes the hooks. The terminal alias picks
 * the twin, which has no launch config, so both were skipped and the card was lost on restart.
 * Here: each twin without a launch config, and the one recreatable `term-`/`pty-` card it aliases.
 */
function findSplitCards(sessions: Map<string, Session>, aliases: Map<string, string>): Map<string, Session> {
  const byId = new Map([...sessions.values()].map((session) => [session.sessionId, session]));
  const cards = new Map<string, Session>();
  const ambiguous = new Set<string>();
  for (const session of sessions.values()) {
    if (!session.sshConfig || !isSyntheticTerminalId(session.sessionId) || session.isFork) continue;
    const twinId = resolveIdentityAlias(session.sessionId, aliases);
    const twin = twinId !== session.sessionId ? byId.get(twinId) : undefined;
    if (!twin || twin.sshConfig || twin.isFork) continue;
    if (cards.has(twinId)) ambiguous.add(twinId);
    else cards.set(twinId, session);
  }
  for (const id of ambiguous) cards.delete(id);
  return cards;
}

/**
 * The card's identity and launch config over the twin's thread (sessionMatcher `foldSplitPair`
 * does the same on the server). A twin that ended for good, not asleep, takes the card's status,
 * so a live card is still saved.
 */
function foldSplitCard(card: Session, twin: Session): Session {
  const endedForGood = twin.status === 'ended' && !twin.asleepAt;
  return {
    ...twin,
    title: card.title || twin.title,
    remark: card.remark ?? twin.remark,
    accentColor: card.accentColor ?? twin.accentColor,
    characterModel: card.characterModel ?? twin.characterModel,
    pinned: card.pinned ?? twin.pinned,
    pinOrder: card.pinOrder ?? twin.pinOrder,
    muted: card.muted ?? twin.muted,
    handsOff: card.handsOff ?? twin.handsOff,
    hookLevel: card.hookLevel ?? twin.hookLevel,
    alerted: card.alerted ?? twin.alerted,
    alertLevel: card.alertLevel ?? twin.alertLevel,
    remoteVisible: card.remoteVisible ?? twin.remoteVisible,
    central: card.central ?? twin.central,
    effortLevel: card.effortLevel ?? twin.effortLevel,
    permissionMode: card.permissionMode ?? twin.permissionMode,
    opsTerminalId: card.opsTerminalId ?? twin.opsTerminalId,
    hadOpsTerminal: card.hadOpsTerminal ?? twin.hadOpsTerminal,
    sshConfig: card.sshConfig,
    startupCommand: twin.startupCommand || card.startupCommand,
    terminalId: card.terminalId || twin.terminalId,
    lastTerminalId: card.lastTerminalId || twin.lastTerminalId,
    ...(endedForGood ? { status: card.status, asleepAt: undefined } : {}),
  };
}

/** Follow a terminal/previous-session alias chain with a cycle guard. */
export function resolveIdentityAlias(id: string, aliases: Map<string, string>): string {
  let current = id;
  const visited = new Set<string>();
  while (!visited.has(current)) {
    visited.add(current);
    const next = aliases.get(current);
    if (!next || next === current) return current;
    current = next;
  }
  return id;
}

/**
 * Build high-confidence duplicate mappings from live identity ownership.
 * Titles, paths, and PIDs are deliberately ignored: legitimate parallel Codex
 * threads can share all three. A managed terminal and an explicit recorded
 * previous-session ID are the high-confidence ownership signals.
 */
export function buildSessionIdentityAliases(sessions: Map<string, Session>): Map<string, string> {
  const aliases = new Map<string, string>();
  const normalized = [...sessions.entries()]
    .map(([key, session]) => ({ id: session.sessionId || key, session }))
    .sort((a, b) => sessionIdentityRank(a.session) - sessionIdentityRank(b.session));

  const terminalOwners = new Map<string, { id: string; rank: number }>();

  for (const { id, session } of normalized) {
    const rank = sessionIdentityRank(session);
    for (const terminalId of [session.terminalId, session.lastTerminalId]) {
      if (!terminalId) continue;
      const owner = terminalOwners.get(terminalId);
      if (!owner || rank >= owner.rank) terminalOwners.set(terminalId, { id, rank });
    }
    for (const previous of session.previousSessions ?? []) {
      if (previous.sessionId && previous.sessionId !== id) aliases.set(previous.sessionId, id);
    }
  }

  for (const { id, session } of normalized) {
    for (const terminalId of [session.terminalId, session.lastTerminalId]) {
      if (!terminalId) continue;
      const owner = terminalOwners.get(terminalId);
      if (owner) aliases.set(terminalId, owner.id);
      if (owner && owner.id !== id) aliases.set(id, owner.id);
    }
  }

  // Flatten chains so consumers can remap rooms in one pass.
  for (const id of [...aliases.keys()]) {
    aliases.set(id, resolveIdentityAlias(id, aliases));
  }
  return aliases;
}

function isSyntheticTerminalId(id: string): boolean {
  return /^(?:term|pty)-/.test(id);
}

function legacyTerminalIdentity(session: SessionSnapshot): string {
  const cfg = session.sshConfig;
  return [
    session.title ?? '',
    cfg?.host ?? '',
    cfg?.port ?? '',
    cfg?.username ?? '',
    cfg?.workingDir ?? '',
    cfg?.command ?? '',
  ].join('\0');
}

/**
 * Remove already-migrated cards from a saved workspace and remap its rooms.
 * Live lineage repairs legacy snapshots; new snapshots also carry their own
 * terminal/previous IDs so they remain self-healing after a restart.
 */
export function reconcileWorkspaceSnapshot(
  snapshot: WorkspaceSnapshot,
  liveSessions: Map<string, Session>,
): WorkspaceSnapshot {
  const snapshotIds = new Set(snapshot.sessions.map((session) => session.originalSessionId));
  const aliases = buildSessionIdentityAliases(liveSessions);
  const liveById = new Map([...liveSessions.values()].map((session) => [session.sessionId, session]));
  const tombstones = new Set<string>();

  for (const session of snapshot.sessions) {
    for (const oldId of [session.terminalId, ...(session.previousSessionIds ?? [])]) {
      if (oldId && oldId !== session.originalSessionId && !aliases.has(oldId)) {
        aliases.set(oldId, session.originalSessionId);
      }
    }
  }

  // Legacy snapshots predate terminal/lineage fields. A stale placeholder is
  // still identifiable when it is an idle synthetic term-/pty- card with no
  // startup command and a hook-UUID Codex entry has the exact same title and
  // launch configuration. Never merge UUID entries with one another: parallel
  // Codex threads may intentionally share title, cwd, command, and host PID.
  const canonicalByLegacyIdentity = new Map<string, SessionSnapshot[]>();
  for (const session of snapshot.sessions) {
    if (isSyntheticTerminalId(session.originalSessionId) || !session.startupCommand) continue;
    const command = session.sshConfig?.command?.trim().toLowerCase() || '';
    if (!command.startsWith('codex')) continue;
    const key = legacyTerminalIdentity(session);
    const candidates = canonicalByLegacyIdentity.get(key);
    if (candidates) candidates.push(session);
    else canonicalByLegacyIdentity.set(key, [session]);
  }
  for (const session of snapshot.sessions) {
    if (!isSyntheticTerminalId(session.originalSessionId)) continue;
    // Exact live terminal/lineage ownership wins over the legacy title/config
    // heuristic. Otherwise an ambiguous legacy group can tombstone a known
    // alias and drop its room reference instead of migrating it.
    if (aliases.has(session.originalSessionId)) continue;
    if (session.status !== 'idle' || session.startupCommand) continue;
    const command = session.sshConfig?.command?.trim().toLowerCase() || '';
    if (!command.startsWith('codex')) continue;
    const candidates = canonicalByLegacyIdentity.get(legacyTerminalIdentity(session)) ?? [];
    if (candidates.length === 1) {
      aliases.set(session.originalSessionId, candidates[0].originalSessionId);
    } else if (candidates.length > 1) {
      // The placeholder is certainly stale, but the correct one of several
      // parallel UUID cards is unknowable without lineage. Drop only the ghost.
      tombstones.add(session.originalSessionId);
    }
  }

  for (const id of [...aliases.keys()]) {
    aliases.set(id, resolveIdentityAlias(id, aliases));
  }

  const canonicalFor = (id: string): string | null => {
    const resolved = resolveIdentityAlias(id, aliases);
    if (tombstones.has(id) && resolved === id) return null;
    if (snapshotIds.has(resolved)) return resolved;
    // Preserve an active live owner even when only its old identity exists in
    // the saved snapshot: import clears server state before restoring, so
    // dropping it here would destroy the active conversation. Ended owners are
    // intentionally omitted to avoid resurrecting stale cards.
    const liveOwner = liveById.get(resolved);
    if (resolved !== id && liveOwner) {
      return liveOwner.status === 'ended' ? null : resolved;
    }
    return id;
  };

  const kept: SessionSnapshot[] = [];
  const seen = new Set<string>();
  for (const session of snapshot.sessions) {
    const canonicalId = canonicalFor(session.originalSessionId);
    if (!canonicalId || seen.has(canonicalId)) continue;
    // If the canonical snapshot is present, prefer its own metadata rather than
    // an earlier alias record. Otherwise retain the alias record under the live
    // canonical ID so clear-and-restore does not lose that session.
    if (canonicalId !== session.originalSessionId && snapshotIds.has(canonicalId)) continue;
    seen.add(canonicalId);
    kept.push(canonicalId === session.originalSessionId
      ? session
      : { ...session, originalSessionId: canonicalId });
  }

  const rooms = (snapshot.rooms ?? []).map((room) => ({
    ...room,
    sessionIds: [...new Set(
      room.sessionIds
        .map(canonicalFor)
        .filter((id): id is string => !!id && seen.has(id)),
    )],
  }));

  return { ...snapshot, sessions: deduplicateSessions(kept), rooms };
}

// ---------------------------------------------------------------------------
// Import — recreate sessions from snapshot
// ---------------------------------------------------------------------------

export async function importSnapshot(
  snapshot: WorkspaceSnapshot,
  callbacks: {
    onSessionCreated: (terminalId: string, snap: SessionSnapshot) => void;
    onProgress?: (done: number, total: number, currentTitle: string) => void;
    onComplete: (created: number, failed: number) => void;
  },
  /**
   * Optional restore filter: when provided, only sessions whose
   * `originalSessionId` is in this set are launched. Sessions excluded by the
   * filter still participate in canonical-map dedup so room remapping doesn't
   * drop their references, but they will not receive a new terminalId and so
   * naturally fall out of the restored rooms.
   *
   * Pass `null` / `undefined` to restore every session (current behavior).
   */
  sessionFilter?: Set<string> | null,
): Promise<{ created: number; failed: number; failedTitles: string[] }> {
  snapshot = reconcileWorkspaceSnapshot(snapshot, useSessionStore.getState().sessions);
  // Block auto-save for the duration of the import — during clear-all + recreate
  // the Zustand store transiently holds dying old IDs alongside in-flight new IDs,
  // and any auto-save firing in that window writes a corrupt accumulated snapshot.
  _importInProgress = true;
  cancelAutoSave();
  // Track titles of sessions whose creation failed so the UX layer can surface them.
  const failedTitles: string[] = [];

  // Clear all existing sessions before loading from the snapshot.
  // This ensures the workspace is fully replaced, not merged.
  // The server returns saved terminal output buffers so we can restore scrollback.
  // Per Contract C2: pass suppressBroadcast: true so the server skips the
  // CLEAR_BROWSER_DB broadcast (which would race with our restored localStorage).
  // key (title\0workDir) -> LIST of buffers. Must not be a last-wins
  // key->data map: the key is not unique, and collapsing it silently dropped
  // buffers and handed the survivor to every same-key session.
  let savedOutputIndex: SavedOutputIndex = new Map();
  try {
    const clearRes = await fetch('/api/sessions/clear-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suppressBroadcast: true }),
    });

    // 409 = the server refused because sessions are live and this client does
    // not own the workspace restore. ABORT the whole import — do not fall
    // through. Continuing would clear the Zustand store and then re-create
    // every session on top of the ones still running on the server, which is
    // exactly the duplicate-card / dead-terminal outcome the guard exists to
    // prevent. This is the one failure mode where "continue anyway" is worse
    // than doing nothing.
    if (clearRes.status === 409) {
      const detail = await clearRes.json().catch(() => ({}) as { by?: string; liveSessions?: number });
      console.warn(
        `[workspace] Import aborted — ${detail.liveSessions ?? 'some'} session(s) are live and ` +
          `the workspace is owned by ${detail.by ?? 'another device'}.`,
      );
      _importInProgress = false;
      return { created: 0, failed: 0, failedTitles: [] };
    }

    if (clearRes.ok) {
      const clearData = await clearRes.json();
      if (Array.isArray(clearData.savedOutputs)) {
        savedOutputIndex = buildSavedOutputIndex(clearData.savedOutputs);
      }
    }
    // Clear Zustand session store immediately so stale sessions don't linger.
    // The server-side clearBrowserDb broadcast only clears IndexedDB, not the
    // in-memory store.  Without this, old sessions persist in Zustand until a
    // WebSocket reconnect, causing auto-save to export ghosts and the sidebar
    // to show duplicate entries.
    useSessionStore.getState().setSessions(new Map());
  } catch {
    // If the endpoint doesn't respond, continue anyway — dedup will handle it
    console.warn('[workspace] Failed to clear sessions before import');
  }

  let created = 0;
  let failed = 0;

  // Map old session IDs to new terminal IDs for room remapping
  const idRemap = new Map<string, string>();

  // Floating popups (Explain/Translate PiP windows) are re-opened in a SECOND
  // pass, after idRemap is fully built, so each is re-linked to its origin
  // session's NEW id. Re-opening inline would pin the popup to the stale
  // snapshot id (and a fork may be processed before its origin), leaving it
  // unable to match any selectable session — i.e. invisible forever.
  const pendingFloatReopens: Array<{
    terminalId: string;
    label: string;
    snapshotOriginId: string;
  }> = [];

  // Build a map of dropped (duplicate) session IDs to their canonical session ID,
  // so rooms referencing duplicate sessions can still be remapped correctly.
  const canonicalMap = new Map<string, string>(); // droppedOriginalId -> canonicalOriginalId
  {
    const seenKeys = new Map<string, string>(); // dedupeKey -> first originalSessionId
    for (const snap of snapshot.sessions) {
      const key = sessionDedupeKey(snap);
      if (!seenKeys.has(key)) {
        seenKeys.set(key, snap.originalSessionId);
      } else {
        canonicalMap.set(snap.originalSessionId, seenKeys.get(key)!);
      }
    }
  }

  // Deduplicate sessions before importing
  const allDedupedSessions = deduplicateSessions(snapshot.sessions);
  const skipped = snapshot.sessions.length - allDedupedSessions.length;
  if (skipped > 0) {
    console.warn(`[workspace] Skipped ${skipped} duplicate session(s) during import`);
  }

  // Apply user-selected restore filter (from the RestorePickerModal). When the
  // filter is null/undefined, all sessions resume — preserves legacy behavior.
  const userFiltered = sessionFilter
    ? allDedupedSessions.filter((s) => sessionFilter.has(s.originalSessionId))
    : allDedupedSessions;
  if (sessionFilter) {
    const excluded = allDedupedSessions.length - userFiltered.length;
    if (excluded > 0) {
      console.info(`[workspace] Restore filter: skipping ${excluded} session(s) not selected by user`);
    }
  }

  // Drop floating popups whose origin session isn't part of this restore. A
  // popup only renders under its origin session, so without that session it
  // could never be shown — and we'd still spawn its PTY, leaking an invisible
  // orphan. (Forks whose origin IS restored are re-linked in the second pass.)
  const restoredOriginalIds = new Set(userFiltered.map((s) => s.originalSessionId));
  // Pinned sessions first: the server starts restored launches a few at a time, in this order
  // (server/launchQueue.ts, Nov 25 2026). A card someone opens while it waits starts at once.
  const dedupedSessions = restoreLaunchOrder(userFiltered.filter(
    (s) => !isFloatingSnapshot(s) || !s.originSessionId || restoredOriginalIds.has(s.originSessionId),
  ));
  const droppedForks = userFiltered.length - dedupedSessions.length;
  if (droppedForks > 0) {
    console.info(`[workspace] Skipping ${droppedForks} floating popup(s) whose origin session is not in this restore`);
  }

  const total = dedupedSessions.length;
  let processedCount = 0;

  for (const sessionSnap of dedupedSessions) {
    callbacks.onProgress?.(processedCount, total, sessionSnap.title);
    const cfg = sessionSnap.sshConfig;
    if (!cfg) {
      failed++;
      failedTitles.push(
        sessionSnap.title || sessionSnap.originalSessionId || '(untitled)',
      );
      processedCount++;
      continue;
    }

    try {
      // When originalSessionId looks like a CLI session UUID (not a term-* placeholder
      // for a never-re-keyed fresh session), pass it as resumeSessionId so the server
      // rebuilds the launch command to `--resume '<UUID>'` instead of re-running the
      // raw sshConfig.command — which for forked sessions would re-fork from the
      // ancestor and lose all conversation done since the fork.
      // Also requires alphanumeric+dashes/underscores per the server-side regex.
      const originalId = sessionSnap.originalSessionId || '';
      const looksLikeRealSessionId = !!originalId
        && !originalId.startsWith('term-')
        && /^[a-zA-Z0-9_-]+$/.test(originalId);

      // RC-14 fix: term-* sessions carry raw user-entered commands that may
      // contain shell metacharacters (&&, |, >, etc.). The server's validateCommand
      // (sshManager.ts) rejects these. Route the command through startupCommand
      // (which has no metachar validation — it's written directly to the PTY shell)
      // and send command: '' so spawn doesn't auto-launch with the rejected command.
      // Claude UUID sessions keep their existing flow because the server rebuilds
      // their command via resumeSessionId.
      let payloadCommand = cfg.command || 'claude';
      let payloadStartupCommand = sessionSnap.startupCommand || undefined;
      const hasRawCommand = !!cfg.command && cfg.command.trim().length > 0;
      if (!looksLikeRealSessionId && hasRawCommand) {
        // Prefer existing snapshot startupCommand if set, else fall back to cfg.command.
        if (!payloadStartupCommand) {
          payloadStartupCommand = cfg.command;
        }
        payloadCommand = '';
      }

      // The previous screen (previous session's scrollback) goes in with the create call, so it is in
      // the ring before the card is announced and the first subscribe replays it. CLAIMS the buffer —
      // a claimed buffer is removed from the index so a same-title sibling in this workDir can never
      // be prefilled with these bytes.
      const savedOutput = savedOutputIndex.size > 0
        ? claimSavedOutput(
          savedOutputIndex,
          (sessionSnap.title || '') + '\0' + (cfg.workingDir || ''),
          sessionSnap.originalSessionId,
        )
        : undefined;

      const res = await fetch('/api/terminals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restoreBatch: true,
          prefillOutput: savedOutput || undefined,
          host: cfg.host || 'localhost',
          port: cfg.port || 22,
          username: cfg.username,
          authMethod: cfg.authMethod,
          privateKeyPath: cfg.privateKeyPath,
          workingDir: cfg.workingDir || '~',
          command: payloadCommand,
          sessionTitle: sessionSnap.title,
          enableOpsTerminal: sessionSnap.enableOpsTerminal || undefined,
          startupCommand: payloadStartupCommand,
          permissionMode: sessionSnap.permissionMode || undefined,
          // Re-apply the session's creation-time effort/model on resume so a
          // restored session comes back at the SAME effort it was using (not the
          // default). The server rebuilds the resume launch command with these.
          effortLevel: sessionSnap.effortLevel || undefined,
          autoConfirmTrust: sessionSnap.autoConfirmTrust === false || sessionSnap.sshConfig?.autoConfirmTrust === false ? false : undefined,
          remoteVisible: typeof sessionSnap.remoteVisible === 'boolean' ? sessionSnap.remoteVisible : undefined,
          model: sessionSnap.model || undefined,
          remark: sessionSnap.remark || undefined,
          originalSessionId: originalId || undefined,
          resumeSessionId: looksLikeRealSessionId ? originalId : undefined,
          // Include metadata in creation so the first WS broadcast has them.
          // Previously these were fire-and-forget PUTs that raced with auto-save.
          pinned: sessionSnap.pinned || undefined,
          pinOrder: sessionSnap.pinned ? sessionSnap.pinOrder : undefined,
          muted: sessionSnap.muted || undefined,
          handsOff: sessionSnap.handsOff === true ? true : undefined,
          hookLevel: sessionSnap.hookLevel === 'lite' ? 'lite' : undefined,
          alerted: sessionSnap.alerted || undefined,
          alertLevel: isAlertLevel(sessionSnap.alertLevel) ? sessionSnap.alertLevel : undefined,
          accentColor: sessionSnap.accentColor || undefined,
          characterModel: sessionSnap.characterModel || undefined,
          // Preserve fork status (kill-guard for the origin's PID) and floating
          // status (PiP, hidden from the sidebar) separately: clones restore
          // with isFork only and stay visible in the session lists.
          isFork: sessionSnap.isFork || undefined,
          isFloating: isFloatingSnapshot(sessionSnap) || undefined,
          originSessionId: sessionSnap.originSessionId || undefined,
          // A central comes back as the same central: the server mints it again under its saved id.
          central: sessionSnap.central || undefined,
        }),
      });
      const data = await res.json();
      if (data.ok && data.terminalId) {
        created++;

        // Track the old -> new ID mapping for room remapping
        if (sessionSnap.originalSessionId) {
          idRemap.set(sessionSnap.originalSessionId, data.terminalId);
        }

        // Queue the floating popup re-open for the second pass (after idRemap is
        // complete), so it re-links to the origin session's NEW id rather than
        // the stale snapshot id. Without this the PiP UI never reappears, or
        // worse, reappears pinned to a dead id and can never be shown.
        if (isFloatingSnapshot(sessionSnap) && sessionSnap.originSessionId) {
          pendingFloatReopens.push({
            terminalId: data.terminalId,
            label: sessionSnap.title || 'Floating',
            snapshotOriginId: sessionSnap.originSessionId,
          });
        }

        processedCount++;
        callbacks.onProgress?.(processedCount, total, sessionSnap.title);
        callbacks.onSessionCreated(data.terminalId, sessionSnap);

        // If the session was deduplicated to an existing session without an active
        // PTY (e.g. after a server restart), trigger a reconnect to establish a
        // fresh SSH connection under the existing session card.
        if (data.deduplicated && !data.hasTerminal) {
          fetch(`/api/sessions/${encodeURIComponent(data.terminalId)}/reconnect-terminal`, {
            method: 'POST',
          }).catch(() => {});
        }

        // Metadata (pinned, muted, handsOff, alerted, alertLevel, accentColor, characterModel) is now
        // included in the POST body above, so the first WS broadcast already has it.
        // No separate PUTs needed — eliminates the race with auto-save.

        // Restore project tabs to localStorage under the new session ID
        // This preserves customLabel, initialPath, initialIsFile, etc.
        if (sessionSnap.projectTabs) {
          try {
            localStorage.setItem(
              `agent-manager:project-tabs:session:${data.terminalId}`,
              JSON.stringify(sessionSnap.projectTabs),
            );
          } catch { /* ignore */ }
        }

        // Restore file tabs (open files within each project sub-tab)
        if (sessionSnap.fileTabs) {
          for (const [subTabId, fileTabData] of Object.entries(sessionSnap.fileTabs)) {
            try {
              localStorage.setItem(
                `agent-manager:file-tabs:${data.terminalId}:${subTabId}`,
                JSON.stringify(fileTabData),
              );
            } catch { /* ignore */ }
          }
        }

        // Restore queued prompts under the new session ID, preserving the
        // loop/schedule automation so an enabled loop keeps looping. Timing is
        // re-armed from now (a loop counts a fresh interval; a schedule keeps
        // its absolute runAt; once items sort first at 0). execState is NOT
        // restored — a chain can't safely resume into a freshly recreated
        // terminal, so the item comes back idle.
        if (sessionSnap.queueItems && sessionSnap.queueItems.length > 0) {
          const restoreNow = Date.now();
          const ids = keptItemIds(sessionSnap.queueItems, restoreNow);
          const restoredItems: QueueItem[] = sessionSnap.queueItems.map((item, idx) => {
            const type = item.type ?? 'once';
            const safeInterval =
              Number.isFinite(item.intervalMs) && (item.intervalMs as number) > 0
                ? (item.intervalMs as number)
                : 60_000;
            const nextFireAt =
              type === 'loop'
                ? restoreNow + safeInterval
                : type === 'schedule'
                  ? item.runAt ?? restoreNow + 60_000
                  : 0;
            return {
              id: ids[idx],
              sessionId: data.terminalId,
              text: item.text,
              position: item.position,
              createdAt: item.createdAt,
              images: item.images,
              type: item.type,
              intervalMs: item.intervalMs,
              runAt: item.runAt,
              beforeChain: item.beforeChain,
              afterChain: item.afterChain,
              excludeWindows: item.excludeWindows,
              firstFireOfDay: item.firstFireOfDay,
              disabled: item.disabled,
              totalFires: item.totalFires,
              nextFireAt,
              // One the agent didn't take waits for the person here too, and so does one the restart cut off.
              ...(item.send ? { send: cutOffMark(item.send, restoreNow) } : {}),
            };
          });
          useQueueStore.getState().setQueue(data.terminalId, restoredItems);
        }

        // Restore the per-session automation (paused / quiet-hours / auto-send)
        // under the new terminal id BEFORE any loop re-arms, so a paused or
        // silenced session stays suppressed. migrateSession later carries this
        // forward when the CLI re-keys term-* → hookSessionId.
        if (sessionSnap.automation) {
          useQueueStore.getState().restoreAutomation(data.terminalId, sessionSnap.automation);
        }

        // A card deduplicated onto an existing one spawned nothing, so the create call's prefill
        // did not apply: give its terminal the saved screen the old way.
        if (savedOutput && data.deduplicated) {
          fetch(`/api/terminals/${encodeURIComponent(data.terminalId)}/prefill-output`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: savedOutput }),
          }).catch(() => {});
        }
      } else {
        failed++;
        failedTitles.push(
          sessionSnap.title || sessionSnap.originalSessionId || '(untitled)',
        );
        processedCount++;
        callbacks.onProgress?.(processedCount, total, sessionSnap.title);
      }
    } catch {
      failed++;
      failedTitles.push(
        sessionSnap.title || sessionSnap.originalSessionId || '(untitled)',
      );
      processedCount++;
      callbacks.onProgress?.(processedCount, total, sessionSnap.title);
    }
  }

  // Add dropped (deduplicated) session IDs to idRemap, pointing them to the canonical
  // session's new terminal ID. This ensures rooms that referenced a dropped duplicate
  // session are still remapped correctly.
  for (const [droppedId, canonicalId] of canonicalMap) {
    const newId = idRemap.get(canonicalId);
    if (newId) idRemap.set(droppedId, newId);
  }

  // Second pass: re-open floating popups now that idRemap is complete, mapping
  // each to its origin session's NEW id. Skip any whose origin wasn't actually
  // created (e.g. it failed to launch) so we never pin a popup to a dead id.
  for (const pf of pendingFloatReopens) {
    const newOriginId = idRemap.get(pf.snapshotOriginId);
    if (newOriginId) {
      useFloatingSessionsStore.getState().open({
        terminalId: pf.terminalId,
        label: pf.label,
        originSessionId: newOriginId,
      });
    } else {
      console.info(`[workspace] Float "${pf.label}" not re-linked — origin session not restored`);
    }
  }

  // Restore rooms with remapped session IDs.
  // Snapshot rooms are the authoritative source — they contain originalSessionId
  // values that should be in idRemap. After clearAllSessions, all old IDs are
  // invalid, so we ONLY keep IDs that successfully remapped (no ?? id fallback).
  // Merge in localStorage-only rooms (rooms not in the snapshot) but also filter
  // their sessionIds through idRemap to drop stale references from previous runs.
  // eslint-disable-next-line no-console
  console.info(`[workspace] Room remap: idRemap has ${idRemap.size} entries, snapshot has ${(snapshot.rooms ?? []).length} rooms`);
  try {
    let baseRooms: Room[] = snapshot.rooms ?? [];

    // Merge localStorage rooms that aren't in the snapshot (by room ID)
    try {
      const raw = localStorage.getItem('session-rooms');
      if (raw) {
        const parsed = JSON.parse(raw) as Room[];
        if (Array.isArray(parsed)) {
          const snapshotRoomIds = new Set(baseRooms.map((r) => r.id));
          const extraRooms = parsed.filter((r) => !snapshotRoomIds.has(r.id));
          if (extraRooms.length > 0) {
            baseRooms = [...baseRooms, ...extraRooms];
          }
        }
      }
    } catch { /* ignore parse errors */ }

    // Build set of all valid new session IDs for filtering
    const validNewIds = new Set(idRemap.values());

    const remappedRooms = baseRooms.map((r) => {
      const mapped = r.sessionIds
        .map((id) => idRemap.get(id))
        .filter((id): id is string => id != null && validNewIds.has(id));
      // eslint-disable-next-line no-console
      if (r.sessionIds.length > 0 && mapped.length === 0) {
        console.warn(`[workspace] Room "${r.name}" lost all ${r.sessionIds.length} sessions during remap. Original IDs:`, r.sessionIds);
      }
      return {
        ...r,
        sessionIds: [...new Set(mapped)],
      };
    });

    // RC-12 fix: gather session IDs that successfully created (in idRemap.values())
    // but ended up in NO room after remap. These would otherwise become invisible
    // in the sidebar. Place them all into a synthesized "Ungrouped" room (or
    // append to an existing one). We deliberately do NOT match orphans by name —
    // that would be heuristic and risky. Just bucket them all into "Ungrouped".
    const referenced = new Set<string>();
    for (const r of remappedRooms) {
      for (const id of r.sessionIds) referenced.add(id);
    }
    const orphanIds: string[] = [];
    for (const newId of idRemap.values()) {
      if (!referenced.has(newId) && !orphanIds.includes(newId)) {
        orphanIds.push(newId);
      }
    }
    if (orphanIds.length > 0) {
      const existingUngrouped = remappedRooms.find((r) => r.name === 'Ungrouped');
      if (existingUngrouped) {
        const merged = new Set<string>(existingUngrouped.sessionIds);
        for (const id of orphanIds) merged.add(id);
        existingUngrouped.sessionIds = [...merged];
      } else {
        const usedIndices = new Set(
          remappedRooms.map((r) => r.roomIndex).filter((ri): ri is number => ri != null),
        );
        let nextIndex = 0;
        while (usedIndices.has(nextIndex)) nextIndex++;
        remappedRooms.push({
          id: 'room-orphan-' + Date.now(),
          name: 'Ungrouped',
          sessionIds: [...orphanIds],
          collapsed: false,
          createdAt: Date.now(),
          roomIndex: nextIndex,
        });
      }
      console.info(`[workspace] Bucketed ${orphanIds.length} orphan session(s) into "Ungrouped" room`);
    }

    localStorage.setItem('session-rooms', JSON.stringify(remappedRooms));
    // eslint-disable-next-line no-console
    console.info(`[workspace] Saved ${remappedRooms.length} rooms to localStorage. Sessions per room:`,
      remappedRooms.map((r) => `${r.name}(${r.sessionIds.length})`).join(', '));

    // Load remapped rooms into Zustand so subsequent mutations work correctly.
    useRoomStore.getState().loadFromStorage();

    // Reconcile re-keyed sessions.
    // During import, Claude CLIs start in SSH terminals and send SessionStart hooks.
    // The hook system re-keys sessions: terminalId → hookSessionId.  The WebSocket
    // handler calls migrateSession(terminalId, hookSessionId), but if rooms haven't
    // been remapped yet (still have originalSnapshotIds), the migration finds nothing.
    // After room remapping, rooms reference terminalIds, but the Zustand session store
    // already has hookSessionIds.  Fix the mismatch by migrating any stale terminalIds
    // to the session's current sessionId.
    const currentSessions = useSessionStore.getState().sessions;
    let reconciled = 0;
    for (const session of currentSessions.values()) {
      if (!session.terminalId) continue;
      if (session.sessionId === session.terminalId) continue;
      // Session was re-keyed: sessionId ≠ terminalId
      const roomStore = useRoomStore.getState();
      const alreadyInRoom = roomStore.rooms.some((r) => r.sessionIds.includes(session.sessionId));
      if (!alreadyInRoom) {
        const roomWithTermId = roomStore.rooms.find((r) => r.sessionIds.includes(session.terminalId!));
        if (roomWithTermId) {
          roomStore.migrateSession(session.terminalId!, session.sessionId);
          reconciled++;
        }
      }
    }
    if (reconciled > 0) {
      // eslint-disable-next-line no-console
      console.info(`[workspace] Reconciled ${reconciled} re-keyed session(s) in rooms`);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[workspace] Room remap failed:', err);
  }

  callbacks.onComplete(created, failed);
  // Hold the import flag for a brief settle window so any in-flight Zustand
  // updates (e.g. WS broadcasts mid-creation) finish before auto-save resumes.
  setTimeout(() => { _importInProgress = false; }, POST_IMPORT_QUIET_MS);
  return { created, failed, failedTitles };
}

// ---------------------------------------------------------------------------
// Auto-save — periodically save workspace snapshot to server config
// ---------------------------------------------------------------------------

let _autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let _automationSaveTimer: ReturnType<typeof setTimeout> | null = null;
let _importInProgress = false;
// Block auto-save until the workspace auto-load decides what to do.
// Default true so the first auto-save can never overwrite the snapshot file
// before the user has had a chance to resolve the Restore dialog. Cleared by
// useWorkspaceAutoLoad once it has either skipped restore or completed import.
let _restorePending = true;
const AUTO_SAVE_DEBOUNCE_MS = 5_000;
/** A queue switch (Auto-send, pause, ...) is one click; it is saved sooner than a session change. */
const AUTOMATION_SAVE_DEBOUNCE_MS = 1_000;
const POST_IMPORT_QUIET_MS = 3_000;

export function isImportInProgress(): boolean {
  return _importInProgress;
}

/** Set by useWorkspaceAutoLoad: blocks auto-save until restore is resolved.
 *  Mirrored into uiStore (`workspaceRestorePending`) for the LIVE page, which
 *  must not say "No agent sessions yet" before this is decided. */
export function setRestorePending(v: boolean): void {
  _restorePending = v;
  useUiStore.setState({ workspaceRestorePending: v });
}

export function isRestorePending(): boolean {
  return _restorePending;
}

/** Test-only: reset module state between tests to avoid cross-test pollution. */
export function _resetAutoSaveStateForTests(): void {
  if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
  _autoSaveTimer = null;
  if (_automationSaveTimer) clearTimeout(_automationSaveTimer);
  _automationSaveTimer = null;
  _importInProgress = false;
  _restorePending = true;
  useUiStore.setState({ workspaceRestorePending: true });
}

/**
 * The guarded save both timers run. Every rule here applies to every caller, so
 * a new trigger cannot forget one.
 */
async function saveSnapshotNow(
  getSessions: () => Map<string, Session>,
  getRooms: () => Room[],
): Promise<void> {
  // Never auto-save while a snapshot import is in flight — Zustand transiently
  // mixes the dying old sessions with the freshly-created ones, and persisting
  // that mid-state silently corrupts the saved snapshot with duplicates.
  if (_importInProgress) return;
  try {
    const sessions = getSessions();
    const rooms = getRooms();
    const snapshot = buildSnapshot(sessions, rooms);
    // Never overwrite a good snapshot with an empty one. buildSnapshot drops
    // non-SSH, archived, and ENDED sessions — so a set that is all-ended (e.g.
    // after a restart, where the client re-registers its IndexedDB sessions as
    // ENDED before reconnecting to live PTYs) reduces to zero here. The old
    // guard only checked sshConfig presence, so it persisted that empty snapshot
    // and silently wiped the saved workspace, breaking restart-to-resume.
    if (snapshot.sessions.length === 0) return;
    // Only ONE device may persist the shared snapshot. It carries the ROOM
    // LAYOUT, which lives in each client's own localStorage — so a phone that
    // has never seen the desktop's rooms would overwrite them with an empty
    // set, and the guard above would not catch it (the session list is fully
    // populated from the WS snapshot; only the rooms are wrong). The server
    // rejects a non-writer with 409 regardless; skipping here avoids the
    // pointless request every few seconds.
    if (!canWriteWorkspace()) return;
    await saveToConfig(snapshot);
  } catch {
    // Silent failure — auto-save is best-effort
  }
}

/**
 * Schedule a debounced auto-save of the workspace snapshot to the server.
 * Call this whenever sessions or rooms change. Multiple rapid calls are
 * coalesced into a single save after the debounce period.
 *
 * It is a TRAILING debounce: while sessions keep updating faster than
 * `AUTO_SAVE_DEBOUNCE_MS` it never fires. A change that is not itself a session
 * update must not depend on it — see `scheduleAutomationSave`.
 */
export function scheduleAutoSave(
  getSessions: () => Map<string, Session>,
  getRooms: () => Room[],
): void {
  // Short-circuit before touching the timer when restore is still pending —
  // the callback would be a guaranteed no-op, so avoid the clearTimeout/setTimeout churn.
  if (_restorePending) return;
  if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(() => {
    _autoSaveTimer = null;
    void saveSnapshotNow(getSessions, getRooms);
  }, AUTO_SAVE_DEBOUNCE_MS);
}

/**
 * Save the snapshot soon after a per-session queue switch (Auto-send, pause,
 * auto-enter, ...) changed. A restart gives every session a NEW id, so the
 * Dexie and server queue rows keyed by the old id are unreachable and the
 * snapshot's `automation` is the only thing the restore can read. A toggle
 * changes neither `sessions` nor `rooms`, so without this the snapshot predated
 * it and the session came back with the default (Auto-send ON) after a hard
 * exit. Its own timer, not `scheduleAutoSave`'s: that one is reset by every
 * session update, so a toggle on a busy board would wait for a lull.
 */
export function scheduleAutomationSave(
  getSessions: () => Map<string, Session>,
  getRooms: () => Room[],
): void {
  if (_restorePending) return;
  if (_automationSaveTimer) clearTimeout(_automationSaveTimer);
  _automationSaveTimer = setTimeout(() => {
    _automationSaveTimer = null;
    void saveSnapshotNow(getSessions, getRooms);
  }, AUTOMATION_SAVE_DEBOUNCE_MS);
}

export function cancelAutoSave(): void {
  if (_autoSaveTimer) {
    clearTimeout(_autoSaveTimer);
    _autoSaveTimer = null;
  }
  if (_automationSaveTimer) {
    clearTimeout(_automationSaveTimer);
    _automationSaveTimer = null;
  }
}

/**
 * Immediately flush a workspace save (no debounce).
 * Used when the app is about to close and we need to save right now.
 */
export async function flushSave(
  getSessions: () => Map<string, Session>,
  getRooms: () => Room[],
): Promise<void> {
  cancelAutoSave();
  // Honour the same restore-pending guard as scheduleAutoSave: if the Restore
  // dialog has not been resolved yet, the in-memory list is partial and writing
  // it would permanently drop unrestored sessions.
  if (_restorePending) return;
  const sessions = getSessions();
  const rooms = getRooms();
  const snapshot = buildSnapshot(sessions, rooms);
  // Same guard as scheduleAutoSave: never flush an empty snapshot over a good one
  // (all-ended/archived/non-SSH sessions reduce to zero exportable sessions).
  if (snapshot.sessions.length === 0) return;
  // ...and the same single-writer guard. A closing phone would otherwise POST
  // its own (localStorage-derived, likely empty) room layout over the desktop's
  // on the way out. The server 409s a non-writer regardless, so this only
  // prevents a pointless request — but the two save paths must agree, or the
  // rule looks conditional on which one happened to run.
  if (!canWriteWorkspace()) return;
  await saveToConfig(snapshot);
}
