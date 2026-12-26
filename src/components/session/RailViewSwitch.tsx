/**
 * RailViewSwitch — List or Card for the left rail's sessions (Dec 27 2026), in its heading. In a narrow rail CSS draws
 * only the look you can switch to (.railViewSwitch in DetailPanel.module.css), so a click there hides the button it was
 * on: keyboard focus moves to the one that took its place.
 */
import { useLayoutEffect, useRef } from 'react';
import ViewModeSwitch from '@/components/ui/ViewModeSwitch';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function RailViewSwitch() {
  const mode = useUiStore((s) => s.cardDisplayMode);
  const setMode = useUiStore((s) => s.setCardDisplayMode);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const had = document.activeElement;
    if (!(had instanceof HTMLElement) || !ref.current?.contains(had) || had.getClientRects().length > 0) return;
    ref.current.querySelector<HTMLElement>('button[aria-pressed="false"]')?.focus();
  }, [mode]);
  return (
    <span ref={ref} className={styles.railViewSwitch}>
      <ViewModeSwitch value={mode} onChange={setMode} ariaLabel="Session list view" />
    </span>
  );
}
