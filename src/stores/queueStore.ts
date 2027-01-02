import { keptItemIds } from '@/lib/queueItemIds';
import { create } from 'zustand';
import { db } from '@/lib/db';
import type { DbQueueAutomation } from '@/lib/db';
import { getWindowOriginId } from '@/lib/deviceIdentity';
import { showToast } from '@/components/ui/ToastContainer';
import { joinQueues } from '@/lib/queueJoin';
import { freshItemId, hasLateEdit, mergeAutomation, mergeQueueItems, sameValue, withLateEdit, withMark } from '@/lib/queueMerge';
import { unmergeableReason } from '@/lib/queueMergeDraft';
import { cutOffMark, isSending } from '@/lib/queueStep';
import { DEFAULT_MAX_RETRIES } from '@/lib/resumeWatchdog';
import { isAsked } from '@/stores/queueAskStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import type { ChainExecState, ChainStep, ExcludeWindow, QueueImageAttachment, QueueItem, QueueItemSend, QueueItemType } from '@/types/queue';

export type {
  ChainExecState,
  ChainStep,
  ExcludeWindow,
  QueueImageAttachment,
  QueueItem,
  QueueItemSend,
  QueueItemType,
} from '@/types/queue';

/**
 * Per-session automation controls. Persisted to IndexedDB so that a closed
 * AASC reopens with the user's pause / idle-guard / quiet-hours selections
 * intact (previously these were in-memory only and silently reset on reload).
 *
 * `loopExcludeWindows` are session-level "quiet hours" that apply to ALL
 * loop items in the session. Per-item windows on QueueItem.excludeWindows
 * are OR'd with these — the scheduler refuses to start a new loop cycle
 * whenever NOW falls in EITHER list.
 */
export interface QueueAutomationConfig {
  paused: boolean;
  /** Per-session "auto-send a queued prompt when this session is free"
   *  toggle (the ➤ paper-plane icon). Defaults to true. Scoped to ONE session —
   *  toggling it on session A never affects session B. Both every `QueueTab`
   *  instance for this session AND the scheduler (`queueRunner.ts`) read this one
   *  value, so the visible toggle and the actual firing can never disagree. */
  autoSend: boolean;
  /** Per-session "append a real Enter keystroke (\r) when sending" toggle (the
   *  ↵ icon). Defaults to true. Controls HOW a prompt is delivered (auto-send
   *  governs WHEN). Scoped to ONE session, same as `autoSend`. Independent of
   *  `autoSend` in both directions — toggling one never changes the other
   *  (see `setAutoEnter`'s comment for why that's deliberate). */
  autoEnter: boolean;
  /** When true, schedule/loop items only fire while the session is free (waiting or idle). */
  idleGuard: boolean;
  /**
   * When true, the scheduler also skips firing while `session.status === 'prompting'`
   * — the brief window after UserPromptSubmit where the CLI has accepted a
   * prompt but tools haven't started. Defaults to true so a user with
   * idle-guard OFF (loops fire mid-tool) doesn't accidentally clobber the
   * prompt they just submitted. Independent of `idleGuard`.
   */
  skipWhenPrompting: boolean;
  /**
   * Auto-resume watchdog: when the terminal prints a transient-failure banner
   * (API 5xx / rate limit / connection error) and the turn dies, send a
   * continuation prompt instead of leaving the session parked. Defaults to
   * true — the whole point is unattended recovery, and a watchdog that is off
   * by default is off at 3am when the 529 actually lands. Bounded by
   * `resumeMaxRetries` over a 30-minute rolling window; see
   * `src/lib/resumeWatchdog.ts`.
   */
  autoResume: boolean;
  /** Resume prompts allowed per rolling 30-minute window. Defaults to 3. */
  resumeMaxRetries: number;
  /** Prompt sent on resume. Empty string falls back to DEFAULT_RESUME_PROMPT. */
  resumePrompt: string;
  /** Session-level time-of-day pause windows applied to all loops in the session. */
  loopExcludeWindows?: ExcludeWindow[];
}

/**
 * The compose row's in-progress, not-yet-added item for ONE session.
 *
 * Mirrors exactly what the compose form needs to reconstruct a `QueueItem` on
 * ADD (see `handleAdd` in `QueueTab.tsx`) — text, attached images, the
 * once/loop/schedule type pill, and the loop/schedule detail fields.
 */
export interface QueueComposeDraft {
  text: string;
  images: QueueImageAttachment[];
  /** Which type pill (Once/Loop/Schedule) is selected for the NEXT item. */
  type: QueueItemType;
  /** Loop interval magnitude, paired with `intervalUnit`. */
  intervalValue: number;
  intervalUnit: 'sec' | 'min' | 'hour';
  /** Schedule one-shot run-at, as a `<input type="datetime-local">` string. */
  runAt: string;
}

/** One item's mark set or taken off by the Mac (`queue_item`, server/queueItemSend.ts). */
export interface QueueItemMark {
  sessionId: string;
  itemId: number;
  send: QueueItemSend | null;
  /** The version the queue has with this change, and the one it had before it. */
  updatedAt: number;
  prevUpdatedAt: number;
}

/**
 * Does the Mac hold this window's list? It sends an item from its own copy, so what asks it to send
 * (`askMacToSend`) looks here first.
 *   held         yes, as this version
 *   too-large    it won't: the photos in it are over what one queue may save
 *   unreachable  it couldn't be asked, or doesn't know the session
 */
export type QueueOnServer = { state: 'held'; version: number } | { state: 'too-large' } | { state: 'unreachable' };

interface QueueState {
  queues: Map<string, QueueItem[]>;
  /** Per-session pause + idle-guard + auto-send/auto-enter. Defaults to
   *  { paused:false, autoSend:true, autoEnter:true, idleGuard:true }. */
  automation: Map<string, QueueAutomationConfig>;
  /** Per-session compose-row draft — the item the user is currently building
   *  but has not yet clicked ADD on. Session-scoped for the same reason
   *  `automation` is: `QueueTab` mounts TWICE simultaneously for the same
   *  session (the always-on strip in DetailPanel + the dedicated Queue tab),
   *  and this Map is what lets both mounts show the SAME in-progress draft
   *  rather than two independent, silently-diverging ones. See
   *  `DEFAULT_COMPOSE_DRAFT` and `setComposeDraft`. In-memory only —
   *  deliberately NOT persisted to IndexedDB, unlike `automation`: this is
   *  about not leaking a draft between sessions while the app is open, not
   *  about surviving a restart. */
  composeDrafts: Map<string, QueueComposeDraft>;

  add: (sessionId: string, item: QueueItem) => void;
  remove: (sessionId: string, itemId: number) => void;
  reorder: (sessionId: string, orderedIds: number[]) => void;
  /** Move items to the end of another session's queue, and say which went: one being sent stays where it is. */
  moveToSession: (itemIds: number[], fromSessionId: string, toSessionId: string) => number[];
  /** Replace the items `itemIds` with one item built from `merged` (a Once item unless the editor chose
   *  otherwise), at the first one's place (queueMergeDraft.ts). One write, so no device sees the merge half done. */
  /**
   * Swaps `itemIds` for one merged item; false when nothing changed. With `sources` (the items the draft was built
   * from) it also refuses when any of them is gone, edited, or started sending since (Dec 14 2026).
   */
  mergeItems: (
    sessionId: string,
    itemIds: number[],
    merged: Partial<QueueItem> & Pick<QueueItem, 'text'>,
    sources?: readonly QueueItem[],
  ) => boolean;
  setQueue: (sessionId: string, items: QueueItem[]) => void;
  /** A restored workspace puts a session's queue on its new card. The copies under the ids it had go, here and on the
   *  Mac: left there, one would join in when the agent takes that id up again, with what left the queue meanwhile. */
  restoreQueue: (sessionId: string, items: QueueItem[], from: readonly string[]) => void;
  /** Apply a partial patch to a single queue item. New words, or ⚡, take a "not taken" off it (it goes again); the
   *  words of an item the Mac is typing stay as they are. */
  updateItem: (sessionId: string, itemId: number, patch: Partial<QueueItem>) => void;

  /** Get (or initialize) the automation config for a session. */
  getAutomation: (sessionId: string) => QueueAutomationConfig;
  setPaused: (sessionId: string, paused: boolean) => void;
  /** Per-session auto-send toggle (the ➤ icon). */
  setAutoSend: (sessionId: string, autoSend: boolean) => void;
  /** Per-session auto-enter toggle (the ↵ icon). */
  setAutoEnter: (sessionId: string, autoEnter: boolean) => void;
  setIdleGuard: (sessionId: string, idleGuard: boolean) => void;
  setSkipWhenPrompting: (sessionId: string, value: boolean) => void;
  /** Per-session auto-resume watchdog toggle. */
  setAutoResume: (sessionId: string, autoResume: boolean) => void;
  /** Resume attempts allowed per rolling window (clamped to 1..10). */
  setResumeMaxRetries: (sessionId: string, retries: number) => void;
  /** Custom resume prompt; empty string restores the default wording. */
  setResumePrompt: (sessionId: string, prompt: string) => void;
  /** Replace the session-level loop exclude windows (quiet hours). */
  setLoopExcludeWindows: (sessionId: string, windows: ExcludeWindow[]) => void;
  /** Replace the entire automation config for a session. */
  setAutomation: (sessionId: string, config: QueueAutomationConfig) => void;
  /** Workspace restore: re-attach the snapshot's paused/quiet-hours/auto-send state
   *  under the freshly-created terminal id. Like `setAutomation`, but remembers the
   *  value it installed so `migrateSession` can tell it from one the user changed
   *  afterwards. */
  restoreAutomation: (sessionId: string, config: QueueAutomationConfig) => void;

