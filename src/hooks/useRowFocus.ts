/**
 * useRowFocus — keep the keyboard's place in the queue when the focused prompt leaves it (Dec 24 2026).
 *
 * Send takes a prompt off its list a second later, and the focus with it: the next Tab would start at the top of the
 * page. The prompt that took its place gets the focus instead. The row does, not its Send: a second press of Enter
 * must not send that one too.
 */
import { useLayoutEffect, useRef, type FocusEvent } from 'react';

const ROW = '[data-queue-item]';

/** Spread it on an element around the rows (`data-queue-item`, side by side in one parent). */
export function useRowFocus(): { onFocus: (e: FocusEvent) => void; onBlur: () => void } {
  const place = useRef<{ row: Element; list: Element; index: number } | null>(null);
  // After every render: a row that goes tells nobody.
  useLayoutEffect(() => {
    const was = place.current;
    if (!was || was.row.isConnected) return;
    place.current = null;
    const rows = [...was.list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(ROW));
    const next = rows[Math.min(was.index, rows.length - 1)];
    // Something else took the focus meanwhile: a dialog, another box.
    if (!next || (document.activeElement && document.activeElement !== document.body)) return;
    if (!next.hasAttribute('tabindex')) next.tabIndex = -1;
    next.focus({ preventScroll: true });
  });
  return {
    onFocus: (e) => {
      const row = (e.target as Element).closest(ROW);
      const list = row?.parentElement;
      place.current = row && list ? { row, list, index: [...list.children].filter((el) => el.matches(ROW)).indexOf(row) } : null;
    },
    onBlur: () => { place.current = null; },
  };
}
