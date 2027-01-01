/**
 * @module answerNote
 * Presses the digit that answers a note above an agent's input box (screenNote.ts, Jan 2 2027).
 *
 * The same digit means something else a moment later: in a permission prompt `1` is "Yes", and in a box that holds text
 * it is one more character. So the screen is read straight before the key, and the key goes only to the very note the
 * person answered, above an empty box. A digit that ended up in the box after all is taken out again.
 */
import type { ScreenCell } from './headlessScreen.js';
import { inputBoxOnScreen } from './promptOnScreen.js';
import { noteOnScreen } from './screenNote.js';

export type NoteAnswerResult =
  /** The note is gone, or shows its next part. */
  | 'answered'
  /** It is not the note the person saw, or a dialog is open: nothing was pressed. */
  | 'changed'
  /** There is text in the input box: nothing was pressed. */
  | 'box-in-use'
  /** The note stayed as it was. */
  | 'stuck'
  | 'no-terminal';

export interface AnswerNoteDeps {
  read(terminalId: string): Promise<ScreenCell[][] | null>;
  /** By its session's state, no dialog is open there. Asked right before the key. */
  mayPress(terminalId: string): boolean;
  /** False when the terminal, or the agent in it, is gone. */
  write(terminalId: string, data: string): boolean;
  wait(ms: number): Promise<void>;
}

const BACKSPACE = '\x7f';
const LOOK_EVERY_MS = 150;
const ANSWER_WAIT_MS = 3_000;

export async function answerNote(terminalId: string, noteId: string, key: string, deps: AnswerNoteDeps): Promise<NoteAnswerResult> {
  const cells = await deps.read(terminalId);
  if (!cells) return 'no-terminal';
  const note = noteOnScreen(cells);
  if (note?.id !== noteId || !note.options.some((o) => o.key === key) || !deps.mayPress(terminalId)) return 'changed';
  if (!note.ready) return 'box-in-use';
  // What a closed dialog left there may stand in an empty box (screenNote.ts), and the digit beside it.
  const typedIn = `${inputBoxOnScreen(cells)?.text ?? ''}${key}`;
  if (!deps.write(terminalId, key)) return 'no-terminal';

  for (let waited = 0; waited < ANSWER_WAIT_MS; waited += LOOK_EVERY_MS) {
    await deps.wait(LOOK_EVERY_MS);
    const now = await deps.read(terminalId);
    if (!now) return 'no-terminal';
    if (noteOnScreen(now)?.id === noteId) continue;
    // Gone because its digit was typed? Then the box holds it.
    if (inputBoxOnScreen(now)?.text !== typedIn) return 'answered';
    break;
  }
  const after = await deps.read(terminalId);
  if (after && inputBoxOnScreen(after)?.text === typedIn && deps.mayPress(terminalId)) deps.write(terminalId, BACKSPACE);
  return 'stuck';
}
