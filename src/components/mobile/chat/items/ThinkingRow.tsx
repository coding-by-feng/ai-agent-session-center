/**
 * ThinkingRow — "Thought for 12 s" (AASC-41). Not a button: the thinking itself
 * is never sent to the phone, so there is nothing to open.
 */
import type { ThinkingItem } from '@/lib/chat/buildChatItems';
import { formatDuration, thoughtLabel } from '@/lib/chat/chatFormat';
import { ThoughtIcon } from '../chatViewIcons';
import styles from '@/styles/modules/mobile/ChatItems.module.css';

export default function ThinkingRow({ item }: { item: ThinkingItem }) {
  return (
    <div className={styles.thinking}>
      <span className={styles.rowIcon}><ThoughtIcon size={18} /></span>
      <span>{thoughtLabel(item.durationMs)}</span>
    </div>
  );
}

/**
 * The thinking folded into the row after it (Dec 11 2026): the bulb and, when known, how long ("💡 2s"). Its
 * label says the rest for a screen reader and on hover.
 */
export function ThoughtMark({ thought, className }: { thought?: { durationMs?: number }; className?: string }) {
  if (!thought) return null;
  const label = thoughtLabel(thought.durationMs);
  const short = thought.durationMs && thought.durationMs >= 1000 ? formatDuration(thought.durationMs) : '';
  return (
    <span className={`${styles.thoughtMark}${className ? ` ${className}` : ''}`} title={label} data-testid="thought-mark">
      <ThoughtIcon size={14} />
      {short && <span aria-hidden="true">{short}</span>}
      <span className={styles.srOnly}>{label}. </span>
    </span>
  );
}
