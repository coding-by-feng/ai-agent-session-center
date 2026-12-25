/**
 * FrameRoomGroups — a built-in frame's cards under their room rows (Dec 19 2026, left rail only). Each room and sub-room
 * row folds, per frame (`foldKey`), apart from the room's own frame; a search opens them all. This computer's PINNED and
 * another computer's draw the same rows.
 */
import type { ReactNode } from 'react';
import type { Room, Session } from '@/types';
import { useUiStore } from '@/stores/uiStore';
import { foldGroups, type FrameCardGroup } from '@/lib/builtinFrameGroups';
import { FrameCollapseIcon } from './SessionFrameIcons';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function FrameRoomGroups({ frame, foldKey, groups, searching, cards }: {
  frame: string;
  foldKey: string;
  groups: FrameCardGroup<Session, Room>[];
  searching: boolean;
  cards: (list: Session[]) => ReactNode;
}) {
  const folds = useUiStore((s) => s.frameGroupFolds);
  const toggleFold = useUiStore((s) => s.toggleFrameGroupFold);
  return foldGroups(groups, (key) => !searching && folds.has(`${foldKey}:${key}`)).map((g) => (
    <div
      key={g.key}
      className={styles.frameRoomGroup}
      style={{ '--room-depth': g.depth, ...(g.color ? { '--room-color': g.color } : {}) } as React.CSSProperties}
      role="group"
      aria-label={`${frame}: ${g.label}`}
    >
      <button
        type="button"
        className={styles.frameRoomLabel}
        title={g.folded ? `Show ${g.label}` : `Fold ${g.label}`}
        aria-expanded={!g.folded}
        onClick={() => toggleFold(`${foldKey}:${g.key}`)}
      >
        <FrameCollapseIcon collapsed={g.folded} />
        <span className={g.room ? styles.sessionTabRoomDot : styles.frameRoomDotHollow} aria-hidden="true" />
        <span className={styles.frameRoomName}>{g.label}</span>
        {g.folded && <span className={styles.frameRoomCount}>{g.total}</span>}
      </button>
      {!g.folded && cards(g.sessions)}
    </div>
  ));
}
