/**
 * SwitcherFrame — one group of the devices switcher drawn as a session-strip frame (Nov 29 2026): its title on the
 * border, a quiet count and a fold toggle on the border opposite, its cards below. "This computer" has one card and no
 * toggle. A folded frame keeps its header, so its count still says what is inside.
 */
import type { ReactNode } from 'react';
import { FrameCollapseIcon } from '@/components/session/SessionFrameIcons';
import styles from '@/styles/modules/DevicesSwitcher.module.css';

export type SwitcherFrameKind = 'here' | 'account' | 'link';

export interface SwitcherFrameProps {
  title: string;
  kind: SwitcherFrameKind;
  /** Quiet words at the header's end: "2 of 3 online", "1 computer". */
  aside?: ReactNode;
  /** Absent: the frame can't fold. */
  collapse?: { collapsed: boolean; onToggle: () => void };
  children: ReactNode;
}

const KIND_CLASS: Record<SwitcherFrameKind, string | undefined> = {
  here: styles.frameHere,
  account: styles.frameAccount,
  link: styles.frameLink,
};

export default function SwitcherFrame({ title, kind, aside, collapse, children }: SwitcherFrameProps) {
  const folded = collapse?.collapsed ?? false;
  const toggleName = folded ? `Expand ${title}` : `Collapse ${title}`;
  return (
    <section className={`${styles.frame} ${KIND_CLASS[kind] ?? ''}${folded ? ` ${styles.frameFolded}` : ''}`} aria-label={title}>
      <span className={styles.frameLabel}>{title}</span>
      {(collapse || aside) && (
        <div className={styles.frameHead}>
          {aside && <span className={styles.aside}>{aside}</span>}
          {collapse && (
            <button
              type="button"
              className={styles.frameToggle}
              onClick={collapse.onToggle}
              title={toggleName}
              aria-label={toggleName}
              aria-expanded={!folded}
            >
              <FrameCollapseIcon collapsed={folded} />
            </button>
          )}
        </div>
      )}
      {!folded && children}
    </section>
  );
}
