import { useEffect, type RefObject } from 'react';

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Keeps the keyboard inside a dialog drawn by hand, as the shared Modal does for its own: the dialog itself takes the
 * focus when it opens, not a button (Enter would press it), and Tab goes round inside. Give the element `tabIndex={-1}`.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const box = ref.current;
    if (!open || !box) return undefined;
    if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      // Read on every Tab: a disabled button can't take the focus, and rows come and go.
      const all = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !(el as HTMLButtonElement).disabled);
      const at = document.activeElement;
      const out = !box.contains(at) || at === box;
      const next = e.shiftKey ? (out || at === all[0]) && all[all.length - 1] : (!box.contains(at) || at === all[all.length - 1]) && all[0];
      if (!next) return;
      e.preventDefault();
      next.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ref, open]);
}