  /** Get (or initialize) the compose draft for a session. */
  getComposeDraft: (sessionId: string) => QueueComposeDraft;
  /** Apply a partial patch to a session's compose draft — e.g.
   *  `setComposeDraft(id, { text })` on every keystroke, or
   *  `setComposeDraft(id, { text: '', images: [], runAt: '' })` after a
   *  successful ADD (only those fields reset — `type`/`intervalValue`/
   *  `intervalUnit` deliberately persist so a batch of loop items doesn't
   *  need re-picking Loop + the interval on every add). */
  setComposeDraft: (sessionId: string, patch: Partial<QueueComposeDraft>) => void;

  /** Re-key queue items (and automation config) when a session is replaced
   *  (e.g., claude --resume). The new id can have a queue already: they are joined, as the Mac does with its copies
   *  (queueJoin.ts). */
  migrateSession: (oldSessionId: string, newSessionId: string) => void;

  /** Load all queues from IndexedDB. Call once on app mount. */
  loadFromDb: () => Promise<void>;

  /**
   * Pull every session's queue from the SERVER and reconcile with what this
   * device loaded from its own IndexedDB. Call once on mount, after
   * `loadFromDb`. Makes the desktop app and a phone on the LAN show the same
   * queue for a session — before this, each browser's IndexedDB was an
   * entirely private copy that never synced.
   *
   * By default it also SEEDS: a session this window has that the server has no
   * record of is pushed up, so the first device to run the shared-queue build does
   * not appear to lose its queue. A window that only joins an app which is already
   * running (the queue float) passes `{ seed: false }`: its IndexedDB copy is the
   * older of the two, and a record the server no longer has was deleted on purpose
   * (`DELETE /db/sessions/:id`) — seeding would bring it back as a zombie queue.
   */
  syncFromServer: (opts?: { seed?: boolean }) => Promise<void>;

  /**
   * Apply a queue pushed by ANOTHER device or ANOTHER WINDOW of this device (the
   * `queue_update` WS message). A no-op only for this window's own echo.
   *
   * Replaces this window's list with the incoming one — except while this window
   * has edits the server has not seen yet (a push waiting out its debounce, still on
   * the wire, or failed). Then it three-way merges instead (`mergeQueueItems`) and
   * pushes the result, so a removal or an add made here is neither undone nor lost.
   * See `queueMerge.ts`.
   */
  applyRemoteQueue: (
    sessionId: string,
    items: QueueItem[],
    automation: QueueAutomationConfig | null,
    originClientId: string | null,
    /** The version the server stored this list as (`updatedAt`), when the message carried one. */
    updatedAt?: number | null,
  ) => void;

  /** Apply one item's mark (the `queue_item` WS message, or the answer to a send). A window that missed something in
   *  between reads the whole queue again. */
  applyRemoteItem: (mark: QueueItemMark) => void;

  /** Read one session's queue from the server. `none`: it holds no record. */
  pullQueue: (sessionId: string) => Promise<'held' | 'none' | 'unreachable'>;

  /** Save what this window has changed and not saved yet, without waiting out the debounce, and say whether the Mac
   *  holds the list now. */
  saveNow: (sessionId: string) => Promise<QueueOnServer>;
}

/**
 * The automation a workspace restore installed on a placeholder card, by the exact
 * object it installed. Every switch is changed by replacing the entry with a new
 * object, so an entry that is still this object has not been touched since the
 * restore. `migrateSession` reads it to tell the restore's value from the user's.
 */
const _restoredAutomation = new Map<string, QueueAutomationConfig>();

/** Stable reference for "no automation config set" — exported so component
 *  selectors can fall back to it without minting a fresh object every render
 *  (which would break zustand's strict-equality bail-out and cause an
 *  infinite re-render loop). */
export const DEFAULT_AUTOMATION: QueueAutomationConfig = Object.freeze({
  paused: false,
  autoSend: true,
  autoEnter: true,
  idleGuard: true,
  skipWhenPrompting: true,
  autoResume: true,
  resumeMaxRetries: DEFAULT_MAX_RETRIES,
  resumePrompt: '',
}) as QueueAutomationConfig;

/** Stable reference for "no compose draft yet" — same reasoning as
 *  `DEFAULT_AUTOMATION`: selectors fall back to it so a session with no
 *  draft returns a stable object identity rather than minting a fresh one
 *  every render (which would break Zustand's equality check and re-render
 *  in a loop). Values match what the old per-component `useState` calls
 *  initialized to. */
export const DEFAULT_COMPOSE_DRAFT: QueueComposeDraft = Object.freeze({
  text: '',
  images: [],
  type: 'once',
  intervalValue: 10,
  intervalUnit: 'min',
  runAt: '',
}) as QueueComposeDraft;

/**
 * Maps a persisted `DbQueueAutomation` row to the in-memory config shape.
 *
 * Extracted as a pure function (no Dexie, no store access) specifically so
 * the independence of `autoSend`/`autoEnter` on restore is directly
 * unit-testable — IndexedDB isn't available in this test environment, so
 * `loadFromDb` itself has no practical unit-test path, but the row-mapping
 * logic it delegates to here does.
 *
 * Each 0/1 column is read independently — NOT coupled to the other (Aug
 * 2026; see `setAutoEnter`'s comment for why). An earlier version force-set
 * `autoSend: true` whenever `autoEnter` was true, which silently reverted a
 * user's explicit "Auto-send off" choice on every reload — worse than the
 * no-op it was trying to prevent, since a live toggle at least shows a toast.
 *
 * `=== undefined` (not falsy) is what distinguishes "column absent" from
 * "explicit 0": absence means the row was saved before that field existed as
 * a separate per-session column, so it defaults to the prior default-ON
 * behavior; an explicit `0` is a real, meaningful OFF and must survive a
 * reload unchanged.
 */
export function automationConfigFromRow(row: DbQueueAutomation): QueueAutomationConfig {
  let windows: ExcludeWindow[] | undefined;
  if (row.loopExcludeWindows) {
    try { windows = JSON.parse(row.loopExcludeWindows) as ExcludeWindow[]; }
    catch { /* tolerate malformed JSON — fall back to default */ }
  }
  return {
    paused: row.paused === 1,
    autoSend: row.autoSend === undefined ? true : row.autoSend !== 0,
    autoEnter: row.autoEnter === undefined ? true : row.autoEnter !== 0,
    idleGuard: row.idleGuard !== 0, // default true if missing/null
    // Default true when the column is absent on older rows so an
    // upgrade-then-reload preserves the safe behavior.
    skipWhenPrompting: row.skipWhenPrompting === undefined
      ? true
      : row.skipWhenPrompting !== 0,
    // Absent on rows written before the watchdog existed → the default
    // (ON), matching what a fresh session gets.
    autoResume: row.autoResume === undefined ? true : row.autoResume !== 0,
    resumeMaxRetries: row.resumeMaxRetries === undefined
      ? DEFAULT_MAX_RETRIES
      : Math.min(10, Math.max(1, row.resumeMaxRetries)),
    resumePrompt: row.resumePrompt ?? '',
    loopExcludeWindows: windows && windows.length > 0 ? windows : undefined,
  };
}

/**
 * Session IDs currently being loaded from IndexedDB.
 * When setQueue is called during a load, we skip the persist
 * subscription to avoid a delete+re-insert cycle that generates
 * new auto-increment IDs and causes duplicates on reload.
 */
const _skipPersist = new Set<string>();

/** Shape returned by `GET /api/queues` and carried on `queue_update`. */
interface ServerQueueRecord {
  sessionId: string;
  items: unknown[];
  automation: unknown | null;
  updatedAt: number;
}

/**
 * The lists and automation configs this window installed FROM the server, by
 * identity. The mirror image of `_skipPersist`, needed for the same reason: applying
 * a remote update changes the store, which would push it straight back, which would
 * broadcast it again. The persist subscription recognises exactly these objects and
 * skips the push for them.
 *
 * This used to be a per-session flag cleared by a zero-delay timer, which also
 * swallowed any REAL local edit that ran before the timer did (the scheduler removing
 * a sent item right after a remote update, say): the edit reached IndexedDB but never
 * the server or the other windows. Identity cannot do that — every local mutation
 * builds a new array, so only the installed one ever matches.
 */
