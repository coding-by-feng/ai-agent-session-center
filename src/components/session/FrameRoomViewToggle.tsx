/**
 * FrameRoomViewToggle — the rail PINNED / RECENT header icon (Dec 22 2026): By room (cards under their
 * room rows, the default) ↔ Flat (one list, each card naming its room). One per frame, remembered in the
 * ui store (`pinnedRoomFlat` / `recentRoomFlat`).
 */
import { useUiStore } from '@/stores/uiStore';
import { FrameRoomViewIcon } from './SessionFrameIcons';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function FrameRoomViewToggle({ frame }: { frame: 'pinned' | 'recent' }) {
  const flat = useUiStore((s) => (frame === 'pinned' ? s.pinnedRoomFlat : s.recentRoomFlat));
  const toggle = useUiStore((s) => (frame === 'pinned' ? s.togglePinnedRoomFlat : s.toggleRecentRoomFlat));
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
