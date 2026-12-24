/**
 * One line under the queue's notices saying why it is not sending right now (Nov 28 2026): the agent is mid-turn, every
 * prompt is switched off, the Mac wouldn't send the next one, or, in the phone app, no AASC window on the Mac is there
 * to send. The rule is `queueWaitReason`.
 */
import { getClientId } from '@/lib/deviceIdentity';
import { isNativeMobileApp } from '@/lib/platform';
import { queueWaitReason, type QueueWaitItem } from '@/lib/queueWaitReason';
import { usePresenceStore } from '@/stores/presenceStore';
import { useQueueBlockStore } from '@/stores/queueBlockStore';
import styles from '@/styles/modules/QueueWaitNote.module.css';

interface Props {
  sessionId: string;
  items: readonly QueueWaitItem[];
  autoSend: boolean;
  automationPaused: boolean;
  held: boolean;
  sessionStatus: string;
  agent: string | null;
  phone: boolean;
}

/** The phone app never fires the queue; it is the writer only when no window on the Mac is connected. */
function usePhoneAppIsAlone(): boolean {
  const received = usePresenceStore((s) => s.received);
  const writer = usePresenceStore((s) => s.workspaceWriter);
  if (!isNativeMobileApp() || !received) return false;
  return writer === null || writer === getClientId();
}

export default function QueueWaitNote({ sessionId, items, autoSend, automationPaused, held, sessionStatus, agent, phone }: Props) {
  const noSender = usePhoneAppIsAlone();
  const block = useQueueBlockStore((s) => s.blocks.get(sessionId));
  const reason = queueWaitReason({ items, autoSend, automationPaused, held, sessionStatus, agent, noSender, block });
  if (!reason) return null;
  return (
    <p className={styles.note} data-kind={reason.kind} data-phone={phone ? '' : undefined} role="status" data-testid="queue-wait-note">
      <span className={styles.icon} aria-hidden="true">
        {reason.kind === 'busy' ? '⏳' : '⏸'}
      </span>
      <span>{reason.text}</span>
    </p>
  );
}
