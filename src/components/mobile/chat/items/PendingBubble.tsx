/**
 * PendingBubble — a prompt you just sent, shown at once (Dec 14 2026) until the transcript row for
 * it loads and takes its place.
 */
import type { PendingItem } from '@/lib/chat/buildChatItems';
import { plural } from '@/lib/chat/chatFormat';
import styles from '@/styles/modules/mobile/ChatItems.module.css';

export default function PendingBubble({ item }: { item: PendingItem }) {
  return (
    <div className={styles.userRow} aria-live="polite">
      {item.text && <div className={`${styles.bubble} ${styles.bubbleClamped}`}>{item.text}</div>}
      <span className={styles.bubbleFacts}>
        {item.images > 0 ? `${plural(item.images, 'image')} · ` : ''}
        Sending…
      </span>
    </div>
  );
}