const _installedByRemote = new Map<string, QueueItem[]>();
const _installedAutomationByRemote = new Map<string, QueueAutomationConfig>();

/**
 * Per session, the last list this window knows the server to hold: what it loaded
 * from IndexedDB, what the server last sent it, or what it last pushed successfully.
 * It is the "base" of the three-way merge in `applyRemoteQueue` — the only way to tell
 * an item this window removed from one it never had.
 */
const _syncedBase = new Map<string, QueueItem[]>();

/**
 * Per session, the automation this window knows the server to hold: what the server
 * last sent it, or what it last pushed successfully. The base of the key-by-key merge
 * of the switches in `applyRemoteQueue` (see there): a switch that differs from it is
 * one this window changed.
 */
const _syncedAutomation = new Map<string, QueueAutomationConfig>();

/**
 * Per session, the version (`updatedAt`) of the newest list this window has heard the server
 * hold: from a pull, a broadcast or its own save's answer. Each save names it as its base
 * (`baseUpdatedAt`), and the server refuses one whose base is no longer the stored version — a
 * window that missed an update would otherwise put back an item another window's queue already
 * sent, to be sent again (Nov 7 2026). Unknown until heard: the save then names `NEVER_HEARD`.
 */
const _syncedVersion = new Map<string, number>();

/**
 * The version a save names when this window was never told what the Mac holds for the session. It is no queue's, so one
 * the Mac has refuses the save and is joined: a prompt queued from a phone, on a session shared a moment ago, took the
 * place of the whole queue (Dec 24 2026).
 */
const NEVER_HEARD = 0;

/** Versions only move forward: an answer that arrives late must not move one back. */
function noteVersion(sessionId: string, updatedAt: unknown): void {
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0) return;
  if (updatedAt > (_syncedVersion.get(sessionId) ?? 0)) _syncedVersion.set(sessionId, updatedAt);
}

/**
 * Per session, refusals in a row. A refusal is merged and saved again; this bounds that loop
 * when another writer keeps moving the list on (`MAX_STALE_RETRIES`). Past it the window keeps
 * its own list and stays unsynced. A save that is not such a retry (the person's next edit)
 * starts a fresh count, so that edit is refused, merged and saved again; a pull or broadcast
 * merges too.
 */
const _staleStreak = new Map<string, number>();
const MAX_STALE_RETRIES = 3;

/** Sessions whose next save is the merged retry of a refused one: it keeps the refusal count. */
const _mergedRetry = new Set<string>();

/**
 * Per session, how many remote lists this window has applied. A push that finished
 * after one was applied says nothing about what the server holds now, so it must not
 * overwrite the base the newer list set.
 */
const _remoteEpoch = new Map<string, number>();

interface PendingPush {
  timer: ReturnType<typeof setTimeout>;
  items: QueueItem[];
  automation: QueueAutomationConfig | null;
}

/**
 * Pushes waiting out their debounce, with what each will send. Coalesces rapid
 * changes (drag-reorder fires per frame) into one PUT, and is what `pagehide` flushes
 * and what tells `applyRemoteQueue` that this window holds edits the server has not seen.
 */
const _pending = new Map<string, PendingPush>();
const PUSH_DEBOUNCE_MS = 400;
/** When a save that got no answer is tried again. */
const PUSH_RETRY_MS = 5_000;
const PUSH_RETRY_MAX_MS = 60_000;
/** The wait before the next one: longer each time nobody answers. */
let _retryMs = PUSH_RETRY_MS;

/**
 * Per session, how many PUTs are on the wire: sent, not answered. A push counts as
 * unseen by the server until its PUT comes back, not only while it waits out its
 * debounce — a list another writer built before that PUT landed (a central's queue
 * tool, say) knows nothing of what it carries.
 */
const _inFlight = new Map<string, number>();

/**
 * Sessions whose last push failed or was refused (a queue over the server's 8 MB cap,
 * say), until a push succeeds. The server then holds an older list than this window,
 * so a remote list built from it must be merged in, not installed over this one.
 */
const _unsynced = new Set<string>();

/** Per session, the newest push sent: only its answer may mark the session unsynced or clear it. */
const _newestPush = new Map<string, number>();
let _pushCount = 0;

/**
 * How one save ended. `stale`: refused as built on an older list; what the server holds is merged in and waits to be
 * saved. `too-large`: over the server's cap, so the same list is refused every time. `lost`: anything else.
 */
type PushEnd = 'saved' | 'stale' | 'too-large' | 'lost';

/** Per session, how its newest push ends, for `saveNow` to wait on. */
const _newestAnswer = new Map<string, Promise<PushEnd>>();

/** Per session, the list the server refused as too large: only another list is worth sending again. */
const _tooLarge = new Map<string, QueueItem[]>();

/** Per restored card, the ids whose copies on the Mac its queue takes the place of, until a save said so (`restoreQueue`). */
const _replaces = new Map<string, readonly string[]>();

/** Does this window hold edits the server may not have: a push waiting, on the wire, or failed? */
function hasUnsentEdits(sessionId: string): boolean {
  return _pending.has(sessionId) || _inFlight.has(sessionId) || _unsynced.has(sessionId);
}

/**
 * Drop every per-session record of a session this window no longer holds anything for: no list, no switches, no push
 * waiting or on the wire. Without it the maps only grew, and a failed push of a session that left (a re-key) kept
 * counting it as holding unsent edits.
 */
function forgetSessionIfGone(sessionId: string): void {
  const { queues, automation } = useQueueStore.getState();
  if (queues.has(sessionId) || automation.has(sessionId)) return;
  if (_pending.has(sessionId) || _inFlight.has(sessionId)) return;
  // The Mac still holds its list: no save has said yet that a restored card's takes its place.
  if ([..._replaces.values()].some((ids) => ids.includes(sessionId))) return;
  _unsynced.delete(sessionId);
  _newestPush.delete(sessionId);
  _newestAnswer.delete(sessionId);
  _tooLarge.delete(sessionId);
  _syncedBase.delete(sessionId);
  _syncedAutomation.delete(sessionId);
  _syncedVersion.delete(sessionId);
  _staleStreak.delete(sessionId);
  _mergedRetry.delete(sessionId);
  _remoteEpoch.delete(sessionId);
  _replaces.delete(sessionId);
  _installedByRemote.delete(sessionId);
  _installedAutomationByRemote.delete(sessionId);
}

/** Sessions whose queue the Mac wouldn't save from here because it doesn't show them to this device (a 404). */
const _notShown = new Set<string>();

/**
 * A phone keeps the queues it once saw. When a session is no longer shared with it, the Mac refuses that queue every
 * time, and the phone offered it again on every start (312 refusals in one day's log, Dec 24 2026). The Mac has the
 * queue, so this copy goes. Only once the session list says that the session isn't there: just after the Mac's restart
 * a session can be missing for a moment.
 */
function dropQueuesNotShown(): void {
  if (_notShown.size === 0 || !useWsStore.getState().snapshotReceived) return;
  const cards = useSessionStore.getState().sessions;
  const gone = [..._notShown].filter((id) => !cards.has(id));
  _notShown.clear();
  if (gone.length === 0) return;
  const { queues, automation } = useQueueStore.getState();
  const without = <T>(map: Map<string, T>) => new Map([...map].filter(([id]) => !gone.includes(id)));
  useQueueStore.setState({ queues: without(queues), automation: without(automation) });
}

/**
 * A queue left the store: its session took another id, or its new card has it. Nothing is saved under the id it leaves.
 * The Mac moves or drops its own copy, and would take an empty list for the queue the session has now.
 */
function letGoOf(sessionId: string): void {
  const pending = _pending.get(sessionId);
  if (pending) clearTimeout(pending.timer);
  _pending.delete(sessionId);
  forgetSessionIfGone(sessionId);
}

/** A PUT came back (or never got there): it is off the wire, and the newest one says whether the server has this window's list. */
function settlePush(sessionId: string, push: number, ok: boolean): void {
  const left = (_inFlight.get(sessionId) ?? 1) - 1;
  if (left > 0) _inFlight.set(sessionId, left);
  else _inFlight.delete(sessionId);
  if (_newestPush.get(sessionId) === push) {
    if (ok) _unsynced.delete(sessionId);
    else _unsynced.add(sessionId);
  }
  forgetSessionIfGone(sessionId);
}

/**
 * The PUT itself. Fire-and-forget by design: the local IndexedDB write is what
 * guarantees the user doesn't lose work, so a failed sync must never surface as an
 * error or block the UI — it just means this device stays authoritative until the
 * next change succeeds (`_unsynced` until then).
 *
 * `keepalive` lets the request outlive the page (see `flushPendingPushes`). The
 * browser caps a keepalive body at 64 KB; a bigger one is rejected and, like any
 * failed push, simply leaves the local copy as the only one.
 */
