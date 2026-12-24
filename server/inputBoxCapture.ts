/**
 * @module inputBoxCapture
 * Takes the text out of Claude Code's input box, for the queue's "take the text from Claude's input
 * box" button (Nov 13 2026). The point is dictation: the user holds Space in the terminal, Claude's
 * own voice feature types the transcript into its ❯ box, and one click moves it into the queue
 * compose box, where the user checks it and clicks ADD. Nothing is added or sent here.
 *
 *   ───────────────────────── Phonedesk ─    ← top rule, with the session's -n name (2.1.325)
 *   ❯ fix the queue so a paused item can     ← typed / dictated text (not dim): taken
 *     be edited without losing its schedule
 *   ──────────────────────────────────────
 *     ⏸ manual mode on                        ← footer: a few rows, never a ❯ row
 *
 * **Read off the screen.** No hook or API carries the unsent input, so the box is read from the
 * terminal's output ring (headlessScreen.ts), like the next-prompt suggestion. Dim cells are left
 * out: Claude draws its placeholder hint and its suggested next prompt dim in the same box.
 *
 * **Only the live box, at the bottom.** The box must be the lowest rule-❯-rule group with nothing
 * but a short footer under it. A permission or question dialog replaces the box (its options are
 * ❯ rows); searching further up would find a leftover copy of an old box, take an already-sent
 * prompt, and send Ctrl+U into the dialog, wiping what the user typed there.
 *
 * **Joining rows.** Ink draws every row itself, so a wrap and a Shift+Enter line break look alike,
 * and rows join with one space. Two exceptions join with none: CJK on either side, and a token
 * broken mid-way. Claude's wrap moves a word that fits to the next row and breaks only a token
 * longer than a whole row, so a break is mid-token when the row is full (it reaches the box's right
 * edge, RIGHT_MARGIN cells in) and the two fragments together are wider than a row. A word that
 * just fills its row is full too, but it and the next word fit a row, so they keep their space.
 *
 * **Cleared with Ctrl+U** (pinned with a tmux probe on Claude Code 2.1.323): one press deletes to the
 * start of the visual row, and on an empty row it deletes the line break, so 2×rows presses clear any
 * box; extra presses on an empty box do nothing, and Claude offers Ctrl+Y to paste the text back.
 * Not Ctrl+C (it interrupts a working turn, and a second press exits) and not Esc Esc (it opens the
 * rewind menu on an empty box). In small runs, looking again after each (Dec 24 2026): Claude Code 2.1.357
 * takes 124 presses in one write for a paste and clears nothing, so a tall box used to stay full.
 *
 * **Never inside a send.** A queue send writes its text, waits (1–5 s), then writes Enter. A take in
 * that gap would move the queued prompt here and leave the Enter to submit an empty box, while the
 * queue records it as sent. `noteTerminalWrite` (fed by POST /terminals/:id/write) remembers a text
 * write with no Enter after it, and the take refuses until the Enter comes or SEND_PENDING_MS pass.
 *
 * **Images AASC attached move with the text** (Nov 28 2026). A Cmd+V or 📎 into the AASC terminal saves
 * the file and types its path; Claude shows it as `[Image #N]`, so the picture is not on screen. AASC
 * typed that path, though: `noteTypedInput` (fed by the socket's terminal_input and by /write) keeps
 * what was typed since the last Enter, and the take pairs the box's placeholders with the image paths
 * found there, by count and order. Claude numbers images per conversation (#5 in a fresh box), so #N
 * is not an index. The images come back as attachments and the placeholders leave the text. When the
 * counts differ or a file is gone, it refuses. Since Dec 2 2026 that pairing is only the fallback: Claude
 * keeps each image under its #N (claudeImageCache.ts), which holds after a deleted image, an Enter that only
 * picked a command, a recalled prompt, and Claude's own Ctrl+V. Those all used to refuse. `[Pasted text #N]` is always refused: AASC can't recover that text.
 */
