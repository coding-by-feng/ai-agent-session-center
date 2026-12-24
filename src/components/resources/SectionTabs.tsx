/**
 * SectionTabs — the RESOURCES tab row: Library · Sync · Projects · Machines (Sync came back on
 * Dec 17 2026; Health became the Library's Checks view and Connection the cloud account button
 * beside this row on Nov 13). Sync carries a count: the saved resources that still have to move. The row scrolls sideways at narrow widths and
 * keeps the open tab in view.
 */
import { useEffect, useRef } from 'react';
import type { ResourceSection } from '@/lib/resourceFilters';
import { RESOURCE_SECTIONS } from '@/lib/resourceFilters';
import { isNativeMobileApp } from '@/lib/platform';
import CountBadge from '@/components/ui/CountBadge';
import styles from '@/styles/modules/Resources.module.css';
import lib from '@/styles/modules/ResourceLibrary.module.css';

const SECTION_LABELS: Record<ResourceSection, string> = {
  library: 'Library',
  sync: 'Sync',
  projects: 'Projects',
  machines: 'Machines',
};
/** How a tab's count is spoken. */
const BADGE_LABELS: Partial<Record<ResourceSection, (n: number) => string>> = {
  sync: (n) => `${n} to sync`,
};

/** Remote access and the Mac's sign-in stay on the Mac, so the phone app has no Machines tab. */
const PHONE_SECTIONS = RESOURCE_SECTIONS.filter((s) => s !== 'machines');

export default function SectionTabs({
  baseId,
  section,
  badges,
  onSelect,
}: {
  baseId: string;
  section: ResourceSection;
  /** A count shown on a tab; 0 or absent shows none. */
  badges: Partial<Record<ResourceSection, number>>;
  onSelect: (section: ResourceSection) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  // Keep the open tab in view by scrolling the strip itself: scrollIntoView would scroll every
  // ancestor too, the page included. Again when a count changes, since a badge that loads after the
  // tab opened widens the tabs before it.
  const sections = isNativeMobileApp() ? PHONE_SECTIONS : RESOURCE_SECTIONS;
  const counts = sections.map((s) => badges[s] ?? 0).join(',');
  useEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !tab) return;
    const strip = list.getBoundingClientRect();
    const open = tab.getBoundingClientRect();
    if (open.left < strip.left) list.scrollLeft -= strip.left - open.left;
    else if (open.right > strip.right) list.scrollLeft += open.right - strip.right;
  }, [section, counts]);
  return (
    <div ref={listRef} className={styles.sectionTabs} role="tablist" aria-label="Resource sections">
      {sections.map((s) => {
        const count = badges[s] ?? 0;
        return (
          <button
            key={s}
            type="button"
            role="tab"
            id={`${baseId}-tab-${s}`}
            aria-selected={s === section}
            aria-controls={`${baseId}-panel`}
            className={s === section ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => onSelect(s)}
          >
            <span className={lib.tabLabel}>
              {SECTION_LABELS[s]}
              {/* The space keeps the spoken name "Health 4 issues to look at", not "Health4…"; the
                  flex gap does the visual spacing. */}
              {count > 0 && (
                <>
                  {' '}
                  <CountBadge
                    count={count}
                    max={99}
                    tone="accent"
                    label={BADGE_LABELS[s]?.(count)}
                  />
                </>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