function putQueue(
  sessionId: string,
  items: QueueItem[],
  automation: QueueAutomationConfig | null,
  keepalive: boolean,
): Promise<PushEnd> {
  // Built first: a body that cannot be (a value JSON has no form for) must not leave a push counted as on the wire.
  const replaces = _replaces.get(sessionId);
  const body = JSON.stringify({
    items,
    automation,
    originClientId: getWindowOriginId(),
    baseUpdatedAt: _syncedVersion.get(sessionId) ?? NEVER_HEARD,
    ...(replaces !== undefined ? { replaces } : {}),
  });
  const epoch = _remoteEpoch.get(sessionId) ?? 0;
  const push = ++_pushCount;
  _newestPush.set(sessionId, push);
  _inFlight.set(sessionId, (_inFlight.get(sessionId) ?? 0) + 1);
  const ended = fetch(`/api/sessions/${encodeURIComponent(sessionId)}/queue`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
    ...(keepalive ? { keepalive: true } : {}),
  }).then(async (res): Promise<PushEnd> => {
    const answer = (await res.json().catch(() => null)) as StaleAnswer | SavedAnswer | null;
    if (res.status === 409) {
      settlePush(sessionId, push, false);
      // The session can have taken another id while this was on its way.
      applyStaleAnswer(queueIdNow(sessionId), answer as StaleAnswer | null);
      return 'stale';
    }
    if (res.status === 404) {
      settlePush(sessionId, push, false);
      _notShown.add(sessionId);
      dropQueuesNotShown();
      return 'lost';
    }
    const tooLarge = res.status === 400 || res.status === 413;
    if (tooLarge) _tooLarge.set(sessionId, items);
    else if (res.ok) _tooLarge.delete(sessionId);
    // The server holds exactly this list now — unless another window's list was
    // applied while the request was out, in which case the base it set is newer.
    if (res.ok && (_remoteEpoch.get(sessionId) ?? 0) === epoch) {
      _syncedBase.set(sessionId, items);
      if (automation) _syncedAutomation.set(sessionId, automation);
    }
    const saved = res.ok ? (answer as SavedAnswer | null) : null;
    if (res.ok) {
      if (!saved?.items) noteVersion(sessionId, saved?.updatedAt);
      _staleStreak.delete(sessionId);
      if (replaces && _replaces.get(sessionId) === replaces) {
        _replaces.delete(sessionId);
        replaces.forEach(forgetSessionIfGone);
      }
    }
    settlePush(sessionId, push, res.ok);
    _retryMs = PUSH_RETRY_MS; // it answers
    // Put right as it was stored: a prompt the Mac sent meanwhile is gone from it, or carries its mark.
    if (Array.isArray(saved?.items)) {
      useQueueStore.getState().applyRemoteQueue(queueIdNow(sessionId), saved.items as QueueItem[], null, null, saved.updatedAt as number);
    }
    return res.ok ? 'saved' : tooLarge ? 'too-large' : 'lost';
  }).catch((): PushEnd => {
    // offline — local copy remains the source of truth
    settlePush(sessionId, push, false);
    setTimeout(() => retryUnsynced(queueIdNow(sessionId)), _retryMs);
    _retryMs = Math.min(_retryMs * 2, PUSH_RETRY_MAX_MS);
    return 'lost';
  });
  _newestAnswer.set(sessionId, ended);
  return ended;
}

/** The route's answer to a save: the version it is stored as, and the list when the server put it right. */
interface SavedAnswer {
  updatedAt?: unknown;
  items?: unknown;
}

/** The route's 409: the save was built on an older list than the one stored, which it carries. */
interface StaleAnswer {
  code?: string;
  queue?: { items?: unknown; automation?: unknown; updatedAt?: unknown };
}

/**
 * A save was refused as stale. Take the list the server holds as the newer remote one: this
 * window's unsent edits (it is unsynced now) are merged into it and the merged list is saved
 * again, naming its version. A list older than one this window already heard (a newer save of
 * its own landed since) says nothing new and is skipped.
 */
function applyStaleAnswer(sessionId: string, answer: StaleAnswer | null): void {
  const queue = answer?.queue;
  if (!queue || !Array.isArray(queue.items) || typeof queue.updatedAt !== 'number') return;
  if (queue.updatedAt < (_syncedVersion.get(sessionId) ?? 0)) return;
  const streak = (_staleStreak.get(sessionId) ?? 0) + 1;
  _staleStreak.set(sessionId, streak);
  if (streak > MAX_STALE_RETRIES) return;
  _mergedRetry.add(sessionId);
  useQueueStore.getState().applyRemoteQueue(
    sessionId,
    queue.items as QueueItem[],
    (queue.automation ?? null) as QueueAutomationConfig | null,
    null,
    queue.updatedAt,
  );
}

/**
 * Mirror one session's queue to the server so other devices converge on it. Waits
 * out `PUSH_DEBOUNCE_MS` and sends what it was last given.
 */
function pushQueueToServer(
  sessionId: string,
  items: QueueItem[],
  automation: QueueAutomationConfig | null,
): void {
  const existing = _pending.get(sessionId);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => void sendPending(sessionId), PUSH_DEBOUNCE_MS);
  _pending.set(sessionId, { timer, items, automation });
}

/**
 * A save got no answer and nothing was saved since: send the list as it is now. It used to wait for the next edit, so
 * after a reload a prompt taken out was back, and could be sent (Jan 2 2027).
 */
function retryUnsynced(sessionId: string): void {
  if (!_unsynced.has(sessionId) || _pending.has(sessionId) || _inFlight.has(sessionId)) return;
  const { queues, automation } = useQueueStore.getState();
  const items = queues.get(sessionId);
  if (items) pushQueueToServer(sessionId, items, automation.get(sessionId) ?? null);
}

/** Send the push that waits out its debounce. Never throws: it runs from a timer. */
function sendPending(sessionId: string): Promise<PushEnd> {
  const pending = _pending.get(sessionId);
  if (!pending) return Promise.resolve('saved');
  clearTimeout(pending.timer);
  _pending.delete(sessionId);
  // Anything but the merged retry of a refusal is a new save: its refusals are counted afresh.
  if (!_mergedRetry.delete(sessionId)) _staleStreak.delete(sessionId);
  try {
    return putQueue(sessionId, pending.items, pending.automation, false);
  } catch {
    // A body that cannot be built (see `putQueue`) loses only its own push: the local IndexedDB copy remains.
    return Promise.resolve('lost');
  }
}

/** One step of `saveNow`: send what waits, wait for what is on the wire, or save again what failed. */
function saveOnce(sessionId: string): Promise<PushEnd> {
  if (_pending.has(sessionId)) return sendPending(sessionId);
  if (_inFlight.has(sessionId)) return _newestAnswer.get(sessionId) ?? Promise.resolve('lost');
  const { queues, automation } = useQueueStore.getState();
  const items = queues.get(sessionId) ?? [];
  if (_tooLarge.get(sessionId) === items) return Promise.resolve('too-large');
  try {
    return putQueue(sessionId, items, automation.get(sessionId) ?? null, false);
  } catch {
    return Promise.resolve('lost');
  }
}

/** The fields that are what the agent is told: changing one makes the item another prompt. */
const PROMPT_FIELDS = ['text', 'images', 'beforeChain', 'afterChain'] as const;

/** `item` with an edit applied: see `updateItem`. */
function withEdit(item: QueueItem, patch: Partial<QueueItem>): QueueItem {
  const next = { ...item, ...patch };
  if (isSending(item)) {
    return { ...next, text: item.text, images: item.images, beforeChain: item.beforeChain, afterChain: item.afterChain };
  }
  const reworded = PROMPT_FIELDS.some((key) => key in patch && !sameValue(patch[key], item[key]));
  return item.send && !('send' in patch) && (reworded || patch.forceStart) ? withMark(next, null) : next;
}

/** Sends whose item a person took out of the queue while the Mac was typing it, oldest first. */
const _takenOut = new Set<string>();
/** Items taken out while this window was asking the Mac to send them: its answer names the send (`applyRemoteItem`). */
const _takenOutAsked = new Set<number>();
/** Asked about within a second or two of the removal, so a few are plenty. */
const TAKEN_OUT_MAX = 100;

/** `into` with `value`, without its oldest once it holds too many. */
function noteFew<T>(into: Set<T>, value: T): void {
  into.add(value);
  if (into.size > TAKEN_OUT_MAX) into.delete(into.values().next().value as T);
}

/** Note the items being sent that `after` no longer holds: the person removed them, the agent didn't take them. */
function noteTakenOut(before: readonly QueueItem[] | undefined, after: readonly QueueItem[]): void {
  for (const item of before ?? []) {
    if (after.some((it) => it.id === item.id)) continue;
    if (item.send && isSending(item)) noteFew(_takenOut, item.send.id);
    else if (isAsked(item.id)) noteFew(_takenOutAsked, item.id);
  }
}

