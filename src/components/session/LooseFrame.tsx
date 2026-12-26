/**
 * LooseFrame — the left rail's "No room" ("No project") heading over the sessions in none (Dec 27 2026, lib/railLoose.ts):
 * the row a room has, without the controls that change one. Another computer's list draws the same.
 */
import type { ReactNode } from 'react';
import { useUiStore } from '@/stores/uiStore';
import { FrameCollapseIcon } from './SessionFrameIcons';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function LooseFrame({ label, count, foldKey, searching, on, children }: {
  label: string;
  count: number;
  /** Its key in uiStore.frameGroupFolds. */
  foldKey: string;
  /** A search opens every frame. */
  searching: boolean;
  /** Another computer's name, for the accessible names. */
  on?: string;
  children: ReactNode;
}) {
  const folded = useUiStore((s) => s.frameGroupFolds.has(foldKey));
  const toggleFold = useUiStore((s) => s.toggleFrameGroupFold);
  const collapsed = folded && !searching;
  const name = on ? `${label} on ${on}` : label;
  const toggleName = `${collapsed ? 'Expand' : 'Collapse'} ${name}`;
  return (
    <div
      className={`${styles.sessionTabRoomGroup} ${styles.looseGroup}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}`}
      title={label}
      role="group"
      aria-label={name}
    >
      <div className={styles.roomHeaderRow}>
        {!searching && (
          <button type="button" className={styles.roomCollapseToggle} onClick={() => toggleFold(foldKey)} title={toggleName} aria-label={toggleName} aria-expanded={!collapsed}>
            <FrameCollapseIcon collapsed={collapsed} />
          </button>
        )}
        <span className={styles.sessionTabRoomGroupLabel}>{label}</span>
        {collapsed && <span className={styles.roomCollapsedCount}>{count}</span>}
      </div>
      {!collapsed && children}
    </div>
  );
}
