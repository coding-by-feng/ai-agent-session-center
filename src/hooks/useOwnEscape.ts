import { useEffect } from 'react';

/** On whatever is open and closes itself with Escape: a panel around it leaves that key press alone (CallFocusPanel). */
export const OWN_ESCAPE = { 'data-own-escape': '' } as const;
export const OWN_ESCAPE_SELECTOR = '[data-own-escape]';

/** Escape closes this and nothing behind it. A dialog over it goes first. */
export function useOwnEscape(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
}
