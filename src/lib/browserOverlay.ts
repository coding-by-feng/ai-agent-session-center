// browserOverlay.ts — when the session browser's native page must step aside (Dec 14 2026).
//
// The desktop app lays a session's page (a WebContentsView, electron/browserInstances.ts) OVER the BROWSER tab's
// stage. A native view paints above every DOM element, so an open dialog, menu or list anywhere in the window would
// be hidden under the page. While one is open, BrowserTabNative takes the page off the window and shows the stage.
// Tooltips don't count: they are small, brief, and would make the page blink.

const OVERLAY_SELECTOR = [
  '[aria-modal="true"]',
  'dialog[open]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-floating-overlay]',
].join(',');

/** Is a dialog, menu or list open somewhere outside `own` (the BROWSER tab itself)? */
export function overlayOpen(doc: Document, own: Element | null): boolean {
  for (const el of doc.querySelectorAll(OVERLAY_SELECTOR)) {
    if (own && own.contains(el)) continue;
    if ((el as HTMLElement).hidden) continue;
    return true;
  }
  return false;
}

export interface StageRect { x: number; y: number; width: number; height: number }

/** The stage's rectangle for the native page, or null when it has no area to show it in. */
export function stageRect(el: Element | null): StageRect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
}

export const sameRect = (a: StageRect | null, b: StageRect | null): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
