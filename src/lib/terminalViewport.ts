/**
 * @module terminalViewport
 * Where the terminal's view goes around a write or a fit (Nov 23 2026). The hook used to note the view's absolute
 * line before every write and scroll back to it after: right for someone reading scrollback, but a view at the
 * bottom then fell one line behind for every new line, so a working Codex's newest output and its input box slid
 * out of view ("jumps back up"). Now: a view at the bottom stays at the bottom; a view scrolled up stays on its line.
 * The auto-scroll toggle is separate and still forces the bottom.
 */

interface ViewMarker {
  readonly line: number;
  readonly isDisposed: boolean;
  dispose(): void;
}

interface ViewTerminal {
  readonly buffer: {
    readonly active: { readonly viewportY: number; readonly baseY: number; readonly cursorY: number };
  };
  scrollToLine(line: number): void;
  scrollToBottom(): void;
  /** xterm's marker: follows its line when old lines are dropped or the lines re-wrap; disposed when the line goes. */
  registerMarker(cursorYOffset?: number): ViewMarker | undefined;
}

export interface ViewMark {
  /** The view showed the last screen (xterm's own "at the bottom"). */
  readonly atBottom: boolean;
  /** Its absolute top line when marked (used only if no marker could be placed). */
  readonly viewportY: number;
  /**
   * Dec 17 2026: a view scrolled up is held by its TEXT, not its line number. The number stops naming the
   * same text once the scrollback is full (xterm drops the oldest line per new one: the view crept through
   * the output) or a width change re-wraps the lines (a narrower panel sent the view to the middle).
   */
  readonly marker: ViewMarker | null;
}

/** Note where the view is, before a write or a fit. */
export function markView(term: ViewTerminal): ViewMark {
  const { viewportY, baseY, cursorY } = term.buffer.active;
  const atBottom = viewportY >= baseY;
  // registerMarker takes an offset from the cursor's absolute line (baseY + cursorY).
  const marker = atBottom ? null : (term.registerMarker(viewportY - (baseY + cursorY)) ?? null);
  return { atBottom, viewportY, marker };
}

/**
 * Put the view back: at the bottom if it was there; else on the text it showed. When that text is gone
 * (cleared, or dropped off the top of a full scrollback) the view goes to the bottom. Never moves a view that is right.
 */
export function restoreView(term: ViewTerminal, mark: ViewMark): void {
  const { viewportY, baseY } = term.buffer.active;
  const { marker } = mark;
  if (mark.atBottom) {
    if (viewportY !== baseY) term.scrollToBottom();
    return;
  }
  if (marker) {
    const gone = marker.isDisposed || marker.line < 0;
    const line = marker.line;
    marker.dispose();
    if (gone) {
      if (viewportY !== baseY) term.scrollToBottom();
    } else if (viewportY !== line) {
      term.scrollToLine(line);
    }
    return;
  }
  if (viewportY !== mark.viewportY) term.scrollToLine(mark.viewportY);
}