/**
 * Did a person take this send's item out of the queue, here or in another window? An item that leaves the queue while
 * it is being sent reads as taken by the agent otherwise (queueWatch.ts).
 */
export function wasTakenOut(sendId: string): boolean {
  return _takenOut.has(sendId);
}

/** The ids sessions had before the one they have now (`migrateSession`), each with the next. */
const _movedTo = new Map<string, string>();

/** The id this session's queue is kept under now: another one than `sessionId` once the session changed it. */
export function queueIdNow(sessionId: string): string {
  let id = sessionId;
  for (let next = _movedTo.get(id); next !== undefined; next = _movedTo.get(id)) id = next;
  return id;
}

/**
 * The queue the Mac holds for this session, when it is newer than `at`; null when it is older, or there is none. A saved
 * workspace holds the queue of the time it was saved, which after a crash still has prompts that were sent since.
 */
export function queueHeldSince(sessionId: string, at: number): QueueItem[] | null {
  if ((_syncedVersion.get(sessionId) ?? 0) <= at) return null;
  return useQueueStore.getState().queues.get(sessionId) ?? null;
}

/** Words changed here after the Mac had begun to type the prompt: they are kept beside it (`withLateEdit`). */
function tellLateEdit(): void {
  showToast('This prompt was sent before your change was saved. Your version is in the queue, switched off', 'warning', 8000);
}

/**
 * The page is going away: send what is still waiting NOW. An edit made in the last
 * `PUSH_DEBOUNCE_MS` before a window closes (a float is closed in a click) would
 * otherwise exist only in this window's IndexedDB, which no other window reads, and
 * the next change anywhere would erase it.
 */
function flushPendingPushes(): void {
  for (const [sessionId, pending] of _pending) {
    clearTimeout(pending.timer);
    try {
      void putQueue(sessionId, pending.items, pending.automation, true);
    } catch {
      // A body that cannot be built (see `putQueue`) loses only its own push — the local IndexedDB copy remains —
      // and must not skip the sessions after it or leave `_pending` uncleared.
    }
  }
  _pending.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingPushes);
}

/**
 * Every merge source is still queued, still mergeable, and holds what the draft was built from: the editor stays
 * open while the scheduler sends and other devices edit, so a stale merge would send a prompt twice or drop an edit.
 */
function sourcesUnchanged(items: readonly QueueItem[], ids: ReadonlySet<number>, sources: readonly QueueItem[]): boolean {
  if (sources.length !== ids.size) return false;
  return sources.every((was) => {
    const now = items.find((i) => i.id === was.id);
    return (
      !!now &&
      ids.has(was.id) &&
      unmergeableReason(now) === null &&
      !isAsked(now.id) &&
      now.text === was.text &&
      JSON.stringify(now.images ?? []) === JSON.stringify(was.images ?? [])
    );
  });
}

