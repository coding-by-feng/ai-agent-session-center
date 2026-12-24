/**
 * queueStep.ts — what a queue item sends next, and what the item becomes once that was sent.
 *
 * Shared by the windows, which decide when an item goes (queueScheduler.ts), and the Mac, which sends it and then
 * moves it on (server/queueItemSend.ts, Dec 24 2026). Pure, and imported by the server: relative imports only.
 */
import type { ChainExecState, ChainStep, QueueItem, QueueItemSend, QueueItemType } from '../types/queue.js';

/**
 * Treat anything without an explicit `type` as 'once' so legacy queue rows
 * keep their previous behaviour after migration.
 */
export function itemType(item: QueueItem): QueueItemType {
  return item.type ?? 'once';
}

/** True when the item is mid-execution of a chain (not idle). */
export function isExecuting(item: QueueItem): boolean {
  const s = item.execState;
  return s === 'before' || s === 'main' || s === 'after';
}

/**
 * Where an item stands: its place in its chain, and its last completed cycle. It changes once the agent took what the
 * item sent, so an item still at the same step has not moved on.
 */
export function stepOf(item: Pick<QueueItem, 'execState' | 'execStepIdx' | 'lastFiredAt'>): string {
  return `${item.execState ?? 'idle'}/${item.execStepIdx ?? 0}/${item.lastFiredAt ?? 0}`;
}

/**
 * Return what should be sent to the terminal RIGHT NOW for this item.
 *
 * - If the item is already mid-chain (execState ∈ before/after), return that
 *   step's text+images.
 * - Otherwise (idle / undefined / 'main'), an item that HAS a before-chain
 *   sends `beforeChain[0]` first; an item without a before-chain sends its
 *   own main prompt.
 *
 * A step that is no longer there (its chain was edited while it waited) sends
 * nothing: the Mac passes over an empty step (queueItemSend.ts `skipEmpty`), so
 * the queue goes on. Not the main prompt, which has gone out already (Dec 24 2026).
 */
export function getActiveStep(item: QueueItem): { text: string; images?: ChainStep['images'] } {
  if (item.execState === 'before' || item.execState === 'after') {
    const chain = item.execState === 'before' ? item.beforeChain : item.afterChain;
    const step = chain?.[item.execStepIdx ?? 0];
    return step ? { text: step.text, images: step.images } : { text: '' };
  }
  // Idle / undefined / 'main'
  if (!isExecuting(item) && (item.beforeChain?.length ?? 0) > 0) {
    const step = item.beforeChain![0];
    return { text: step.text, images: step.images };
  }
  return { text: item.text, images: item.images };
}

/**
 * Produce the action to apply after a successful fire.
 *
 *   'continue'   — chain has more steps; patch advances execState/execStepIdx
 *   'remove'     — item is done (once / one-shot schedule)
 *   'reschedule' — loop completed a full chain; patch sets next-fire time
 *
 * The chain advances in this order for time-based items:
 *
 *   idle (or undefined) ┐
 *                       ├─→ before (steps 0..N-1) ─→ main ─→ after (steps 0..M-1) ─→ COMPLETE
 *                       │   (skipped if no before)         (skipped if no after)
 *                       └─→ main directly when no before
 *
 * Once items have no chain — `idle` advance goes straight to COMPLETE / remove.
 * A loop with a missing/invalid intervalMs is NOT removed — it is rescheduled
 * with a clamped 60s default (and the value is healed) so an enabled loop can
 * never vanish from the queue.
 */
