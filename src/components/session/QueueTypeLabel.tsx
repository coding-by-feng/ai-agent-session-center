/**
 * QueueTypeLabel — the Once / Loop / Schedule pill text with its drawn icon (Dec 11 2026). The
 * queue compose row and QueueItemEditModal both use it; before, each wrote "★ Once · ⟳ Loop ·
 * 🕐 Schedule" with text characters, and the 🕐 drew as a colour emoji.
 */
import { ClockIcon, LoopIcon, OnceIcon } from '@/components/ui/icons';
import type { QueueItemType } from '@/stores/queueStore';
import styles from '@/styles/modules/Terminal.module.css';

const LABEL: Record<QueueItemType, string> = { once: 'Once', loop: 'Loop', schedule: 'Schedule' };

export default function QueueTypeLabel({ type }: { type: QueueItemType }) {
  const Icon = type === 'once' ? OnceIcon : type === 'loop' ? LoopIcon : ClockIcon;
  return (
    <span className={styles.queueGlyphLabel}>
      <Icon width={10} height={10} />
      {LABEL[type]}
    </span>
  );
}
