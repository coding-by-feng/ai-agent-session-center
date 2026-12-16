/**
 * @module codexReadyWatch
 * When a just-launched Codex card can leave `connecting` early.
 *
 * Codex sends its first hook only at its first prompt, so a new Codex card used to sit in `connecting` for the
 * whole 30 s connecting timeout even though its `›` input was on screen within a second or two, and a phone
 * could not send it anything (the composer and the prompt route both refuse while `connecting`).
 *
 * This watches the terminal's live output from launch (never the replay ring: a restore prefills it with the old
 * Codex screen, and the shell echoes the launch line into it) and calls `onReady` once that output shows Codex's
 * input row, has been quiet for a moment, and `atInput` (codex holds the PTY foreground) holds. Until Dec 15 2026
 * the folder also had to be trusted; the input row on screen already rules out the trust prompt, a numbered menu.
 * Anything else keeps the 30 s path.
 *
 * Import-free on purpose: sessionStore wires the terminal in, the tests drive it with fakes.
 */

/** Codex's input prompt glyph (`› Ask Codex to do anything`). Its menus mark the chosen option with it too. */
export const CODEX_INPUT_GLYPH = '›';
export const CODEX_READY_POLL_MS = 250;
/** How long the screen must stay still before the card counts as ready. */
export const CODEX_READY_QUIET_MS = 1_500;
/** Enough of a full-screen Codex redraw (~6 KB at launch) to still hold its input row. */
export const CODEX_READY_KEEP_CHARS = 8_192;

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
/** A menu row: `› 1. Update now`, or a box to tick. */
const MENU_OPTION_RE = /^\s*(?:\d+\.|\[[ xX✓]?\])/;

/**
 * Does this output end on Codex's input row? The last `›` must not mark a numbered menu option (an update,
 * sign-in or model notice), and nothing after it may ask to press Enter.
 */
export function showsCodexInput(output: string): boolean {
  const text = output.replace(ANSI_RE, '');
  const at = text.lastIndexOf(CODEX_INPUT_GLYPH);
  if (at < 0) return false;
  const after = text.slice(at + CODEX_INPUT_GLYPH.length);
  return !MENU_OPTION_RE.test(after) && !/press\s*(?:enter|space|esc)/i.test(after);
}

/**
 * Does Codex's current screen (the rendered rows, top to bottom) show its input row (Dec 15 2026)? The connecting
 * and restore timeouts read it, so a Codex waiting at its input counts as started in any folder; a trust prompt or
 * an update menu marks its option with the same glyph and is refused by `showsCodexInput`.
 */
export function codexInputOnScreen(rows: readonly string[]): boolean {
  const text = rows.map((r) => r.trimEnd()).join('\n').trimEnd();
  return text !== '' && showsCodexInput(text);
}

export interface CodexReadyWatchDeps {
  /** Is the card still `connecting`? A hook (or the timeout) ending it first ends the watch. */
  stillConnecting: () => boolean;
  /** Codex is the PTY's foreground program (sessionStore; since Dec 15 2026 in any folder: the screen shows its input). */
  atInput: () => boolean;
  /** Listen to the terminal's output from now on; returns the unsubscribe. */
  tapOutput: (listener: (chunk: string) => void) => () => void;
  onReady: () => void;
  now?: () => number;
  pollMs?: number;
  quietMs?: number;
}

/** The cancel function, and whether the output so far ends on Codex's input row (true before any output). */
export type CodexReadyWatch = (() => void) & { showsInput(): boolean };

/** Start watching. Returns a cancel function; the watch also ends by itself once it fires or the card moves on. */
export function watchCodexReady(deps: CodexReadyWatchDeps): CodexReadyWatch {
  const now = deps.now ?? Date.now;
  const quietMs = deps.quietMs ?? CODEX_READY_QUIET_MS;
  let seen = '';
  let lastOutputAt: number | undefined;
  let stopped = false;
  const untap = deps.tapOutput((chunk) => {
    seen = (seen + chunk).slice(-CODEX_READY_KEEP_CHARS);
    lastOutputAt = now();
  });
  const timer = setInterval(() => {
    if (stopped) return;
    if (!deps.stillConnecting()) return stop();
    if (lastOutputAt === undefined || now() - lastOutputAt < quietMs) return;
    // The trust record is read last, only once the screen has settled on an input row.
    if (!showsCodexInput(seen) || !deps.atInput()) return;
    stop();
    deps.onReady();
  }, deps.pollMs ?? CODEX_READY_POLL_MS);
  // Never keeps a test file or a shutting-down server alive.
  timer.unref?.();
  function stop(): void {
    stopped = true;
    clearInterval(timer);
    untap();
  }
  return Object.assign(stop, { showsInput: () => seen === '' || showsCodexInput(seen) });
}
