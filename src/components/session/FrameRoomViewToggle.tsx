/**
 * FrameRoomViewToggle — the rail PINNED header icon (Dec 22 2026): By room (cards under their room rows) ↔ Flat (one
 * list, each card naming its room, the default). Remembered in the ui store (`pinnedRoomFlat`).
 */
import { useUiStore } from '@/stores/uiStore';
import { FrameRoomViewIcon } from './SessionFrameIcons';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function FrameRoomViewToggle() {
  const flat = useUiStore((s) => s.pinnedRoomFlat);
  const toggle = useUiStore((s) => s.togglePinnedRoomFlat);
  const name = flat
    ? 'One flat list. Click to group by room'
    : 'Grouped by room. Click for one flat list';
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
      aria-pressed={flat}
    >
      <FrameRoomViewIcon flat={flat} />
    </button>
  );
}
