/**
 * queue.ts — one session's prompt queue, as every window, the phone and the server see it.
 *
 * The windows' store (src/stores/queueStore.ts) and the Mac's sender (server/queueItemSend.ts) both read and change
 * these items, so the shape lives here rather than in the store (Dec 24 2026).
 */

export interface QueueImageAttachment {
  name: string;
  dataUrl: string;
}

/** Automation type for queue items. */
export type QueueItemType = 'once' | 'loop' | 'schedule';

/**
 * Execution phase for a time-based item's per-firing chain:
 *   'idle'   — not currently executing (or no execState at all)
 *   'before' — running the before-chain at index `execStepIdx`
 *   'main'   — running the item's own prompt
 *   'after'  — running the after-chain at index `execStepIdx`
 */
export type ChainExecState = 'idle' | 'before' | 'main' | 'after';

/** A single step in a before- or after-chain — same shape as a queue item's
 *  text+images, but without scheduling metadata. */
export interface ChainStep {
  id: number;
  text: string;
  images?: QueueImageAttachment[];
}

/**
 * A time-of-day window during which a loop item must NOT fire.
 *
 * Format: 'HH:MM' (24-hour). Both ends accepted in [00:00, 23:59].
 * Semantics:
 *   - start < end           → exclusion is [start, end) within one day
 *   - start > end           → exclusion wraps midnight: [start, 24:00) ∪ [00:00, end)
 *   - start === end         → invalid (no exclusion applied)
 *   - end === '00:00' with start > 0 → naturally wraps; the [00:00, 00:00) half is empty
 *
 * Comparison is done in the user's local timezone — the dashboard runs on the
 * same machine as the AI agent, so local time is what matters.
 */
export interface ExcludeWindow {
  id: number;
  startHHMM: string;
  endHHMM: string;
}

/**
 * What became of the last try to send an item, while the item is still in the queue:
 *   'sending'   — the Mac has it: it is typing it, or waiting for the agent to take it
 *   'not-taken' — typed, but the agent hasn't taken it. It is not sent again until a person says so
 *   'photo'     — a photo couldn't be saved, so nothing was typed. The same: a person tries it again
 */
export type QueueSendState = 'sending' | 'not-taken' | 'photo';

/**
 * Why an item is marked, or why a try ended with nothing typed:
 *   'question'        — a question, menu or panel is open in the terminal
 *   'in-box'          — its text is still in the agent's input box
 *   'not-shown'       — its text never showed up in the input box
 *   'unknown-command' — the agent has no such command or skill
 *   'restarted'       — AASC restarted before the agent took it
 *   'terminal'        — the terminal closed, or its agent stopped
 * and of a message sent from the chat (server/untakenPrompts.ts):
 *   'not-typed'       — nothing was typed: the agent wasn't ready, or the session changed first
 *   'photo-gone'      — a photo of it is no longer on the Mac
 */
export type QueueSendWhy = 'question' | 'in-box' | 'not-shown' | 'unknown-command' | 'restarted' | 'terminal' | 'not-typed' | 'photo-gone';

/** Set by the Mac alone (server/queueItemSend.ts); a window only clears it, by editing or moving the item. */
export interface QueueItemSend {
  /** Names one try, so a late word about an older one changes nothing. */
  id: string;
  state: QueueSendState;
  /** When it got this state (unix ms). */
  at: number;
  why?: QueueSendWhy;
}

export interface QueueItem {
  id: number;
  sessionId: string;
  text: string;
  position: number;
  createdAt: number;
  images?: QueueImageAttachment[];

  /** Automation type — 'once' (default) consumes the item on fire,
   *  'loop' re-fires every intervalMs, 'schedule' fires once at runAt. */
  type?: QueueItemType;
  /** Loop interval in milliseconds (only when type='loop'). */
  intervalMs?: number;
  /** Schedule one-shot fire time as unix ms (only when type='schedule'). */
  runAt?: number;
  /** Next fire time as unix ms; 0 for 'once' so they win priority sort. */
  nextFireAt?: number;
  /** Last successful send timestamp (unix ms). */
  lastFiredAt?: number;
  /** Total successful fires. */
  totalFires?: number;

  /** Steps that run BEFORE the main prompt, in array order. */
  beforeChain?: ChainStep[];
  /** Steps that run AFTER the main prompt, in array order. */
  afterChain?: ChainStep[];
  /** Time-of-day windows during which a loop item is paused. Only meaningful
   *  for type='loop'. In-flight chains are unaffected — exclusions only block
   *  the START of a new cycle. */
  excludeWindows?: ExcludeWindow[];
  /** Current execution phase. Persisted so a chain resumes mid-step
   *  across browser reloads. */
  execState?: ChainExecState;
  /** Cursor inside `beforeChain`/`afterChain`. Undefined for main/idle. */
  execStepIdx?: number;
  /** When set, this item is favorited and the value is the matching
   *  queueHistory.id. Renders a filled ★. Stays set even if the user later
   *  edits the local row — the saved history entry is a snapshot. Cleared
   *  by the queueHistoryStore when the matching history entry is removed. */
  historyId?: number;
  /** When true, the scheduler completely skips this item — loops don't tick,
   *  schedules don't fire, once items stay queued. The row is dimmed in the
   *  UI but stays in place; the user can re-enable any time without losing
   *  the chain / timing config. Default undefined (=enabled). */
  disabled?: boolean;
  /** Loop-only. Local-time 'HH:MM' (24-hour). When set, the scheduler refuses
   *  to fire the loop before this clock time on any given day — effectively
   *  a morning quiet window from 00:00 to HH:MM. Schedule items have an
   *  explicit `runAt` and ignore this. Once items don't repeat. */
  firstFireOfDay?: string;
  /** Transient, IN-MEMORY ONLY — deliberately absent from the IndexedDB
   *  mapping (a field whitelist), so it never persists and can never fire a
   *  stale chain after a reload. Set by a person's Send (sendQueueItem.ts) to make the
   *  global scheduler START this item's FULL before→main→after chain
   *  immediately, bypassing idle-guard, quiet-hours, the daily-start clamp,
   *  skip-prompting, AND the auto-send toggle. Cleared automatically once the
   *  first step fires (the remaining steps proceed via `execState` + the
   *  saw-work gate, exactly like an automated cycle).
   *
   *  On an item that is ALREADY executing the same flag means "resume": it
   *  releases the chain gate for the step the row is parked on
   *  (`chainGateDecision`'s `manualOverride`) WITHOUT touching
   *  `execState`/`execStepIdx`, so the chain continues from its cursor instead
   *  of re-typing step 1 over a running agent. That is the only user-reachable
   *  escape from a chain whose gate is waiting on a CLI signal that never
   *  came. Same one-shot lifetime — `advanceAfterFire` clears it. */
  forceStart?: boolean;
  /** The last try to send it, while it is still here. Absent: nothing was tried, or that try is settled. */
  send?: QueueItemSend;
}
