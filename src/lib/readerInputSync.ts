/**
 * readerInputSync — the desktop Formatted view's composer and Claude's ❯ input box are two views of one
 * terminal (Dec 3 2026), so the text moves with the view you switch to:
 *
 *   terminal ──📖 on──▶ Formatted   take-input reads the ❯ box and clears it (server/inputBoxCapture.ts);
 *                                   its text joins the composer's draft, its images the composer's photos
 *   Formatted ──📖 off──▶ terminal  the draft is typed into the ❯ box (a bracketed paste when it has a line
 *                                   break, since a plain newline would send it) and the draft is cleared
 *
 * Text is only ever added on either side, never replaced. A refused take (a dialog up, pasted text in the
 * box, a send in flight) leaves the text in the ❯ box, where it is still seen. Claude Code terminals only:
 * take-input reads only Claude's box.
 *
 * Imported lazily by TerminalContainer at the switch: the draft store belongs to the phone chunk
 * (src/__tests__/phoneChunkBoundary.test.ts).
 */
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { takeTerminalInput } from '@/lib/takeTerminalInput';
import { writeTerminal } from '@/lib/terminalCompose';

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/** What to type into the ❯ box for `draft`: '' for nothing, a bracketed paste when it spans lines. */
export function draftKeys(draft: string): string {
  const text = draft.replace(/\s+$/, '');
  if (!text.trim()) return '';
  return /[\r\n]/.test(text) ? `${PASTE_START}${text.replace(/\r\n?/g, '\n')}${PASTE_END}` : text;
}

/**
 * One switch at a time per session (Dec 4 2026): 📖 on then off quickly used to type the still-empty draft
 * into the ❯ box and then land the taken text in the composer, now hidden. Each switch's move now starts
 * only once the session's previous one has finished. Per session, so a slow panel never holds up another.
 */
const pending = new Map<string, Promise<boolean>>();

function inTurn(sessionId: string, move: () => Promise<boolean>): Promise<boolean> {
  const before = pending.get(sessionId) ?? Promise.resolve(false);
  const next = before.then(move, move);
  pending.set(sessionId, next);
  const forget = () => {
    if (pending.get(sessionId) === next) pending.delete(sessionId);
  };
  next.then(forget, forget);
  return next;
}

/** Moves the ❯ box's text and images into the session's composer. Never throws; false when nothing moved. */
export function takeIntoDraft(terminalId: string, sessionId: string): Promise<boolean> {
  return inTurn(sessionId, () => takeNow(terminalId, sessionId));
}

async function takeNow(terminalId: string, sessionId: string): Promise<boolean> {
  const taken = await takeTerminalInput(terminalId);
  if (taken.kind !== 'text') return false;
  const store = useComposerDraftStore.getState();
  if (taken.text.trim()) store.appendToDraft(sessionId, taken.text.trim());
  if (taken.images.length > 0) store.offerImages(sessionId, taken.images);
  return true;
}

/**
 * Types the session's draft into the ❯ box. The draft is cleared only once the Mac has written it, so a
 * failed write (no connection, another device driving) leaves it in the composer. Never throws.
 */
export function draftToTerminal(terminalId: string, sessionId: string): Promise<boolean> {
  return inTurn(sessionId, () => draftNow(terminalId, sessionId));
}

async function draftNow(terminalId: string, sessionId: string): Promise<boolean> {
  const draft = useComposerDraftStore.getState().drafts[sessionId] ?? '';
  const keys = draftKeys(draft);
  if (!keys) return false;
  const written = await writeTerminal(terminalId, keys);
  if (!written.ok) return false;
  // Only what was typed goes: an edit made while the write was in flight stays.
  if ((useComposerDraftStore.getState().drafts[sessionId] ?? '') === draft) useComposerDraftStore.getState().setDraft(sessionId, '');
  return true;
}
