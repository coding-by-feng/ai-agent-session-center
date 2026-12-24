/**
 * RecentOrderToggle — ACTIVE NOW's order toggle (Dec 18 2026): Active (last work first, the default) ↔ Created
 * (newest session first, `orderRecent`). Same sessions either way; Created holds the cards still while they work.
 * Remembered in the ui store (`recentRoomOrder`).
 */
import { useUiStore } from '@/stores/uiStore';
import { RecentOrderIcon } from './SessionFrameIcons';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function RecentOrderToggle() {
  const order = useUiStore((s) => s.recentRoomOrder);
  const toggle = useUiStore((s) => s.toggleRecentRoomOrder);
  const name = order === 'created'
    ? 'Sorted by created (newest first). Click to sort by recent activity'
    : 'Sorted by recent activity. Click to sort by created (newest first)';
  return (
    <button
      type="button"
      className={styles.roomCollapseToggle}
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
      title={name}
      aria-label={name}
      aria-pressed={order === 'created'}
    >
      <RecentOrderIcon order={order} />
    </button>
  );
}
