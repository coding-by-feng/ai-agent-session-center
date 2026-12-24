/**
 * Why a queue is not sending right now, in one line, or null when it is free to send or something else already says
 * why (Nov 28 2026: a phone showed "Auto-send on" over a queue that waited, silently, for the session to finish its
 * turn). An open question is said on the first prompt itself (sendQueueItem.ts).
 *
 * Pure: the caller reads presence, the platform and the session. The order is the order a user would fix things in: no
 * sender at all, then nothing switched on, then the session's own turn, then what the Mac answered when it was asked.
 */
import { refusalWords } from '@/lib/queueSend';
import { needsPerson } from '@/lib/queueStep';
import type { QueueBlock } from '@/stores/queueBlockStore';
import type { QueueItem } from '@/types/queue';

export type QueueWaitItem = Pick<QueueItem, 'id' | 'type' | 'disabled' | 'send'>;

export interface QueueWaitInput {
  items: readonly QueueWaitItem[];
  autoSend: boolean;
  /** The session's automation is paused (its own control and notice). */
  automationPaused: boolean;
  /** The held-queue banner is up (it explains the wait itself). */
  held: boolean;
  sessionStatus: string;
  /** "Claude", "Codex"…, or null when the session doesn't say which it runs (cliDetect's `agentName`). */
  agent: string | null;
  /** In the phone app with no other device to send: the phone app never fires the queue. */
  noSender: boolean;
  /** Why the Mac wouldn't send the next prompt; only the window that fires the queue knows (queueBlockStore). */
  block?: QueueBlock | null;
}

export type QueueWaitKind = 'no-sender' | 'all-off' | 'busy' | 'refused';

export interface QueueWaitReason {
  kind: QueueWaitKind;
  text: string;
}

export function queueWaitReason(input: QueueWaitInput): QueueWaitReason | null {
  if (input.automationPaused || input.held || input.items.length === 0) return null;
  return plainQueueReason(input) ?? refusedReason(input);
}

function plainQueueReason({ items, autoSend, sessionStatus, agent, noSender }: QueueWaitInput): QueueWaitReason | null {
  if (!autoSend) return null;
  // A Loop or Schedule item brings the automation status row, which already names the wait.
  if (items.some((it) => (it.type ?? 'once') !== 'once')) return null;
  if (noSender) {
    return {
      kind: 'no-sender',
      text: 'Nothing sends until AASC is open on the Mac: the Mac sends queued prompts, not the phone.',
    };
  }
  if (items.every((it) => it.disabled)) {
    return {
      kind: 'all-off',
      text:
        items.length === 1
          ? 'The prompt is switched off. Turn it on (⏻) to send it.'
          : `All ${items.length} prompts are switched off. Turn one on (⏻) to send it.`,
    };
  }
  if (sessionStatus === 'working' || sessionStatus === 'prompting') {
    return { kind: 'busy', text: `Sends the next prompt when ${agent ?? 'the agent'} finishes this turn.` };
  }
  return null;
}

/** Said on the prompt itself, or over in a moment. */
const NOT_HERE: ReadonlySet<QueueBlock['why']> = new Set(['question', 'photo', 'busy']);

/** Whatever its type, forced or not: nothing else says why a loop that is due doesn't go. */
function refusedReason({ items, block, agent }: QueueWaitInput): QueueWaitReason | null {
  const item = block && items.find((it) => it.id === block.itemId);
  if (!block || !item || item.disabled || needsPerson(item) || NOT_HERE.has(block.why)) return null;
  return { kind: 'refused', text: refusalWords(block.why, agent ?? 'The agent') };
}
