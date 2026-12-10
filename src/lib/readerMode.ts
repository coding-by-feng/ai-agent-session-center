/**
 * readerMode — the desktop terminal's Reader toggle, remembered per session.
 *
 * Reader shows the session's transcript as formatted Markdown (the phone Chat's
 * rows) over the terminal; the terminal itself stays mounted and laid out under it.
 */
const KEY_PREFIX = 'aasc.terminalReader.';

/**
 * Formatted is the default (Dec 3 2026): a session with nothing stored opens Formatted, and only
 * turning it off is stored ('0'). A '1' stored before then still reads as on.
 */
export function readReaderMode(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  try {
    return localStorage.getItem(KEY_PREFIX + sessionId) !== '0';
  } catch {
    return true;
  }
}

export function writeReaderMode(sessionId: string, on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY_PREFIX + sessionId);
    else localStorage.setItem(KEY_PREFIX + sessionId, '0');
  } catch {
    // Storage full or blocked: the toggle still works for this view.
  }
}

/**
 * A session re-keyed (`replacesId`: a resume, `/clear`, a fork; Dec 10 2026) keeps its view: the choice moves
 * to the new id. Without this the new id read as nothing stored, i.e. Formatted, and a terminal the user had
 * switched to jumped back to Formatted on its own. Only a stored Terminal moves; Formatted is the default.
 */
export function migrateReaderMode(oldId: string, newId: string): void {
  if (!oldId || !newId || oldId === newId) return;
  try {
    if (localStorage.getItem(KEY_PREFIX + oldId) !== '0') return;
    localStorage.setItem(KEY_PREFIX + newId, '0');
    localStorage.removeItem(KEY_PREFIX + oldId);
  } catch {
    // Storage blocked: the new id opens on the default.
  }
}

/** On <body> while any Reader is open: the kit's portaled sheets and menus get the --ph-* tokens. */
export const READER_BODY_CLASS = 'aasc-reader-tokens';

interface TypeThroughEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
  nativeEvent?: { isComposing?: boolean };
}

/**
 * Reader type-through (Nov 18 2026): a plain character typed on the chat itself (the reader
 * has focus, not the composer or a button) goes back to the terminal, typed there.
 * Shortcuts, Space (scroll), arrows and IME composition stay in Reader.
 */
export function isTypeThrough(e: TypeThroughEvent): boolean {
  if (e.target !== e.currentTarget) return false;
  if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent?.isComposing) return false;
  return e.key.length === 1 && e.key !== ' ';
}
