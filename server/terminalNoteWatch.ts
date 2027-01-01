/**
 * @module terminalNoteWatch
 * Notices a note above an agent's input box (screenNote.ts), and notices when it is gone (Jan 2 2027).
 *
 * Unlike a dialog, a note comes while the agent works and prints all the time, so waiting for silence would never end.
 * It is looked for only when the output holds one of a note's own words, and while one shows it is read again after
 * output, at most every NOTE_GAP_MS: one look replays the terminal's output (50–200 ms, in slices).
 */
import type { ScreenCell } from './headlessScreen.js';
import log from './logger.js';
import { noteOnScreen, type ScreenNote } from './screenNote.js';

export interface NotedCard {
  /** Its screen can be read, and no dialog is over the box. */
  look: boolean;
  /** The note the card shows now. */
  shown: string | null;
}

export interface NoteWatchDeps {
  /** Null: no card on this terminal any more. */
  card(terminalId: string): NotedCard | null;
  read(terminalId: string): Promise<ScreenCell[][] | null>;
  show(terminalId: string, note: ScreenNote | null): void;
}

export interface NoteWatch {
  /** The terminal printed something. Called for every chunk: keep it cheap. */
  noteOutput(terminalId: string, data: string): void;
  /** Read it now: an answer was just given. */
  lookNow(terminalId: string): Promise<void>;
  forget(terminalId: string): void;
  stop(): void;
}

/** A redraw skips letters that were there already, so any one of a note's words will do. */
const NOTE_WORD_RE = /Heads|should know|Dismiss|Understood/u;
/** The note is drawn in one go; a moment later all of it is there. */
export const DRAWN_MS = 400;
export const NOTE_GAP_MS = 5_000;

export function createNoteWatch(deps: NoteWatchDeps): NoteWatch {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const readAt = new Map<string, number>();
  /**
   * Terminals to read after any output: a note shows there, or one was drawn while a dialog covered it. Kept here so a
   * chunk of output costs no look at the sessions.
   */
  const following = new Set<string>();
  /** One screen is replayed at a time. */
  let queue: Promise<void> = Promise.resolve();

  async function look(terminalId: string): Promise<void> {
    const before = deps.card(terminalId);
    if (!before) {
      following.delete(terminalId);
      return;
    }
    if (!before.look) {
      following.add(terminalId);
      return;
    }
    readAt.set(terminalId, Date.now());
    const cells = await deps.read(terminalId);
    const card = deps.card(terminalId);
    // A dialog may have opened meanwhile: it covers the note, which is back once it closes.
    if (card && !card.look) following.add(terminalId);
    if (!card?.look || !cells) return;
    const note = noteOnScreen(cells);
    if (note) following.add(terminalId);
    else following.delete(terminalId);
    if ((note?.id ?? null) !== card.shown) deps.show(terminalId, note);
  }

  function queued(terminalId: string): Promise<void> {
    queue = queue.then(() => look(terminalId)).catch((err: unknown) => {
      log.warn('note', `Reading ${terminalId.slice(0, 12)} failed: ${err instanceof Error ? err.message : String(err)}`);
    });
    return queue;
  }

  function cancel(terminalId: string): void {
    const timer = timers.get(terminalId);
    if (timer) clearTimeout(timer);
    timers.delete(terminalId);
  }

  return {
    noteOutput(terminalId, data) {
      if (timers.has(terminalId)) return;
      if (!following.has(terminalId) && !NOTE_WORD_RE.test(data)) return;
      const wait = Math.max(DRAWN_MS, (readAt.get(terminalId) ?? 0) + NOTE_GAP_MS - Date.now());
      const timer = setTimeout(() => {
        timers.delete(terminalId);
        void queued(terminalId);
      }, wait);
      timer.unref?.();
      timers.set(terminalId, timer);
    },
    lookNow(terminalId) {
      cancel(terminalId);
      return queued(terminalId);
    },
    forget(terminalId) {
      cancel(terminalId);
      following.delete(terminalId);
      readAt.delete(terminalId);
    },
    stop() {
      for (const id of [...timers.keys()]) cancel(id);
    },
  };
}
