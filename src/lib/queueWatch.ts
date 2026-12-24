/**
 * queueWatch.ts — the window that fires the queue follows each send the Mac has under way (Dec 24 2026).
 *
 * The Mac types a queued prompt, and moves the item on once the agent took it (server/queueItemSend.ts). This window
 * reads the end off the queue: the item has gone or stands at its next step (taken), carries a mark (not taken), or is
 * back as it was (nothing was typed). A prompt that was taken leaves a gate behind, which holds the next one until its
 * turn is over (queueScheduler.ts).
 *
 * Pure: queueRunner.ts keeps the watches, reads the stores and does what these say.
 */
import type { QueueItem } from '@/types/queue';
import { isEffortCommand } from './queueEffort';
import { isModelCommand } from './queueModel';
import {
  currentChainStep, endsInSessionStart, gateAccepted, getActiveStep, isExecuting, itemType, latestSessionStartAt, totalChainSteps,
  type GateRestMemo, type OnceGate,
} from './queueScheduler';
import { isSending, needsPerson, stepOf } from './queueStep';

/** What a watch reads of the session. */
interface SessionView {
  lastActivityAt: number;
  events?: ReadonlyArray<{ type: string; timestamp?: number }>;
}

/** One send this window follows to its end. */
export interface SendWatch {
  sendId: string;
  /** The item as it stood when it was sent. */
  item: QueueItem;
  /** This window asked for it. Not so for a person's Send: they are told where they pressed it. */
  mine: boolean;
  /** When this window first saw it, on its own clock (the mark's time is the Mac's). */
  since: number;
  /** Has the session been busy since? */
  sawWork: boolean;
  /** The session's last activity before the send: a later one means the CLI took a prompt. */
  activityAtOpen: number;
  memo: GateRestMemo;
}

/** A watch on `item`, sent from what `session` shows before it. */
export function watchSend(
  item: QueueItem,
  sendId: string,
  session: SessionView,
  opts: { enter: boolean; mine: boolean; now: number },
): SendWatch {
  const { text } = getActiveStep(item);
  // The item may still carry the mark of an earlier try.
  const began = item.send?.id === sendId ? item.send.at : Infinity;
  return {
    sendId,
    item,
    mine: opts.mine,
    since: opts.now,
    sawWork: false,
    // A send first noticed late (another window's, or this window took over): what happened since it began counts.
    activityAtOpen: Math.min(session.lastActivityAt, began),
    memo: {
      startsSession: endsInSessionStart(text),
      // `/effort <level>` and `/model <name>` fire no turn (LOCAL_COMMAND_RELEASE_MS). Only when Enter is pressed: with
      // Auto-Enter off the command is merely TYPED, and the gate must not take it for a quiet one that switching
      // Auto-Enter on would later release onto the same unsent line.
      localCommand: opts.enter && (isEffortCommand(text) || isModelCommand(text)),
      sessionStartAtOpen: latestSessionStartAt(session.events) ?? 0,
    },
  };
}

/**
 * How a watched send stands, by the queue as it is now:
 *   'going'     still under way
 *   'taken'     the agent has it: the item left, or moved to its next step or its next time
 *   'taken-out' a person took the item out of the queue while it was being typed
 *   'marked'    it wasn't taken; the item says why and waits for a person
 *   'left'      nothing was typed; the item is as it was
 */
export type SendEnd = 'going' | 'taken' | 'taken-out' | 'marked' | 'left';

export function sendEnd(watch: Pick<SendWatch, 'item' | 'sendId'>, items: readonly QueueItem[], takenOut: boolean): SendEnd {
  const item = items.find((it) => it.id === watch.item.id);
  if (!item) return takenOut ? 'taken-out' : 'taken';
  if (isSending(item) && item.send?.id === watch.sendId) return 'going';
  if (stepOf(item) !== stepOf(watch.item)) return 'taken';
  return needsPerson(item) ? 'marked' : 'left';
}

/**
 * The gate a send that ended leaves behind: the next prompt waits until this one's turn is over. None when the item was
 * taken out before the agent showed any sign of having it.
 */
export function gateAfter(watch: SendWatch, end: SendEnd, session: SessionView, now: number): OnceGate | null {
  if (end !== 'taken' && end !== 'taken-out') return null;
  if (end === 'taken-out' && !gateAccepted(watch.sawWork, watch.activityAtOpen, session.lastActivityAt)) return null;
  return { sawWork: watch.sawWork, openedAt: now, activityAtOpen: watch.activityAtOpen, ...watch.memo };
}

/** What the window says once the agent took a prompt it sent by itself. */
export function sentWords(item: QueueItem, more: boolean): string {
  const steps = totalChainSteps(item);
  if (more) {
    const at = isExecuting(item) ? currentChainStep(item) : 1;
    const before = item.beforeChain?.length ?? 0;
    const phase = at <= before ? `before-step ${at}` : at === before + 1 ? 'main' : `after-step ${at - before - 1}`;
    return `Chain ${phase} sent (${at} / ${steps})`;
  }
  switch (itemType(item)) {
    case 'loop': return steps > 1 ? 'Loop chain complete' : 'Loop fired';
    case 'schedule': return steps > 1 ? 'Schedule chain complete' : 'Scheduled prompt fired';
    default: return 'Auto-sent queued prompt';
  }
}