export function advanceAfterFire(
  item: QueueItem,
  now: number,
):
  | { action: 'remove' }
  | { action: 'continue'; patch: Partial<QueueItem> }
  | { action: 'reschedule'; patch: Partial<QueueItem> } {
  const type = itemType(item);
  const before = item.beforeChain ?? [];
  const after = item.afterChain ?? [];

  // ---- compute the next chain position ---------------------------------
  // Treat undefined/idle as "we just sent the FIRST step" — figure out what
  // came next. The phase we land in determines whether the chain completes.
  let nextPhase: ChainExecState | 'done';
  let nextIdx = 0;

  switch (item.execState) {
    case 'before': {
      const idx = (item.execStepIdx ?? 0) + 1;
      if (idx < before.length) {
        nextPhase = 'before';
        nextIdx = idx;
      } else {
        nextPhase = 'main';
        nextIdx = 0;
      }
      break;
    }
    case 'main': {
      if (after.length > 0) {
        nextPhase = 'after';
        nextIdx = 0;
      } else {
        nextPhase = 'done';
      }
      break;
    }
    case 'after': {
      const idx = (item.execStepIdx ?? 0) + 1;
      if (idx < after.length) {
        nextPhase = 'after';
        nextIdx = idx;
      } else {
        nextPhase = 'done';
      }
      break;
    }
    case 'idle':
    case undefined:
    default: {
      // We just fired the implicit "start" of this execution. If the chain has
      // a before-block we entered IT, otherwise we fired the main prompt.
      // Either way we're now positioned at the next slot.
      if (before.length > 0) {
        if (before.length > 1) {
          nextPhase = 'before';
          nextIdx = 1;
        } else {
          // single before step → next is main
          nextPhase = 'main';
          nextIdx = 0;
        }
      } else {
        // we just fired main directly
        if (after.length > 0) {
          nextPhase = 'after';
          nextIdx = 0;
        } else {
          nextPhase = 'done';
        }
      }
      break;
    }
  }

  // ---- mid-chain: keep going ------------------------------------------
  // `forceStart` is cleared on the FIRST advance (this is always step 1's
  // outcome) — the manual bypass only needs to apply to the opening step; the
  // rest of the chain is driven by `execState` + the saw-work gate, exactly
  // like an automated cycle. Clearing it here means the pure helper owns the
  // lifecycle and the scheduler hook doesn't special-case force fires.
  if (nextPhase !== 'done') {
    return {
      action: 'continue',
      patch: { execState: nextPhase, execStepIdx: nextIdx, forceStart: undefined },
    };
  }

  // ---- chain complete: terminate or reschedule ------------------------
  const totalFires = (item.totalFires ?? 0) + 1;
  const completePatch: Partial<QueueItem> = {
    execState: 'idle',
    execStepIdx: undefined,
    lastFiredAt: now,
    totalFires,
    forceStart: undefined,
  };

  if (type === 'once') return { action: 'remove' };
  if (type === 'schedule') return { action: 'remove' };
  if (type === 'loop') {
    // A loop the user explicitly enabled must NEVER be silently deleted just
    // because its interval is missing/zero/NaN — that is exactly the "my loop
    // vanished" bug. Clamp to the same 60s default applyTypeDefaults uses and
    // HEAL the stored value (patch.intervalMs) so the row self-repairs instead
    // of disappearing on the next fire.
    const intervalMs =
      Number.isFinite(item.intervalMs) && (item.intervalMs as number) > 0
        ? (item.intervalMs as number)
        : 60_000;
    return {
      action: 'reschedule',
      patch: { ...completePatch, nextFireAt: now + intervalMs, intervalMs },
    };
  }
  return { action: 'remove' };
}

/**
 * Total step count across before-chain + main + after-chain.
 * 1 when no chains are configured.
 */
export function totalChainSteps(item: QueueItem): number {
  return 1 + (item.beforeChain?.length ?? 0) + (item.afterChain?.length ?? 0);
}

/**
 * True when the item has at least one before- or after-chain step.
 *
 * Chains are NOT type-scoped — `getActiveStep`/`advanceChain` drive
 * before→main→after for any type, and a completed `once` chain simply removes
 * the item. So the UI keys chain-aware behavior (Send starts the whole chain, the
 * chain badge) off this predicate rather than off `itemType(item) !== 'once'`.
 */
export function hasChain(item: QueueItem): boolean {
  return (item.beforeChain?.length ?? 0) + (item.afterChain?.length ?? 0) > 0;
}

/**
 * Position of the currently-executing step in the flat 1..N sequence
 * (1-indexed). Returns 0 when the item is not executing.
 */
export function currentChainStep(item: QueueItem): number {
  if (!isExecuting(item)) return 0;
  const before = item.beforeChain?.length ?? 0;
  switch (item.execState) {
    case 'before':
      return (item.execStepIdx ?? 0) + 1;
    case 'main':
      return before + 1;
    case 'after':
      return before + 1 + (item.execStepIdx ?? 0) + 1;
    default:
      return 0;
  }
}

/** Is the Mac sending this item right now? */
export function isSending(item: Pick<QueueItem, 'send'>): boolean {
  return item.send?.state === 'sending';
}

/** Did its last try end without the agent taking it? Then a person decides: it is never sent again by itself. */
export function needsPerson(item: Pick<QueueItem, 'send'>): boolean {
  return item.send?.state === 'not-taken' || item.send?.state === 'photo';
}

/** The mark of a send nobody followed to its end (AASC restarted): whether the agent took it can't be known, so a person decides. */
export function cutOffMark(send: QueueItemSend, at: number): QueueItemSend {
  return send.state === 'sending' ? { ...send, state: 'not-taken', at, why: 'restarted' } : send;
}