export const useQueueStore = create<QueueState>((set, get) => ({
  queues: new Map(),
  automation: new Map(),
  composeDrafts: new Map(),

  add: (sessionId, item) =>
    set((state) => {
      const next = new Map(state.queues);
      const items = [...(next.get(sessionId) ?? []), item];
      next.set(sessionId, items);
      return { queues: next };
    }),

  remove: (sessionId, itemId) =>
    set((state) => {
      const next = new Map(state.queues);
      const items = (next.get(sessionId) ?? []).filter((i) => i.id !== itemId);
      noteTakenOut(next.get(sessionId), items);
      next.set(sessionId, items);
      return { queues: next };
    }),

  reorder: (sessionId, orderedIds) =>
    set((state) => {
      const next = new Map(state.queues);
      const items = next.get(sessionId) ?? [];
      const byId = new Map(items.map((i) => [i.id, i]));
      const reordered = orderedIds
        .map((id, idx) => {
          const item = byId.get(id);
          return item ? { ...item, position: idx } : null;
        })
        .filter((i): i is QueueItem => i !== null);
      next.set(sessionId, reordered);
      return { queues: next };
    }),

  moveToSession: (itemIds, fromSessionId, toSessionId) => {
    let moved: number[] = [];
    set((state) => {
      const next = new Map(state.queues);
      const fromItems = next.get(fromSessionId) ?? [];
      const toItems = [...(next.get(toSessionId) ?? [])];
      const idsToMove = new Set(itemIds);

      const moving: QueueItem[] = [];
      const remaining: QueueItem[] = [];
      for (const item of fromItems) {
        // One the Mac is typing stays: it goes to the agent it is being typed into. A "not taken" was about that agent.
        if (idsToMove.has(item.id) && !isSending(item) && !isAsked(item.id)) {
          moving.push(withMark(item, null));
        } else {
          remaining.push(item);
        }
      }
      if (moving.length === 0) return state;
      moved = moving.map((it) => it.id);

      let maxPos = toItems.length > 0 ? Math.max(...toItems.map((i) => i.position)) : -1;
      const ids = keptItemIds([...toItems, ...moving], Date.now()).slice(toItems.length);
      for (const [i, item] of moving.entries()) {
        maxPos++;
        toItems.push({ ...item, id: ids[i], sessionId: toSessionId, position: maxPos });
      }

      next.set(fromSessionId, remaining);
      next.set(toSessionId, toItems);
      return { queues: next };
    });
    return moved;
  },

  mergeItems: (sessionId, itemIds, merged, sources) => {
    let done = false;
    set((state) => {
      const items = state.queues.get(sessionId) ?? [];
      const ids = new Set(itemIds);
      const first = items.find((i) => ids.has(i.id));
      if (!first || ids.size < 2 || itemIds.some(isAsked)) return state;
      if (sources && !sourcesUnchanged(items, ids, sources)) return state;
      const { images, ...rest } = merged;
      const kept: QueueItem = {
        type: 'once',
        nextFireAt: 0,
        ...rest,
        ...(images && images.length > 0 ? { images: [...images] } : {}),
        id: first.id,
        sessionId,
        position: first.position,
        createdAt: first.createdAt,
      };
      const result = items
        .filter((i) => i === first || !ids.has(i.id))
        .map((i, idx) => ({ ...(i === first ? kept : i), position: idx }));
      const next = new Map(state.queues);
      next.set(sessionId, result);
      done = true;
      return { queues: next };
    });
    return done;
  },

  setQueue: (sessionId, items) =>
    set((state) => {
      const next = new Map(state.queues);
      next.set(sessionId, items);
      return { queues: next };
    }),

  restoreQueue: (sessionId, items, from) =>
    set((state) => {
      const gone = from.filter((id) => id !== sessionId);
      if (gone.length > 0) _replaces.set(sessionId, gone);
      const next = new Map(state.queues);
      for (const id of gone) next.delete(id);
      next.set(sessionId, items);
      return { queues: next };
    }),

  updateItem: (sessionId, itemId, patch) =>
    set((state) => {
      const items = state.queues.get(sessionId);
      if (!items) return state;
      let changed = false;
      const updated = items.map((it) => {
        if (it.id !== itemId) return it;
        changed = true;
        return withEdit(it, patch);
      });
      if (!changed) return state;
      const next = new Map(state.queues);
      next.set(sessionId, updated);
      return { queues: next };
    }),

  getAutomation: (sessionId) =>
    get().automation.get(sessionId) ?? DEFAULT_AUTOMATION,

  setPaused: (sessionId, paused) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, paused });
      return { automation: next };
    }),

  setAutoSend: (sessionId, autoSend) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, autoSend });
      return { automation: next };
    }),

  setAutoEnter: (sessionId, autoEnter) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      // Deliberately independent (Aug 2026) — Auto-send is the WHEN gate (does
      // the scheduler fire at all); Auto-Enter is only HOW (append a real
      // Enter once something does fire). An earlier version forced Auto-send
      // ON whenever Auto-Enter turned on, to stop "Auto-Enter ON, Auto-send
      // OFF" from reading as a silent no-op. That traded away a real, valid
      // combo: Auto-send OFF + Auto-Enter ON means the user drives WHEN
      // manually (their Send, and forceStart, pass the Auto-send gate — see
      // queueScheduler.ts) but still wants a real Enter keystroke, not
      // typed-only, whenever they do fire something. Forcing Auto-send on
      // took that choice away every time, and — worse — the restore path
      // (loadFromDb below) re-imposed it on every reload even after a user
      // explicitly turned Auto-send back off, silently reverting their choice
      // with nothing logged. The `queueAutoSendBanner` in QueueTab already
      // tells the user when Auto-send is off and why Loop/Schedule won't fire,
      // so discoverability doesn't depend on this coupling existing.
      next.set(sessionId, { ...current, autoEnter });
      return { automation: next };
    }),

  setIdleGuard: (sessionId, idleGuard) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, idleGuard });
      return { automation: next };
    }),

  setSkipWhenPrompting: (sessionId, value) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, skipWhenPrompting: value });
      return { automation: next };
    }),

  setAutoResume: (sessionId, autoResume) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, autoResume });
      return { automation: next };
    }),

  setResumeMaxRetries: (sessionId, retries) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      // Clamped, not trusted: 0 would mean "retry forever" to a naive reader,
      // and the watchdog treats it as 1 anyway — make the stored value honest.
      const clamped = Math.min(10, Math.max(1, Math.round(retries) || 1));
      next.set(sessionId, { ...current, resumeMaxRetries: clamped });
      return { automation: next };
    }),

  setResumePrompt: (sessionId, prompt) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, { ...current, resumePrompt: prompt.slice(0, 4000) });
      return { automation: next };
    }),

  setLoopExcludeWindows: (sessionId, windows) =>
    set((state) => {
      const next = new Map(state.automation);
      const current = next.get(sessionId) ?? DEFAULT_AUTOMATION;
      next.set(sessionId, {
        ...current,
        // Strip empty array to keep the persisted shape minimal.
        loopExcludeWindows: windows.length > 0 ? windows : undefined,
      });
      return { automation: next };
    }),

  setAutomation: (sessionId, config) =>
    set((state) => {
      const next = new Map(state.automation);
      next.set(sessionId, { ...config });
      return { automation: next };
    }),

  restoreAutomation: (sessionId, config) =>
    set((state) => {
      const installed = { ...config };
      _restoredAutomation.set(sessionId, installed);
      const next = new Map(state.automation);
      next.set(sessionId, installed);
      return { automation: next };
    }),

  getComposeDraft: (sessionId) =>
    get().composeDrafts.get(sessionId) ?? DEFAULT_COMPOSE_DRAFT,

  setComposeDraft: (sessionId, patch) =>
    set((state) => {
      const next = new Map(state.composeDrafts);
      const current = next.get(sessionId) ?? DEFAULT_COMPOSE_DRAFT;
      next.set(sessionId, { ...current, ...patch });
      return { composeDrafts: next };
    }),

  migrateSession: (oldSessionId, newSessionId) =>
    set((state) => {
      if (oldSessionId === newSessionId) return state;
      const there = state.queues.get(newSessionId) ?? [];
      // The Mac's record moves with its version, or is joined with the new id's own (db.ts `migrateSessionId`). So the
      // first save names that version; where this window joins a list of its own, the one that list has. A record that is
      // another by now refuses it, and is merged: a list from before a restart holds prompts that were sent since.
      if (there.length === 0) noteVersion(newSessionId, _syncedVersion.get(oldSessionId));
      _syncedVersion.delete(oldSessionId);
      // The merge base is keyed by session too. Carried across even when the queue
      // itself is empty: a window that has removed everything still needs to know what
      // it removed.
      _staleStreak.delete(oldSessionId);
      _mergedRetry.delete(oldSessionId);
      const replaced = _replaces.get(oldSessionId)?.filter((id) => id !== newSessionId) ?? [];
      _replaces.delete(oldSessionId);
      if (replaced.length > 0) _replaces.set(newSessionId, replaced);
      _movedTo.delete(newSessionId);
      _movedTo.set(oldSessionId, newSessionId);
      const renamed = (list: readonly QueueItem[]) => list.map((i) => ({ ...i, sessionId: newSessionId }));
      const base = _syncedBase.get(oldSessionId);
      if (base) {
        _syncedBase.delete(oldSessionId);
        const known = _syncedBase.get(newSessionId);
        _syncedBase.set(newSessionId, known ? joinQueues(known, renamed(base)) : renamed(base));
      }
      const automationBase = _syncedAutomation.get(oldSessionId);
      if (automationBase) {
        _syncedAutomation.delete(oldSessionId);
        if (!_syncedAutomation.has(newSessionId)) _syncedAutomation.set(newSessionId, automationBase);
      }

      const items = state.queues.get(oldSessionId);
      const auto = state.automation.get(oldSessionId);
      const restoredValue = _restoredAutomation.get(oldSessionId);
      _restoredAutomation.delete(oldSessionId);
      const draft = state.composeDrafts.get(oldSessionId);
      // Nothing to carry across — leave all three maps untouched.
      if ((!items || (items.length === 0 && !hasUnsentEdits(oldSessionId))) && !auto && !draft) return state;

      const patch: Partial<QueueState> = {};

      // An emptied queue the Mac hasn't heard of counts: its last prompt would come back.
      if (items && (items.length > 0 || hasUnsentEdits(oldSessionId))) {
        const nextQueues = new Map(state.queues);
        nextQueues.delete(oldSessionId);
        nextQueues.set(newSessionId, there.length > 0 ? joinQueues(there, renamed(items)) : renamed(items));
        patch.queues = nextQueues;
      }

      // Carry the per-session automation (paused / quiet-hours / auto-send)
      // across the re-key too. Without this, a session the user explicitly
      // paused (or silenced overnight) silently reverts to DEFAULT_AUTOMATION
      // on every `claude --resume` re-key — a paused loop comes back armed.
      if (auto) {
        const nextAutomation = new Map(state.automation);
        nextAutomation.delete(oldSessionId);
        // Don't clobber a config the new id may already have (e.g. set by an
        // explicit restore) — only carry forward when the target is unset.
        //
        // One exception: a switch the USER flipped on a `term-*` placeholder.
        // `claude --resume` keeps the session id, so the rows stored under it are
        // loaded at boot, before the card turns back into it; the placeholder
        // exists only since the restore, so anything on it that the restore did not
        // install (the entry is no longer the restored object) is newer than those
        // rows. Without this the re-key silently undid the click.
        const flippedOnPlaceholder = oldSessionId.startsWith('term-') && auto !== restoredValue;
        if (flippedOnPlaceholder || !nextAutomation.has(newSessionId)) {
          nextAutomation.set(newSessionId, { ...auto });
        }
        patch.automation = nextAutomation;
      }

      // Carry an in-progress compose draft across the re-key too. Without
      // this, a half-typed prompt the user was mid-composing when the
      // session got re-keyed (e.g. `claude --resume` landing while they were
      // typing) would silently vanish — orphaned under an id nothing
      // references any more, since the component's next render reads the
      // NEW id and finds nothing there.
      if (draft) {
        const nextDrafts = new Map(state.composeDrafts);
        nextDrafts.delete(oldSessionId);
        if (!nextDrafts.has(newSessionId)) {
          nextDrafts.set(newSessionId, { ...draft });
        }
        patch.composeDrafts = nextDrafts;
      }

      return patch;
    }),

  loadFromDb: async () => {
    // ---- Hydrate automation rows first --------------------------------
    // Done before queue items so the scheduler reads the freshest config
    // on first tick after mount. A row may be absent — that just means
    // the session uses defaults.
    try {
      const autoRows = await db.queueAutomation.toArray();
      if (autoRows.length > 0) {
        const next = new Map<string, QueueAutomationConfig>();
        for (const row of autoRows) {
          next.set(row.sessionId, automationConfigFromRow(row));
        }
        // Mark these sessionIds so the persist subscription doesn't echo
        // the load straight back into Dexie.
        for (const sid of next.keys()) _skipAutomationPersist.add(sid);
        // What this window knows the switches to be until the server says otherwise, as `_syncedBase` is for the items.
        for (const [sid, cfg] of next) _syncedAutomation.set(sid, cfg);
        useQueueStore.setState({ automation: next });
        setTimeout(() => _skipAutomationPersist.clear(), 0);
      }
    } catch {
      // silent — automation defaults to in-memory map
    }

    try {
      const allItems = await db.promptQueue.toArray();
      if (allItems.length === 0) return;

      const bySession = new Map<string, QueueItem[]>();
      for (const d of allItems) {
        const items = bySession.get(d.sessionId) ?? [];
        let images: QueueImageAttachment[] | undefined;
        if (d.images) {
          try { images = JSON.parse(d.images); } catch { /* ignore */ }
        }
        let beforeChain: ChainStep[] | undefined;
        let afterChain: ChainStep[] | undefined;
        let excludeWindows: ExcludeWindow[] | undefined;
        if (d.beforeChain) {
          try { beforeChain = JSON.parse(d.beforeChain) as ChainStep[]; } catch { /* ignore */ }
        }
        if (d.afterChain) {
          try { afterChain = JSON.parse(d.afterChain) as ChainStep[]; } catch { /* ignore */ }
        }
        if (d.excludeWindows) {
          try { excludeWindows = JSON.parse(d.excludeWindows) as ExcludeWindow[]; } catch { /* ignore */ }
        }
        const execStateRaw = d.execState as ChainExecState | undefined;
        const execState =
          execStateRaw === 'before' ||
          execStateRaw === 'main' ||
          execStateRaw === 'after' ||
          execStateRaw === 'idle'
            ? execStateRaw
            : undefined;
        let send: QueueItemSend | undefined;
        if (d.send) {
          // A send this window didn't see the end of. The server's list, read next, says what became of it.
          try { send = cutOffMark(JSON.parse(d.send) as QueueItemSend, Date.now()); } catch { /* ignore */ }
        }
        items.push({
          id: d.id!,
          sessionId: d.sessionId,
          text: d.text,
          position: d.position,
          createdAt: d.createdAt,
          images,
          type: d.type,
          intervalMs: d.intervalMs,
          runAt: d.runAt,
          nextFireAt: d.nextFireAt,
          lastFiredAt: d.lastFiredAt,
          totalFires: d.totalFires,
          beforeChain,
          afterChain,
          excludeWindows,
          execState,
          execStepIdx: d.execStepIdx,
          historyId: d.historyId,
          disabled: d.disabled ? true : undefined,
          firstFireOfDay: d.firstFireOfDay,
          ...(send ? { send } : {}),
        });
        bySession.set(d.sessionId, items);
      }

      // Mark all loaded sessions to skip persist
      for (const sid of bySession.keys()) {
        _skipPersist.add(sid);
      }

      for (const [sid, items] of bySession) {
        items.sort((a, b) => a.position - b.position);
        // What this window holds is, until the server says otherwise, what it knows
        // the queue to be. IndexedDB hands out its own ids, so without this base the
        // sync that follows (whose items carry the ids the pushing window used) would
        // read every loaded item as this window's own new addition.
        _syncedBase.set(sid, items);
        useQueueStore.getState().setQueue(sid, items);
      }

      // Clear skip flags after a tick (persist subscription runs synchronously)
      setTimeout(() => _skipPersist.clear(), 0);
    } catch {
      // silent
    }
  },

  syncFromServer: async (opts) => {
    try {
      const resp = await fetch('/api/queues');
      if (!resp.ok) return;
      const data = await resp.json() as { queues?: ServerQueueRecord[] };
      const records = data.queues ?? [];

      const serverSessions = new Set<string>();
      for (const rec of records) {
        if (!rec?.sessionId || !Array.isArray(rec.items)) continue;
        serverSessions.add(rec.sessionId);
        useQueueStore.getState().applyRemoteQueue(
          rec.sessionId,
          rec.items as QueueItem[],
          (rec.automation ?? null) as QueueAutomationConfig | null,
          // No origin: this is a pull, not an echo of our own push, so it
          // must apply even though we are the one who asked for it.
          null,
          rec.updatedAt,
        );
      }

      // Seed: a session this device has locally that the SERVER has never
      // heard of. Without this the first device to run the new build would
      // appear to LOSE its queue — the server starts empty, and "server
      // wins" would blank a queue the user can still see in their old app.
      // Only sessions genuinely absent server-side are pushed, so a queue
      // someone already cleared on another device is NOT resurrected from
      // this device's stale IndexedDB copy.
      //
      // A window that joins a running app opts out — see `syncFromServer`'s doc.
      if (opts?.seed === false) return;
      const state = useQueueStore.getState();
      for (const [sid, items] of state.queues) {
        if (serverSessions.has(sid)) continue;
        if (items.length === 0) continue;
        void pushQueueToServer(sid, items, state.automation.get(sid) ?? null);
      }
    } catch {
      // Offline or server unreachable — the local IndexedDB copy is still
      // fully functional, exactly as before this feature existed.
    }
  },

  applyRemoteQueue: (sessionId, items, automation, originClientId, updatedAt) => {
    let late = false;
    set((state) => {
      // A list older than one this window already heard (a read that crossed a newer broadcast) would bring back what
      // left the queue since, such as a prompt the Mac has sent. So would the one a restored card took over.
      const known = _syncedVersion.get(sessionId) ?? 0;
      if (typeof updatedAt === 'number' && (updatedAt < known || (updatedAt === known && !state.queues.has(sessionId)))) return state;
      // Even our own echo says which version the server stored.
      noteVersion(sessionId, updatedAt);
      // Our own echo. Applying it would be harmless data-wise but would mark
      // the store dirty and trigger another push, ping-ponging forever
      // between two devices. Keyed per WINDOW, not per device: another window
      // of this device (a floating queue) shares our device id but is a
      // different writer, and its updates must apply.
      if (originClientId && originClientId === getWindowOriginId()) return state;

      const remote = [...items].sort((a, b) => a.position - b.position);
      const local = state.queues.get(sessionId);
      // Another window saved a queue without an item that is being sent: someone took it out there. (The Mac's own word
      // that a prompt was taken names no window.)
      if (originClientId) noteTakenOut(local, remote);

      // A push waiting out its debounce, still on the wire, or failed means this
      // window holds edits the server has not seen. Replacing the list would undo
      // them (a removal comes back and is sent twice), and the push still waiting
      // would then overwrite the server with a list built before this one arrived.
      // So merge instead, and send the result. Nothing unsent: the incoming list is
      // simply the newer one. A window with no list still counts: a switch flipped
      // there waits to push `items: []`, which would wipe what this update adds.
      const hasUnpushedEdits = hasUnsentEdits(sessionId);
      const next = hasUnpushedEdits
        ? mergeQueueItems(_syncedBase.get(sessionId) ?? [], local ?? [], remote)
        : remote;
      late = hasLateEdit(next, local ?? [], remote);

      // The server holds `remote` whatever this window ends up showing.
      _syncedBase.set(sessionId, remote);
      _remoteEpoch.set(sessionId, (_remoteEpoch.get(sessionId) ?? 0) + 1);

      // A list taken straight from the server must not be pushed back — we are
      // applying what it already has, so echoing it is pure noise (and the other
      // half of the loop the origin check closes). A merged list is NOT what the
      // server holds, so it is left for the subscription to push, which replaces the
      // stale push that was waiting.
      if (!hasUnpushedEdits) _installedByRemote.set(sessionId, next);

      const patch: Partial<QueueState> = {};
      const nextQueues = new Map(state.queues);
      nextQueues.set(sessionId, next);
      patch.queues = nextQueues;

      // Automation: with nothing unsent the incoming record is the newer one and is
      // installed whole. While this window holds unsent edits (Ruling 62, widened by
      // P4-20), the switches are merged key by key against what the server last held, or
      // against the defaults when this window was never told: one the window changed since
      // keeps the window's value (the person wins a key both changed), every other takes
      // the server's. A central's
      // queue tool stores the WHOLE record back (`queue_pause` sends every switch), so
      // comparing the record as one value would let its pause undo a flip the person
      // made in the last 400 ms. The merged record is not what the server holds, so it
      // is not marked as installed from it: it goes out with the merged list.
      if (automation) {
        const before = _syncedAutomation.get(sessionId) ?? DEFAULT_AUTOMATION;
        const mine = state.automation.get(sessionId);
        _syncedAutomation.set(sessionId, automation);
        const merges = hasUnpushedEdits && mine !== undefined;
        const nextValue = merges ? mergeAutomation(before, mine, automation) : automation;
        if (nextValue !== mine) {
          const nextAutomation = new Map(state.automation);
          nextAutomation.set(sessionId, nextValue);
          if (!merges) _installedAutomationByRemote.set(sessionId, nextValue);
          patch.automation = nextAutomation;
        }
      }
      return patch;
    });
    if (late) tellLateEdit();
  },

  applyRemoteItem: ({ sessionId, itemId, send, updatedAt, prevUpdatedAt }) => {
    // Its item left while this window asked for it, which no list the Mac sends can say.
    if (send && isSending({ send }) && _takenOutAsked.delete(itemId)) noteFew(_takenOut, send.id);
    const known = _syncedVersion.get(sessionId) ?? 0;
    // Heard already: the answer to a send and its broadcast say the same thing.
    if (updatedAt <= known) return;
    const marked = (list: QueueItem[]) => list.map((it) => (it.id === itemId ? withMark(it, send) : it));
    const base = _syncedBase.get(sessionId);
    const before = base?.find((it) => it.id === itemId);
    if (base) _syncedBase.set(sessionId, marked(base));
    let late = false;
    set((state) => {
      const local = state.queues.get(sessionId);
      const mine = local?.find((it) => it.id === itemId);
      if (!local || !mine) return state;
      // The server holds exactly this, unless this window has changes it hasn't saved: those go out with the mark.
      const unsent = hasUnsentEdits(sessionId);
      const both = unsent && before ? withLateEdit(before, mine, withMark(before, send), () => freshItemId(Date.now(), local)) : [];
      late = both.length > 1;
      const next = late
        ? local.flatMap((it) => (it === mine ? both : [it])).map((it, position) => ({ ...it, position }))
        : marked(local);
      if (!unsent) _installedByRemote.set(sessionId, next);
      return { queues: new Map(state.queues).set(sessionId, next) };
    });
    if (late) tellLateEdit();
    if (known === prevUpdatedAt) noteVersion(sessionId, updatedAt);
    else void get().pullQueue(sessionId);
  },

  pullQueue: async (sessionId) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/queue`);
      if (!res.ok) return 'unreachable';
      const record = (await res.json()) as Partial<ServerQueueRecord> | null;
      if (!record || !Array.isArray(record.items)) return 'none';
      get().applyRemoteQueue(
        queueIdNow(sessionId),
        record.items as QueueItem[],
        (record.automation ?? null) as QueueAutomationConfig | null,
        null,
        record.updatedAt,
      );
      return 'held';
    } catch {
      return 'unreachable';
    }
  },

  saveNow: async (sessionId) => {
    let end: PushEnd = 'saved';
    // The session can take another id while a save is on its way: what is left to save goes under that one.
    const idNow = () => queueIdNow(sessionId);
    // A refused save is merged with what the server holds and goes again; another writer can't keep that up for long.
    for (let tries = 0; tries <= MAX_STALE_RETRIES && hasUnsentEdits(idNow()); tries++) {
      end = await saveOnce(idNow());
      if (end === 'too-large' || end === 'lost') break;
    }
    if (hasUnsentEdits(idNow())) return { state: end === 'too-large' ? 'too-large' : 'unreachable' };
    // Never heard which version the server holds (this window has just loaded): read it, or save the first one.
    if (!_syncedVersion.has(idNow()) && (await get().pullQueue(idNow())) === 'none') end = await saveOnce(idNow());
    const version = _syncedVersion.get(idNow());
    if (version !== undefined) return { state: 'held', version };
    return { state: end === 'too-large' ? 'too-large' : 'unreachable' };
  },
}));

// ---------------------------------------------------------------------------
// Persist subscription: write queue changes to IndexedDB
// ---------------------------------------------------------------------------

// A queue refused before the session list arrived is looked at once it has.
useWsStore.subscribe((state, before) => {
  if (state.snapshotReceived && !before.snapshotReceived) dropQueuesNotShown();
});

/** Track the previous queues map to detect which sessions changed. */
let _prevQueues: Map<string, QueueItem[]> = new Map();
/** Same idea for the automation map — persist only sessions whose entry
 *  changed. Skip set prevents the load-then-resave echo. */
let _prevAutomation: Map<string, QueueAutomationConfig> = new Map();
const _skipAutomationPersist = new Set<string>();

useQueueStore.subscribe((state) => {
  const nextQueues = state.queues;
  const nextAutomation = state.automation;

  // -- queue items --
  const changedSessionIds: string[] = [];
  for (const [sid, items] of nextQueues) {
    if (_prevQueues.get(sid) !== items) changedSessionIds.push(sid);
  }
  for (const sid of _prevQueues.keys()) {
    if (!nextQueues.has(sid)) changedSessionIds.push(sid);
  }
  _prevQueues = nextQueues;
  for (const sid of changedSessionIds) {
    const items = nextQueues.get(sid) ?? [];
    // Taken before the persist-skip below so the marker is always consumed.
    const fromServer = _installedByRemote.get(sid) === items;
    if (fromServer) _installedByRemote.delete(sid);
    if (_skipPersist.has(sid)) continue;
    persistSessionQueue(sid, items);
    if (!nextQueues.has(sid)) {
      letGoOf(sid);
      continue;
    }
    // Mirror to the server so other devices see it. Guarded separately from
    // `_skipPersist`: that one suppresses the IndexedDB write after a local
    // DB load, this one suppresses the push after a REMOTE update — different
    // triggers, and conflating them would either re-echo remote changes or
    // stop local edits from ever syncing. By identity, not by timer: see
    // `_installedByRemote`.
    if (!fromServer) {
      pushQueueToServer(sid, items, nextAutomation.get(sid) ?? null);
    }
  }

  // -- automation config (paused / idleGuard / loopExcludeWindows) --
  // We persist on every entry change so the user's quiet hours and pause
  // toggles roundtrip across AASC restarts.
  const automationChanged: string[] = [];
  for (const [sid, cfg] of nextAutomation) {
    if (_prevAutomation.get(sid) !== cfg) automationChanged.push(sid);
  }
  for (const sid of _prevAutomation.keys()) {
    if (!nextAutomation.has(sid)) automationChanged.push(sid);
  }
  _prevAutomation = nextAutomation;
  for (const sid of automationChanged) {
    const cfg = nextAutomation.get(sid);
    // Same identity rule as the items above.
    const fromServer = cfg !== undefined && _installedAutomationByRemote.get(sid) === cfg;
    if (fromServer) _installedAutomationByRemote.delete(sid);
    if (_skipAutomationPersist.has(sid)) continue;
    if (!cfg) {
      // Entry removed → drop the row.
      void db.queueAutomation.delete(sid).catch(() => { /* silent */ });
    } else {
      void db.queueAutomation
        .put({
          sessionId: sid,
          paused: cfg.paused ? 1 : 0,
          autoSend: cfg.autoSend ? 1 : 0,
          autoEnter: cfg.autoEnter ? 1 : 0,
          idleGuard: cfg.idleGuard ? 1 : 0,
          skipWhenPrompting: cfg.skipWhenPrompting ? 1 : 0,
          autoResume: cfg.autoResume ? 1 : 0,
          resumeMaxRetries: cfg.resumeMaxRetries,
          // Omit the empty string so a session on the default wording doesn't
          // carry a redundant column.
          resumePrompt: cfg.resumePrompt ? cfg.resumePrompt : undefined,
          loopExcludeWindows:
            cfg.loopExcludeWindows && cfg.loopExcludeWindows.length > 0
              ? JSON.stringify(cfg.loopExcludeWindows)
              : undefined,
          updatedAt: Date.now(),
        })
        .catch(() => { /* silent */ });
    }
    // Automation (paused / auto-send / quiet hours) is part of the shared
    // queue too — a session paused on the desktop must read as paused on the
    // phone, or the two devices disagree about whether the scheduler should
    // fire. Pushed under the same skip-guard as items, and only when the
    // session actually has a queue entry to attach it to.
    if (!fromServer && cfg) {
      pushQueueToServer(sid, nextQueues.get(sid) ?? [], cfg);
    }
  }
});

/**
 * Per-session serialization of queue persists. The persist subscription can
 * fire two updates for the same session in quick succession (e.g.
 * `advanceBlockedLoops` patching multiple due loops in a tight loop). Each
 * persist is a delete-then-add, so two overlapping runs would both read the
 * pre-delete state and re-add the rows, leaving Dexie with duplicate copies
 * that hydrate as doubled queue items on next restart. Chaining per-session
 * guarantees they run strictly one-after-another.
 */
const _persistChains = new Map<string, Promise<void>>();

function persistSessionQueue(sessionId: string, items: QueueItem[]): Promise<void> {
  // Snapshot the items now so a later mutation can't change what this enqueued
  // write persists once it reaches the head of the chain.
  const snapshot = items.map((i) => ({ ...i }));
  const prev = _persistChains.get(sessionId) ?? Promise.resolve();
  const next = prev
    .catch(() => { /* a prior failure must not block later writes */ })
    .then(() => doPersistSessionQueue(sessionId, snapshot));
  _persistChains.set(sessionId, next);
  // Self-clean the map entry once this is the tail (avoid unbounded growth).
  void next.finally(() => {
    if (_persistChains.get(sessionId) === next) _persistChains.delete(sessionId);
  });
  return next;
}

async function doPersistSessionQueue(sessionId: string, items: QueueItem[]): Promise<void> {
  try {
    // Atomic delete+add: an interrupted write (e.g. quit mid-persist) either
    // commits fully or not at all, so the session's queue can never be left
    // deleted-but-not-re-added (whole-queue data loss).
    await db.transaction('rw', db.promptQueue, async () => {
      const existingIds = (
        await db.promptQueue.where('sessionId').equals(sessionId).primaryKeys()
      ).filter((id): id is number => id != null);
      if (existingIds.length > 0) {
        await db.promptQueue.bulkDelete(existingIds);
      }
      if (items.length > 0) {
        await db.promptQueue.bulkAdd(
          items.map((item, idx) => ({
            sessionId,
            text: item.text,
            position: idx,
            createdAt: item.createdAt,
            images: item.images ? JSON.stringify(item.images) : undefined,
            type: item.type,
            intervalMs: item.intervalMs,
            runAt: item.runAt,
            nextFireAt: item.nextFireAt,
            lastFiredAt: item.lastFiredAt,
            totalFires: item.totalFires,
            beforeChain: item.beforeChain && item.beforeChain.length > 0 ? JSON.stringify(item.beforeChain) : undefined,
            afterChain: item.afterChain && item.afterChain.length > 0 ? JSON.stringify(item.afterChain) : undefined,
            excludeWindows: item.excludeWindows && item.excludeWindows.length > 0 ? JSON.stringify(item.excludeWindows) : undefined,
            execState: item.execState,
            execStepIdx: item.execStepIdx,
            historyId: item.historyId,
            disabled: item.disabled ? 1 : undefined,
            firstFireOfDay: item.firstFireOfDay,
            send: item.send ? JSON.stringify(item.send) : undefined,
          })),
        );
      }
    });
  } catch {
    // silent
  }
}