import type { ScreenCell } from './headlessScreen.js';
import { PROMPT_RE, RULE_RE, TOP_RULE_RE, isHintUnderCursor, readBoxFooter } from './claudeInputBoxRules.js';
import { inputBoxOnScreen } from './promptOnScreen.js';
/** Claude's stand-in for pasted text: the text itself is not on screen and AASC can't recover it. */
const PASTE_RE = /\[Pasted text #\d+[^\]]*\]/;
/** Claude's stand-in for an image, and a run of them with the spaces around it (for removal). */
const IMAGE_RE = /\[Image #\d+[^\]]*\]/g;
const IMAGE_RUN_RE = /(?: ?\[Image #\d+[^\]]*\])+ ?/g;
/** Image files the take can carry into the queue. */
const IMAGE_EXT = '(?:png|jpe?g|gif|webp)';
/** What was typed since the last Enter is kept up to this many characters (the newest). */
const TYPED_CAP = 16 * 1024;
/** CJK scripts, written without spaces between words. */
const CJK_RE = /[぀-ヿ㐀-䶿一-鿿가-힯＀-￯]/u;
/** Blank cells Claude leaves right of the box's text (Claude Code 2.1.323, 100 columns). */
const RIGHT_MARGIN = 2;
/** A long dictation fills many rows; a box taller than this is not Claude's input box. */
const MAX_BOX_ROWS = 60;
/** Claude's "delete to start of line". */
const CTRL_U = '\x15';
/** The most presses in one write: 48 still clear, 124 read as a paste (Claude Code 2.1.357). */
const CLEAR_RUN_MAX = 32;
/** How often a box that still holds text is cleared again: 8 runs clear about 120 rows. */
const CLEAR_RUNS = 8;
/** Time for Claude to redraw the box after the Ctrl+U burst. */
const CLEAR_SETTLE_MS = 400;
/** The longest a send waits between its text and its Enter (10 images ≈ 5.2 s), with margin. */
export const SEND_PENDING_MS = 8_000;

export interface InputBoxReading {
  /** The typed text; '' when the box is empty. */
  text: string;
  /** How many screen rows the box's text spans. */
  rows: number;
}

const textOf = (cells: readonly ScreenCell[]): string => cells.map((c) => c.ch).join('');
/** The row's typed characters: dim cells (hint, suggestion) become blanks. */
const typedOf = (cells: readonly ScreenCell[]): string => cells.map((c) => (c.dim ? ' ' : c.ch)).join('');
const isBlank = (cells: readonly ScreenCell[]): boolean => textOf(cells).trim() === '';

interface BoxLine {
  text: string;
  /** The text reaches the box's right edge. */
  full: boolean;
  /** How many cells of text a row of the box holds. */
  width: number;
}

const lastWord = (t: string): string => t.slice(t.lastIndexOf(' ') + 1);
const firstWord = (t: string): string => t.split(' ', 1)[0];

/** The rows' text: one space between rows, none after a mid-token break or beside CJK. */
function joinRows(lines: readonly BoxLine[]): string {
  return lines.reduce(
    (acc, line) => {
      const text = line.text.trim();
      if (!text) return acc;
      if (!acc.prev) return { out: text, prev: { ...line, text } };
      const midToken = acc.prev.full && lastWord(acc.prev.text).length + firstWord(text).length > acc.prev.width;
      const cjk = CJK_RE.test(acc.out.slice(-1)) || CJK_RE.test(text[0]);
      return { out: acc.out + (midToken || cjk ? '' : ' ') + text, prev: { ...line, text } };
    },
    { out: '', prev: null as BoxLine | null },
  ).out;
}

/**
 * The text in the live input box at the bottom of a rendered screen, or null when the bottom of the
 * screen is not Claude's input box (a dialog replaced it, the box is taller than the screen, or
 * another program is showing). Pure.
 */
export function parseInputBox(rows: readonly ScreenCell[][]): InputBoxReading | null {
  let close = rows.length - 1;
  while (close >= 0 && !RULE_RE.test(textOf(rows[close]))) close--;
  if (close < 2) return null;
  if (!readBoxFooter(rows.slice(close + 1).map(textOf))) return null;

  let top = close - 1;
  // The top rule may carry the session's name (claudeInputBoxRules.ts); the bottom one never does.
  while (top >= 0 && close - top <= MAX_BOX_ROWS + 1 && !TOP_RULE_RE.test(textOf(rows[top]))) top--;
  if (top < 0 || top === close - 1 || !TOP_RULE_RE.test(textOf(rows[top]))) return null;
  const first = textOf(rows[top + 1]);
  if (!PROMPT_RE.test(first)) return null;

  const glyph = PROMPT_RE.exec(first)?.[0].length ?? 0;
  if (close - top === 2 && isHintUnderCursor(rows[top + 1].slice(glyph))) return { text: '', rows: 1 };
  const lines: BoxLine[] = rows.slice(top + 1, close).map((cells, i) => {
    const typed = typedOf(cells);
    const lastCell = typed.trimEnd().length - 1;
    return {
      text: i === 0 ? typed.slice(glyph) : typed,
      full: lastCell >= cells.length - 1 - RIGHT_MARGIN,
      width: cells.length - glyph - RIGHT_MARGIN,
    };
  });
  return { text: joinRows(lines), rows: lines.length };
}

/** The Ctrl+U run for a box of `rows` screen rows; a tall box takes several (`clearInputBox`). */
export function clearKeysFor(rows: number): string {
  return CTRL_U.repeat(Math.min(Math.max(1, rows) * 2 + 2, CLEAR_RUN_MAX));
}

/**
 * Empty the input box (Claude's or Codex's), looking after each run of presses. True once it is empty; false when it
 * still holds text after CLEAR_RUNS, or no input box is on screen (then nothing is written: a dialog would take the keys).
 * `seen` is the box as the caller has just read it.
 */
export async function clearInputBox(
  terminalId: string,
  deps: Pick<InputBoxDeps, 'readScreen' | 'write' | 'wait'>,
  seen?: InputBoxReading,
): Promise<boolean> {
  const read = async (): Promise<InputBoxReading | null> => {
    const screen = await deps.readScreen(terminalId);
    return screen ? inputBoxOnScreen(screen) : null;
  };
  for (let run = 0, box = seen ?? await read(); ; run++, box = await read()) {
    if (!box) return false;
    if (box.text === '') return true;
    if (run >= CLEAR_RUNS) return false;
    deps.write(terminalId, clearKeysFor(box.rows));
    await deps.wait(CLEAR_SETTLE_MS);
  }
}

// ---------------------------------------------------------------------------
// Sends in flight: a text write waiting for its Enter.
// ---------------------------------------------------------------------------

const pendingSend = new Map<string, number>();

/** Is this write the text half of a send (printable text, not a key or escape sequence)? */
function isTextWrite(data: string): boolean {
  return !data.startsWith('\x1b') && /[^\x00-\x1f\x7f]/.test(data);
}

/** Record a write to the terminal through POST /terminals/:id/write. */
export function noteTerminalWrite(terminalId: string, data: string, now = Date.now()): void {
  if (data.includes('\r')) {
    pendingSend.delete(terminalId);
    return;
  }
  if (isTextWrite(data)) pendingSend.set(terminalId, now);
}

/** Has text been written to this terminal recently with no Enter after it? */
export function isSendPending(terminalId: string, now = Date.now()): boolean {
  const at = pendingSend.get(terminalId);
  if (at === undefined) return false;
  if (now - at >= SEND_PENDING_MS) {
    pendingSend.delete(terminalId);
    return false;
  }
  return true;
}

/** Forget a terminal (closed) or everything (tests). */
export function forgetTerminalWrites(terminalId?: string): void {
  if (terminalId === undefined) pendingSend.clear();
  else pendingSend.delete(terminalId);
}

// ---------------------------------------------------------------------------
// What was typed since the last Enter: where the images AASC attached are named.
// ---------------------------------------------------------------------------

const typedSinceEnter = new Map<string, string>();
/** Bracketed pastes: an Enter inside one is a line of the paste, not a send. */
const BRACKETED_PASTE_RE = /\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g;

/** Does this input end the prompt (an Enter that is not Alt+Enter and not inside a paste)? */
function submits(data: string): boolean {
  return /(?<!\x1b)\r/.test(data.replace(BRACKETED_PASTE_RE, ''));
}

/** Record input typed into a terminal (socket keystrokes and pastes, and POST /terminals/:id/write). */
export function noteTypedInput(terminalId: string, data: string): void {
  // The held Space of a dictation: thousands of them would push an image's path out of the cap.
  if (/^ +$/.test(data)) return;
  if (submits(data)) {
    typedSinceEnter.delete(terminalId);
    return;
  }
  const next = (typedSinceEnter.get(terminalId) ?? '') + data;
  typedSinceEnter.set(terminalId, next.length > TYPED_CAP ? next.slice(-TYPED_CAP) : next);
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The image files under `roots` named in what was typed since the last Enter, oldest first. Pure but for the map. */
export function typedImagePaths(terminalId: string, roots: readonly string[]): string[] {
  const typed = typedSinceEnter.get(terminalId);
  if (!typed || roots.length === 0) return [];
  const re = new RegExp(`(?:${roots.map(escapeRe).join('|')})[\\\\/][^\\s'"\\x00-\\x1f]*?\\.${IMAGE_EXT}(?![\\w.])`, 'gi');
  return typed.match(re) ?? [];
}

/**
 * Is there typed text since the last Enter that is still in the box (Dec 2 2026: the CLI-update restart
 * must not throw away a half-written prompt)? Escape sequences are dropped and backspaces applied, so
 * text typed and then deleted does not count; a paste counts as text.
 */
export function hasTypedSinceEnter(terminalId: string): boolean {
  const typed = typedSinceEnter.get(terminalId);
  if (!typed) return false;
  const plain = typed.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b./g, '');
  let left = 0;
  for (const ch of plain) {
    if (ch === '\x7f' || ch === '\b') left = Math.max(0, left - 1);
    else if (ch >= ' ') left += 1;
  }
  return left > 0;
}

/** Forget a terminal's typed input (closed, or its box was taken) or everything (tests). */
export function forgetTypedInput(terminalId?: string): void {
  if (terminalId === undefined) typedSinceEnter.clear();
  else typedSinceEnter.delete(terminalId);
}

// ---------------------------------------------------------------------------
// The take.
// ---------------------------------------------------------------------------

export interface InputBoxDeps {
  /** The terminal's screen, rendered; null once the terminal is gone or has no output. */
  readScreen(terminalId: string): Promise<ScreenCell[][] | null>;
  write(terminalId: string, data: string): void;
  wait(ms: number): Promise<void>;
  /** Is Claude (or another agent CLI) the terminal's foreground program? */
  agentInFront(terminalId: string): boolean;
  /** Is a send's Enter still to come (`isSendPending`)? */
  sendPending(terminalId: string): boolean;
  /** The image files AASC typed into this terminal since its last Enter (`typedImagePaths`). */
  typedImages(terminalId: string): string[];
  /** One of those files as a queue attachment, or null when it is gone or not allowed. */
  loadImage(path: string): Promise<TakenImage | null>;
  /** Image `n` of the conversation in this terminal, from Claude's own files (claudeImageCache.ts). */
  claudeImage?(terminalId: string, n: number): Promise<TakenImage | null>;
}

/** An image moved with the text: the queue box's attachment shape (`QueueImageAttachment`). */
export interface TakenImage {
  name: string;
  dataUrl: string;
}

export type TakeRefusal = 'no-terminal' | 'no-input-box' | 'not-agent' | 'send-in-progress' | 'has-paste' | 'unknown-image';

export type TakeInputResult =
  | { ok: true; text: string; cleared: boolean; images: TakenImage[] }
  | { ok: false; reason: TakeRefusal };

/**
 * The images behind the box's `[Image #N]` placeholders, or null when they can't all be recovered.
 * A typed path still shown literally in the box is text, not a placeholder, so it is left out.
 */
async function imagesFor(terminalId: string, text: string, deps: InputBoxDeps): Promise<TakenImage[] | null> {
  const numbers = (text.match(IMAGE_RE) ?? []).map((m) => Number(/\d+/.exec(m)?.[0]));
  const placeholders = numbers.length;
  if (placeholders === 0) return [];
  // Claude's own file for the number shown: exact. All or none, so the two sources are never mixed.
  const own = await Promise.all(numbers.map(async (n) => (await deps.claudeImage?.(terminalId, n)) ?? null));
  if (own.every((i): i is TakenImage => i !== null)) return own;
  const paths = deps.typedImages(terminalId).filter((p) => !text.includes(p));
  if (paths.length !== placeholders) return null;
  const images = await Promise.all(paths.map((p) => deps.loadImage(p)));
  return images.every((i): i is TakenImage => i !== null) ? images : null;
}

/**
 * Read the input box, clear it, and confirm it is empty. Writes nothing unless everything in the box
 * can be moved and it is safe to type: the agent is in front, no send is between its text and its
 * Enter, the box holds no pasted text, and every image placeholder is an image AASC typed (whose file
 * is read before the box is cleared). `cleared: false` means the box still holds text after the clear.
 */
export async function takeInputBox(terminalId: string, deps: InputBoxDeps): Promise<TakeInputResult> {
  if (deps.sendPending(terminalId)) return { ok: false, reason: 'send-in-progress' };
  const screen = await deps.readScreen(terminalId);
  if (!screen) return { ok: false, reason: 'no-terminal' };
  if (!deps.agentInFront(terminalId)) return { ok: false, reason: 'not-agent' };
  const box = parseInputBox(screen);
  if (!box) return { ok: false, reason: 'no-input-box' };
  if (!box.text) return { ok: true, text: '', cleared: true, images: [] };
  if (PASTE_RE.test(box.text)) return { ok: false, reason: 'has-paste' };
  const images = await imagesFor(terminalId, box.text, deps);
  if (!images) return { ok: false, reason: 'unknown-image' };
  const cleared = await clearInputBox(terminalId, deps, box);
  // Its images now belong to the queue box: a later take must not pair them with new placeholders.
  if (cleared) forgetTypedInput(terminalId);
  const text = images.length ? box.text.replace(IMAGE_RUN_RE, ' ').trim() : box.text;
  return { ok: true, text, cleared, images };
}

/**
 * Peek at the input box without touching it (Dec 4 2026): the queue box offers its text as a suggestion
 * (Tab takes it, through `takeInputBox`). '' when the box is empty or not Claude's on screen.
 */
export async function peekInputBox(
  terminalId: string,
  deps: Pick<InputBoxDeps, 'readScreen' | 'agentInFront'>,
): Promise<string> {
  if (!deps.agentInFront(terminalId)) return '';
  const screen = await deps.readScreen(terminalId);
  const box = screen ? parseInputBox(screen) : null;
  return box?.text ?? '';
}
