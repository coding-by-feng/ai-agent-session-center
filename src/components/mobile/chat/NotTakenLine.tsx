/**
 * NotTakenLine — above the message box, a message sent from here that didn't reach the agent (Dec 24 2026). It is first
 * in the session's queue (server/untakenPrompts.ts) and goes again when you say so, or by itself once the question it
 * met is answered. The queue's rows say the same words.
 */
import { useQueueStore, DEFAULT_AUTOMATION, type QueueItem } from '@/stores/queueStore';
import { useQueueAskStore } from '@/stores/queueAskStore';
import type { Session } from '@/types';
import { agentName } from '@/lib/cliDetect';
import { isAsking, sendLabel, sendQueueItem } from '@/lib/sendQueueItem';
import { sendWords } from '@/lib/queueSend';
import styles from '@/styles/modules/mobile/Composer.module.css';

/** A message a chat sent: its request key marks the queued copy (`newPromptKey`). */
export function notTakenMessage(queue: readonly QueueItem[]): QueueItem | null {
  return queue.find((it) => it.send && it.send.state !== 'sending' && it.send.id.startsWith('phone-')) ?? null;
}

export default function NotTakenLine({ session, queue }: { session: Session; queue: readonly QueueItem[] }) {
  const item = notTakenMessage(queue);
  const enter = useQueueStore((s) => (s.automation.get(session.sessionId) ?? DEFAULT_AUTOMATION).autoEnter);
  const asked = useQueueAskStore((s) => (item ? s.asked.has(item.id) : false));
  if (!item?.send) return null;
  const asking = isAsking(session);
  const waits = asking && item.send.why === 'question';
  return (
    <div className={styles.notTaken} role="status" data-testid="composer-not-taken">
      <span>{waits ? 'Your message waits. It is sent after you choose.' : sendWords(item.send, agentName(session) ?? undefined)}</span>
      {!waits && (
        <button
          type="button"
          className={styles.sendAgain}
          disabled={asked || asking}
          aria-busy={asked || undefined}
          onClick={() => void sendQueueItem(session, item, { enter })}
        >
          {asked ? 'Sending…' : sendLabel(item, enter)}
        </button>
      )}
    </div>
  );
}
