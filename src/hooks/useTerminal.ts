/**
 * useTerminal hook manages xterm.js terminal lifecycle.
 * Handles creation, attachment, resize, and relay via WebSocket or
 * Electron IPC (VS Code-style direct PTY transport).
 * Ported from public/js/terminalManager.js.
 */
import { useRef, useCallback, useEffect, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { CanvasAddon } from '@xterm/addon-canvas';
import { SearchAddon } from '@xterm/addon-search';
import { terminalTypography } from '@/components/terminal/themes';
import { createKeyBurst, type KeyBurst } from '@/lib/keyBurst';
import { phoneTerminalTheme } from '@/lib/phoneThemes';
import { useUiStore } from '@/stores/uiStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useWsStore } from '@/stores/wsStore';
import { installAltScreenMouseReset } from '@/lib/terminalMouseReset';
import { createPtyResizeSettler, type PtyResizeSettler } from '@/lib/ptyResizeSettle';
import { fileLinkProvider } from '@/lib/terminalFileLinks';
import { createTerminalLinkHandler, openTerminalUrl, TERMINAL_LINK_HANDLER } from '@/lib/terminalLinkHandler';
import { linkTarget, resolvedLinkTarget, type LinkTarget } from '@/lib/filePathLink';
import { resolveFileRef } from '@/lib/fileRefResolve';
import {
  resolveRenderCols,
  resolveFit,
  mayDrivePtyGeometry,
  defaultWidthMode,
  FIT_MIN_FONT_PX,
  type FitDecision,
  type TerminalWidthMode,
} from '@/lib/terminalGeometry';
import { useIsMobile, useIsNativeMobileApp } from '@/lib/platform';
import { logicalLineAt, locateBookmark, rowAtOffset } from '@/lib/terminalBookmarks';
import { isPasteKey, readPasteData, stripTrailingNewlines } from '@/lib/terminalPaste';
import { showToast } from '@/components/ui/ToastContainer';
import { attachTerminalFiles } from '@/lib/terminalFiles';
import { isMac } from '@/lib/shortcutKeys';
import { TERMINAL_SEARCH_HIGHLIGHT_LIMIT, isTerminalFindKey } from '@/lib/terminalSearch';
import type { CaretContext, CaretRect } from '@/lib/terminalCommandTrigger';
import { grantEchoCredit, takeEchoCredit, type EchoCredit } from '@/lib/echoFastPath';
import { createTypingProbe, isTypingProbeEnabled, type TypingProbe } from '@/lib/typingProbe';
import { markView, restoreView } from '@/lib/terminalViewport';
import { holdTerminal, releaseTerminal } from '@/lib/terminalSocketHolds';
import { mergeTerminalChunks, terminalPayloadBytes } from '@/lib/terminalFrame';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ActiveTerminal {
  terminalId: string;
  term: Terminal;
  fitAddon: FitAddon;
  /** Find-in-terminal (Nov 6 2026); null if the addon failed to load. */
  searchAddon: SearchAddon | null;
  resizeObserver: ResizeObserver;
  /** Sends a window resize to the PTY only once the size has settled (ptyResizeSettle.ts, Nov 18 2026). */
  ptyResize: PtyResizeSettler;
  /** Keys typed faster than the server takes them, sent in groups (keyBurst.ts). */
  keys: KeyBurst;
  /** Watches container visibility so we can refit+repaint when the tab is switched
   *  back to terminal. Without this, xterm's canvas stays blank because
   *  display:none → display:flex doesn't reliably trigger a useful ResizeObserver
   *  callback (dimensions may already match the cached canvas size). */
  visibilityObserver?: IntersectionObserver;
  /** True after fitAddon.fit() has run and layout is stable */
  layoutReady: boolean;
  /** Saved scroll offset (lines from bottom) to restore after buffer flush.
   *  Set during attach, cleared after scroll is applied. Prevents premature
   *  scroll saves (viewportY=0 on empty terminal) from overriding the position. */
  pendingScrollRestore?: number;
}

interface UseTerminalOptions {
  /** WebSocket instance for relay */
  ws: WebSocket | null;
  /** An explicit palette for the phone sheet. Otherwise follow Appearance. */
  palette?: ITheme;
  /** Project root path — enables clickable file paths in terminal output */
  projectPath?: string;
  /** ⌘F (Ctrl+F off a Mac) pressed inside this terminal: open its find bar. */
  onFindRequest?: () => void;
  /** The SSH host of this terminal's session, if any: files are refused on another host (lib/terminalFiles.ts). */
  sshHost?: string | null;
  /**
   * Another computer's terminal, in this window's remote panel (Dec 3 2026). Its file paths and any file pasted in
   * belong to that computer, so paths don't link and pasted files or images aren't uploaded here; text pastes as usual.
   */
  remote?: boolean;
}

interface UseTerminalReturn {
  containerRef: React.RefObject<HTMLDivElement | null>;
  attach: (terminalId: string) => void;
  detach: () => void;
  isAttached: boolean;
  activeTerminalId: string | null;
  terminalClosed: { terminalId: string; reason: string } | null;
  toggleFullscreen: () => void;
  isFullscreen: boolean;
  sendEscape: () => void;
  sendArrowUp: () => void;
  sendArrowDown: () => void;
  sendEnter: () => void;
  /** Write raw keys to the active terminal without focusing it: the phone's key
   *  bar (AASC-18), where focusing xterm would raise the on-screen keyboard. */
  sendKeys: (data: string) => void;
  pasteToTerminal: () => void;
  /** Upload files (the toolbar's 📎) and type their saved paths at the prompt (Nov 26 2026). */
  attachFiles: (files: File[]) => Promise<void>;
  refitTerminal: () => void;
  /** Output for a terminal: base64 text from a JSON message, or the bytes of a binary frame. */
  handleTerminalOutput: (terminalId: string, data: string | Uint8Array) => void;
  /** The server's `terminal_probe` reply (typing probe, dev flag only). */
  handleTerminalProbe: (terminalId: string, id: number, serverMs: number) => void;
  /** Server-reported PTY width; drives pan mode. */
  handleTerminalGeometry: (terminalId: string, cols: number) => void;
  /** 'pan' renders at the PTY's width and scrolls horizontally; 'wrap' fits
   *  the container and soft-wraps; 'fit' (the phone app, AASC-45) renders the
   *  PTY's width with the font shrunk to fit. Local-only — never resizes the PTY. */
  widthMode: TerminalWidthMode;
  setWidthMode: (mode: TerminalWidthMode) => void;
  /** In fit mode, what it settled on (the font, or a fall-back to panning); else null. */
  fitState: FitDecision | null;
  /** The text size a phone reads at (A− / A+). Undefined until one is chosen:
   *  the terminal keeps the size it opened with, as the desktop always does. */
  textSize: number | undefined;
  setTextSize: (px: number) => void;
  /** `sync`: the stream and position the server's `terminal_ready` named, which a reconnect resumes from. */
  handleTerminalReady: (terminalId: string, sync?: { stream?: unknown; offset?: unknown }) => void;
  handleTerminalClosed: (terminalId: string, reason?: string) => void;
  /** Move the xterm element to a different container (e.g. for fullscreen) */
  reparent: (container: HTMLElement) => void;
  scrollToBottom: () => void;
  /** Clear terminal display and replay buffered output from the server. */
  refreshOutput: () => void;
  /** The toolbar's "Clear output": asks the server to forget this terminal's
   *  output (its replay ring) and tell every device; clears locally only when
   *  there is no socket to ask. Writes nothing to the PTY. */
  clearOutput: () => void;
  /** The server's `terminal_cleared`: clear this terminal's screen and scrollback. */
  handleTerminalCleared: (terminalId: string) => void;
  scrollPageUp: () => void;
  scrollPageDown: () => void;
  /** Scroll terminal to the given buffer line. */
  scrollToLine: (line: number) => void;
  /** Scroll to bookmark and briefly highlight the original selection. */
  /** Whether auto-scroll-to-bottom on new output is enabled. */
  autoScrollEnabled: boolean;
  /** Toggle auto-scroll-to-bottom on new output. */
  toggleAutoScroll: () => void;
  /** Read plain text from the terminal buffer. Returns current bottom baseY and the text of the last `lines` absolute lines (or all lines since `sinceAbsLine` if provided). */
  readRecentText: (options?: { lines?: number; sinceAbsLine?: number }) => { text: string; absBottom: number };
  /** Absolute buffer row + viewport-fixed pixel position under a given clientY,
   *  or null when there's no terminal, the point is outside the rendered rows,
   *  or that row has nothing worth speaking. */
  /** Full text of a buffer row, with soft-wrapped continuation rows merged into one logical line. */
  /** The logical line under a point on screen (a phone's long-press bookmark,
   *  AASC-20), or null off the rows or on a blank line. */
  lineAtClientY: (clientY: number) => { line: number; text: string } | null;
  /** Scroll to a bookmarked line, found by its text near where it was, and mark
   *  it for a moment. False when the line is no longer in the scrollback. */
  revealLine: (bookmark: { line: number; text: string }) => boolean;
  /** Get the current xterm text selection (if any). Returns null when no selection. */
  getXtermSelection: () => string | null;
  /** True when xterm currently has a non-empty selection. */
  hasXtermSelection: () => boolean;
  /** How many times xterm's selection has changed: equal before and after a gesture means it left it alone. */
  getSelectionSeq: () => number;
  /** Route typed input through `tap` first (the terminal's `/` list); null removes it. */
  setInputTap: (tap: TerminalInputTap | null) => void;
  /** The caret cell on screen, or null when it is scrolled out of view or nothing is attached. */
  getCaretRect: () => CaretRect | null;
  /** The attached terminal's search addon (find-in-terminal), or null. Changes with `activeTerminalId`. */
  getSearchAddon: () => SearchAddon | null;
  /** The attached xterm, or null. Changes with `activeTerminalId`. For overlays that add their own
   *  listeners (`LocalEchoOverlay`); they must never write to it. */
  getTerminal: () => Terminal | null;
  /** Put the keyboard back in the terminal (the find bar's Esc / close). */
  focusTerminal: () => void;
  /** Drop the terminal's selection: the search addon leaves its last match selected. */
  clearXtermSelection: () => void;
}

/**
 * Sees the user's typing before the PTY does. Only one at a time: the
 * terminal's `/` command list (TerminalCommandMenu).
 */
export interface TerminalInputTap {
  /** True when the key is the tap's (xterm and the PTY never see it). Called for keydown, keypress and keyup. */
  onKey: (e: KeyboardEvent) => boolean;
  /** Each chunk of typed input, with the caret's surroundings before its echo. Still sent to the PTY. */
  onData: (data: string, caret: CaretContext) => void;
  /** Input is about to change where the tap can't follow it (blur, a paste, Shift+Enter): drop any token. */
  onReset: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The caret row's text left of the cursor, and the character just before it. */
function readCaretContext(term: Terminal): CaretContext {
  const buf = term.buffer.active;
  const line = buf.getLine(buf.baseY + buf.cursorY);
  if (!line) return { charBefore: '', lineBefore: '' };
  const lineBefore = line.translateToString(false, 0, buf.cursorX);
  // A wide character (CJK) fills two cells; its right half reads as width 0.
  let x = buf.cursorX - 1;
  if (x > 0 && line.getCell(x)?.getWidth() === 0) x -= 1;
  const charBefore = x >= 0 ? line.getCell(x)?.getChars() ?? '' : '';
  return { charBefore, lineBefore };
}

/** The cursor cell in viewport pixels; null when it is scrolled off screen. */
function readCaretRect(term: Terminal): CaretRect | null {
  const screen = term.element?.querySelector('.xterm-screen');
  if (!screen || !term.cols || !term.rows) return null;
  const rect = screen.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const buf = term.buffer.active;
  const row = buf.baseY + buf.cursorY - buf.viewportY;
  if (row < 0 || row >= term.rows) return null;
  const cellWidth = rect.width / term.cols;
  const cellHeight = rect.height / term.rows;
  const top = rect.top + row * cellHeight;
  return { left: rect.left + buf.cursorX * cellWidth, top, bottom: top + cellHeight };
}

/**
 * Decode and concatenate an array of base64 chunks into a single Uint8Array.
 * Calling term.write() once with a merged buffer is dramatically faster than
 * calling it once per chunk — each call pushes a task into xterm's internal
 * parser queue, schedules a canvas repaint, and allocates a Uint8Array.
 * With N chunks/frame that multiplies to N parser runs + N GC objects.
 */
/**
 * Ceiling on the un-flushed active-terminal chunk buffer, and the fallback
 * flush interval used when the window is hidden.
 *
 * The flush normally drains the buffer every animation frame, so it stays
 * near-empty. But requestAnimationFrame does NOT fire while the window is
 * hidden or macOS App-Naps the process, while PTY output keeps arriving over
 * IPC the whole time. Chunks are base64 strings held as UTF-16 in the JS heap,
 * so each byte of PTY output costs ~2.7 bytes of RAM. Left unbounded, a
 * backgrounded app with several streaming agents grows without limit
 * (observed: 18.6 GB resident on a paused app).
 *
 * The hidden-window timer is the primary defence; MAX_ACTIVE_CHUNKS is the
 * safety net for any path that still outruns it.
 */
const MAX_ACTIVE_CHUNKS = 4000;
/** How long a revealed bookmark stays selected (AASC-20). */
const REVEAL_MARK_MS = 1600;
const HIDDEN_FLUSH_MS = 250;
/** Longest input still treated as typed keys rather than a paste (an escape sequence fits). */
const TYPED_KEY_MAX = 16;

function getResponsiveFontSize(): number {
  const width = window.innerWidth;
  if (width <= 480) return 11;
  if (width <= 640) return 12;
  return 14;
}

/**
 * Dispose an xterm after the timers it queued while opening. xterm 5.5's Viewport
 * schedules `setTimeout(syncScrollArea)` inside `open()` and reads the renderer
 * when it fires, without checking for a disposal: a terminal disposed in the same
 * task threw "Cannot read properties of undefined (reading 'dimensions')". React's
 * StrictMode mounts, unmounts and mounts again in development, which did exactly
 * that on every Terminal (AASC-48). The caller drops its references at once.
 */
function disposeAfterOpenTimers(term: Terminal): void {
  setTimeout(() => term.dispose(), 0);
}

/**
 * Strip terminal response sequences that xterm.js emits via onData but should
 * never reach the PTY stdin.  These include:
 *  - Focus In/Out reports: \x1b[I / \x1b[O  (DECSET 1004)
 *  - Primary Device Attributes response: \x1b[?<params>c
 *  - Secondary Device Attributes response: \x1b[><params>c
 */
const TERMINAL_RESPONSE_RE = /\x1b\[I|\x1b\[O|\x1b\[\?[\d;]*c|\x1b\[>[\d;]*c/g;

function stripTerminalResponses(data: string): string {
  return data.replace(TERMINAL_RESPONSE_RE, '');
}

/** Send terminal input over the WebSocket. */
function sendInput(ws: WebSocket | null, terminalId: string, data: string): void {
  const cleaned = stripTerminalResponses(data);
  if (!cleaned) return;
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'terminal_input', terminalId, data: cleaned }));
  }
}

/**
 * Read clipboard items via the async Clipboard API.
 * Returns { text, imageBlobs } — either or both may be present.
 */
async function readClipboard(): Promise<{ text: string | null; imageBlobs: Blob[] }> {
  let text: string | null = null;
  const imageBlobs: Blob[] = [];

  // Try the full Clipboard API first (supports images)
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        for (const type of item.types) {
          if (type === 'text/plain') {
            const blob = await item.getType(type);
            text = await blob.text();
          } else if (type.startsWith('image/')) {
            imageBlobs.push(await item.getType(type));
          }
        }
      }
      return { text, imageBlobs };
    } catch {
      // Permission denied or not supported — fall through to text-only
    }
  }

  // Fallback: text-only via readText
  if (navigator.clipboard?.readText) {
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Permission denied
    }
  }

  return { text, imageBlobs };
}

// A PTY narrower than this is never a real layout — it means fitAddon.fit()
// measured a collapsed or not-yet-laid-out container (display:none tab, panel
// mid-mount, pop-out window before first paint). Propagating that tiny `cols`
// is destructive and permanent: Claude Code wraps its OWN output to
// process.stdout.columns and emits hard newlines, and xterm can only re-flow
// lines IT wrapped — not newlines that already arrived from the PTY. So a
// single bad resize hard-wraps all subsequent scrollback at ~that width and it
// never heals, even after the container becomes visible. Dropping the resize
// (the terminal keeps its last good geometry until a real measurement arrives)
// is always safer than sending a collapsed one.
/**
 * xterm recolours any foreground that falls below this contrast against its
 * own cell background (dim text gets half). At xterm's default of 1 a Codex
 * table header, true-colour text on a pale true-colour fill, was ~1.2:1 on
 * light themes and read as blurry. 4.5 is WCAG AA; box-drawing glyphs are
 * exempt, so table rules keep their colour.
 */
export const TERMINAL_MIN_CONTRAST_RATIO = 4.5;

export const MIN_SANE_COLS = 20;

/**
 * xterm's own default `wordSeparator` (`Terminal.options.wordSeparator` on a
 * fresh instance, confirmed against the installed `@xterm/xterm` version
 * rather than hand-transcribed from memory — it's easy to get one escaped
 * character wrong). Kept as an explicit constant, rather than read from a
 * throwaway instance at runtime, so `DEFAULT_WORD_SEPARATOR + CJK_WORD_SEPARATORS`
 * below can be passed directly into the real terminal's own constructor
 * options.
 */
const DEFAULT_WORD_SEPARATOR = " ()[]{}',\"`";

/**
 * Extends xterm's default double-click word-boundary set with fullwidth CJK
 * punctuation.
 *
 * Without this, double-clicking a Latin word immediately followed by CJK
 * punctuation over-selects across it — confirmed via a harness reproduction:
 * double-clicking "Claudekit" in "加上 Claudekit、Anthropic" selected
 * `"Claudekit、Anthropic"`, because `、` isn't in xterm's separator set.
 * Renderer-independent (reproduces identically under the DOM and Canvas
 * renderers) — this is a word-boundary/selection-model issue, not a paint
 * issue, so it needs its own fix regardless of the CanvasAddon below.
 *
 * Additive to xterm's own default (`DEFAULT_WORD_SEPARATOR`) rather than
 * replacing it, so existing ASCII word-selection behavior (splitting on
 * brackets/quotes/etc.) is unaffected — only CJK punctuation is newly
 * treated as a boundary.
 */
// Split across two concatenated literals rather than one: an earlier attempt
// at a single string had its curly quotes (U+2018/2019/201C/201D) silently
// normalized to straight ASCII quotes by the editing tool, which closed the
// string early and broke the build — a real failure, caught only by
// re-running tsc and then diffing actual codepoints, not by eye. Verify with
// `[...str].map(c => c.codePointAt(0).toString(16))` after touching this line.
export const CJK_WORD_SEPARATORS =
  '、。，；：？！（）【】'
  + '《》‘’“”…—～·　';

/**
 * True when a fitAddon measurement is a plausible real layout worth sending to
 * the PTY. Rejects the collapsed/not-yet-laid-out case (cols ~0) that would
 * otherwise permanently hard-wrap scrollback. Exported for unit testing.
 */
export function isSaneGeometry(cols: number, rows: number): boolean {
  return Number.isFinite(cols) && Number.isFinite(rows)
    && cols >= MIN_SANE_COLS && rows > 0;
}

/**
 * Mutable rules the fit wrapper reads on every call. A ref (not a closure over
 * state) because the FitAddon is installed once at terminal construction but
 * the mode and the PTY width both change afterwards.
 */
export interface WidthRules {
  mode: TerminalWidthMode;
  /** The PTY's real width, from the server's `terminal_geometry` message.
   *  Null until it arrives, or if it was implausible. */
  ptyCols: number | null;
  /** False on a phone: this device may render at any width it likes, but must
   *  never push that width to the shared PTY. */
  mayDrivePty: boolean;
  /** The text size a phone chose (A− / A+); undefined leaves the font alone. In
   *  fit mode it is the size fitting may shrink from, never grow past. */
  fontSize?: number;
  /** Told what fit mode settled on, each time it fits. */
  onFit?: (decision: FitDecision) => void;
}

/** The width of a glyph per px of font size, for the terminal's face; 0 when it can't be measured. */
function glyphWidthPerPx(term: Terminal): number {
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return 0;
    ctx.font = `100px ${term.options.fontFamily ?? 'monospace'}`;
    return ctx.measureText('W'.repeat(32)).width / 32 / 100;
  } catch {
    return 0;
  }
}

/** The px xterm can draw columns in: its parent's width less its own padding. */
function drawableWidth(term: Terminal): number {
  const el = term.element;
  const parent = el?.parentElement;
  if (!el || !parent) return 0;
  const style = window.getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(0, parent.clientWidth - padding);
}

/**
 * Fit mode's font (AASC-45): the size at which the PTY's columns fit, checked
 * against the addon's own measure and stepped down a quarter pixel at a time
 * while xterm's rounding still leaves it a column short. Below the floor it
 * pans at the reading size. Only the font changes; the columns stay the PTY's.
 */
function applyFitFont(fitAddon: FitAddon, term: Terminal, rules: WidthRules): FitDecision {
  const readable = rules.fontSize ?? (term.options.fontSize || 11);
  rules.fontSize = readable;
  let decision = resolveFit(drawableWidth(term), rules.ptyCols, glyphWidthPerPx(term), readable);
  if (term.options.fontSize !== decision.fontSize) term.options.fontSize = decision.fontSize;
  if (decision.fitted && rules.ptyCols !== null) {
    let size = decision.fontSize;
    let proposed = fitAddon.proposeDimensions()?.cols ?? 0;
    while (proposed > 0 && proposed < rules.ptyCols && size - 0.25 >= FIT_MIN_FONT_PX) {
      size -= 0.25;
      term.options.fontSize = size;
      proposed = fitAddon.proposeDimensions()?.cols ?? 0;
    }
    decision = proposed >= rules.ptyCols ? { fontSize: size, fitted: true } : { fontSize: readable, fitted: false };
    if (term.options.fontSize !== decision.fontSize) term.options.fontSize = decision.fontSize;
  }
  return decision;
}

/**
 * Make `fitAddon.fit()` honour the width mode, at the ONE place the addon is
 * constructed.
 *
 * This wraps the addon instance rather than editing call sites because there
 * are a dozen `fit()` calls in this file and the failure mode of missing one is
 * severe and silent — CLAUDE.md already records four sites that went unguarded
 * through three separate debugging passes. Wrapping at construction means a
 * call site added later cannot bypass the rule, which a convention ("remember
 * to call fitTerminal()") demonstrably cannot guarantee.
 *
 * `fit()` still measures the container exactly as before; this only re-widens
 * the canvas afterwards when the mode asks for it. The PTY is never touched
 * here — `sendResize` remains the only thing that talks to it.
 */
export function installWidthModeFit(
  fitAddon: FitAddon,
  term: Terminal,
  rulesRef: React.MutableRefObject<WidthRules>,
): void {
  const baseFit = fitAddon.fit.bind(fitAddon);
  fitAddon.fit = () => {
    const rules = rulesRef.current;
    // The font first, so the measure below is taken at the size that will render.
    // A desktop never sets fontSize or fit mode, so its font is never touched here.
    if (rules.mode === 'fit') rules.onFit?.(applyFitFont(fitAddon, term, rules));
    else if (rules.fontSize !== undefined && term.options.fontSize !== rules.fontSize) term.options.fontSize = rules.fontSize;
    baseFit();
    const { mode, ptyCols } = rules;
    const target = resolveRenderCols(mode, term.cols, ptyCols);
    // term.resize is a no-op when the value is unchanged, but guard anyway:
    // every resize invalidates xterm's render layers.
    if (target !== term.cols) term.resize(target, term.rows);
  };
}

/**
 * Whether THIS DEVICE may push its viewport width to a shared PTY.
 *
 * Module-scoped rather than passed per call because it describes the device,
 * not the terminal — every terminal in a given browser answers identically —
 * and because there are a dozen `sendResize` call sites in this file. A
 * parameter would have to be threaded through all of them correctly, and the
 * cost of missing ONE is a permanently hard-wrapped PTY on every device, with
 * nothing logged. Defaulting to the safe behavior at the choke point means a
 * call site added later is covered without knowing this rule exists.
 *
 * Defaults to true so a non-React consumer (tests, the pop-out window before
 * its first effect runs) behaves exactly as it did before panning existed.
 */
let deviceMayDrivePty = true;

/** Set from `useTerminal` once the viewport class is known. Exported for tests. */
export function setDeviceMayDrivePty(mayDrive: boolean): void {
  deviceMayDrivePty = mayDrive;
}

/** Current value — exported for tests. */
export function getDeviceMayDrivePty(): boolean {
  return deviceMayDrivePty;
}

function sendResize(ws: WebSocket | null, terminalId: string, cols: number, rows: number): void {
  // A phone renders at whatever width it likes but must never push it to the
  // shared PTY — that hard-wraps every device's scrollback permanently. See
  // mayDrivePtyGeometry() for why this holds even while the phone has control.
  if (!deviceMayDrivePty) return;
  if (!isSaneGeometry(cols, rows)) return;
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'terminal_resize', terminalId, cols, rows }));
  }
}

/**
 * Re-measures one frame later and calls onSettled only if the reading is
 * unchanged from (cols, rows) — i.e. the layout has actually stopped moving.
 *
 * MIN_SANE_COLS only rejects near-zero (a fully hidden container) — it does
 * nothing for a small-but-plausible reading like "180px measured in a panel
 * that's mid-reflow toward its real 558px", which clears >= 20 cols easily
 * and is indistinguishable from a genuinely narrow terminal by column count
 * alone. That exact case is what corrupts scrollback, and it's not
 * hypothetical: this is the third confirmed occurrence of it in this file's
 * history (see MIN_SANE_COLS's own comment for the mechanism). Each prior
 * fix hardened a *value* check; none of them can catch a value that's
 * merely non-zero but not yet final. Stability, checked one frame apart, is
 * the only signal that actually distinguishes the two cases.
 *
 * Used for the FIRST fit after any attach/remount — e.g. DetailTabs' PROJECT
 * split/stacked toggle moves the terminal to a new JSX parent, forcing a
 * fresh doSetup() → attach() whose first fit() can land mid-reflow, before
 * the new container's flex/grid box has settled to its final width; the
 * same risk applies to forceCanvasRepaint's post-reparent (fullscreen
 * toggle) call. If the two readings disagree, skip — this is still moving,
 * and the (200ms-debounced) ResizeObserver will catch the eventually-settled
 * size on its own. Skipping is always safe; sending a bad value is not
 * (xterm can re-flow its own soft wraps, but not hard newlines the CLI
 * already emitted at that width).
 *
 * Exported for unit testing (same rationale as isSaneGeometry above).
 */
export function verifySettled(
  term: Terminal,
  fitAddon: FitAddon,
  container: HTMLElement,
  cols: number,
  rows: number,
  onSettled: (cols: number, rows: number) => void,
): void {
  requestAnimationFrame(() => {
    if (!container.offsetWidth || !container.offsetHeight) return;
    fitAddon.fit();
    if (term.cols === cols && term.rows === rows) onSettled(term.cols, term.rows);
  });
}

/** Fits + sends the first measurement after an attach/remount, gated by
 *  verifySettled (see its docblock). */
function fitAndSendWhenSettled(
  term: Terminal,
  fitAddon: FitAddon,
  container: HTMLDivElement,
  ws: WebSocket | null,
  terminalId: string,
): void {
  if (!container.offsetWidth || !container.offsetHeight) return;
  fitAddon.fit();
  verifySettled(term, fitAddon, container, term.cols, term.rows, (cols, rows) => {
    sendResize(ws, terminalId, cols, rows);
  });
}

function forceCanvasRepaint(
  ws: WebSocket | null,
  terminalId: string,
  term: Terminal,
  fitAddon: FitAddon,
  activeRef: React.MutableRefObject<ActiveTerminal | null>,
): void {
  requestAnimationFrame(() => {
    if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
    // Skip fit while the container is hidden/collapsed — fitAddon.fit() would
    // measure ~0 and hard-wrap the PTY (see MIN_SANE_COLS). Retry on the next
    // visibility/resize event instead. layoutReady stays false so the buffered
    // output flush waits for a real layout.
    const el = activeRef.current.term.element?.parentElement;
    if (el && (!el.offsetWidth || !el.offsetHeight)) return;
    const view = markView(term);
    fitAddon.fit();
    // Repaint/scroll/layoutReady are idempotent — safe to do now even with a
    // still-transitional measurement, the canvas just needs SOME current
    // dimensions to redraw. The PTY resize is the one-way, unrecoverable
    // part (see verifySettled) — only send it once a second reading agrees.
    if (el) verifySettled(term, fitAddon, el, term.cols, term.rows, (cols, rows) => {
      sendResize(ws, terminalId, cols, rows);
    });
    term.refresh(0, term.rows - 1);
    // Always restore scroll position — never auto-scroll
    restoreView(term, view);
    if (activeRef.current) {
      activeRef.current.layoutReady = true;
    }
  });
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/** Repaint in place. Fullscreen moves the xterm element into a separate
 * host, leaving the normal container mounted underneath. */
function paintTerminal(
  activeRef: React.MutableRefObject<ActiveTerminal | null>,
  container: HTMLElement | null,
  ws: WebSocket | null,
  appearance: string,
  palette?: ITheme,
) {
  const active = activeRef.current;
  const theme = palette ?? phoneTerminalTheme(appearance);
  if (active) {
    const { term, terminalId, fitAddon } = active;
    term.options.theme = theme;
    const type = terminalTypography(appearance);
    if (term.options.fontFamily !== type.fontFamily || term.options.lineHeight !== type.lineHeight) {
      term.options = type;
      // Reuse the visibility and settled-size checks from a fullscreen move.
      forceCanvasRepaint(ws, terminalId, term, fitAddon, activeRef);
    }
  }
  const host = active?.term.element?.parentElement;
  if (host && host !== container) host.style.background = theme.background ?? '';
  if (container) container.style.background = theme.background ?? '';
}

export function useTerminal({ ws, palette, projectPath, onFindRequest, sshHost = null, remote = false }: UseTerminalOptions): UseTerminalReturn {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<ActiveTerminal | null>(null);
  // Bumped on every xterm selection change (Dec 4 2026): the AI popup opens only when a gesture changed it,
  // never on a selection left over from earlier (useSelectionPopup `selectionKey`).
  const selectionSeqRef = useRef(0);
  // Read at key time: the key handler is installed once per xterm.
  const onFindRequestRef = useRef(onFindRequest);
  useEffect(() => { onFindRequestRef.current = onFindRequest; }, [onFindRequest]);
  // Read when files are pasted or picked: the host can change while the terminal stays attached.
  const sshHostRef = useRef(sshHost);
  useEffect(() => { sshHostRef.current = sshHost; }, [sshHost]);
  const remoteRef = useRef(remote);
  useEffect(() => { remoteRef.current = remote; }, [remote]);
  // True while a paste (text or file paths) is going out through term.paste: the `/` list never follows a paste.
  const pastingRef = useRef(false);
  // Phones render at the PTY's width and pan; everything else fits its
  // container as before. Held in a ref because the FitAddon is installed once
  // per terminal but these values change afterwards (mode toggle, PTY resize).
  const isMobile = useIsMobile();
  const nativeApp = useIsNativeMobileApp();
  const widthRulesRef = useRef<WidthRules>({
    mode: defaultWidthMode(isMobile, nativeApp),
    ptyCols: null,
    mayDrivePty: mayDrivePtyGeometry(isMobile, nativeApp),
  });
  // Mirrored into state so the toolbar button can render the current mode;
  // the ref stays the source of truth for the fit wrapper, which runs outside
  // React's render cycle.
  const [widthMode, setWidthModeState] = useState<TerminalWidthMode>(
    () => defaultWidthMode(isMobile, nativeApp),
  );
  const [fitState, setFitState] = useState<FitDecision | null>(null);
  const [textSize, setTextSizeState] = useState<number | undefined>(undefined);
  // Fit reports from inside fitAddon.fit(), outside React's render: keep the
  // last decision only when it changed, so a refit doesn't re-render for nothing.
  useEffect(() => {
    const rules = widthRulesRef.current;
    rules.onFit = (decision) => {
      setFitState((prev) => (prev && prev.fontSize === decision.fontSize && prev.fitted === decision.fitted ? prev : decision));
    };
    return () => { rules.onFit = undefined; };
  }, []);

  // Keep the device rule current across an orientation change or a resized
  // desktop window crossing the breakpoint. Applied as an effect rather than
  // at render because it mutates module state shared by every terminal.
  useEffect(() => {
    const mayDrive = mayDrivePtyGeometry(isMobile, nativeApp);
    widthRulesRef.current.mayDrivePty = mayDrive;
    setDeviceMayDrivePty(mayDrive);
  }, [isMobile, nativeApp]);
  // Read by the file-link provider, installed once per terminal (AASC-18).
  const isMobileRef = useRef(isMobile);
  useEffect(() => {
    isMobileRef.current = isMobile;
  }, [isMobile]);
  const pendingOutputRef = useRef<Map<string, Array<string | Uint8Array>>>(new Map());
  /**
   * Where the active terminal's copy of its output stream stands: the stream the server named in
   * `terminal_ready` and the position reached by everything received since. A resubscribe of the same
   * xterm on a new socket sends it, so the server replays only what was missed. Null = ask for everything.
   */
  const outputSyncRef = useRef<{ terminalId: string; stream: string; offset: number } | null>(null);
  const pendingOutputTtlRef = useRef<Map<string, number>>(new Map());
  /** Fast writes the last keystroke still allows for its echo (echoFastPath.ts). */
  const echoCreditRef = useRef<EchoCredit | null>(null);
  /** The dev-flag typing probe for the active terminal (typingProbe.ts), or null. */
  const probeRef = useRef<TypingProbe | null>(null);
  /** The next flush carries the probed key's echo: time its paint. */
  const probePaintRef = useRef(false);
  /** Saved scroll offsets (lines above bottom) per terminalId — restored after session switch */
  const savedScrollRef = useRef<Map<string, number>>(new Map());
  const appTheme = useSettingsStore((s) => s.themeName);
  const paletteRef = useRef(palette);
  const wsRef = useRef(ws);
  /** The `/` list's view of typing (setInputTap); read by handlers installed once per terminal. */
  const inputTapRef = useRef<TerminalInputTap | null>(null);
  /**
   * xterm scrollback depth, read through a ref so changing the setting does not
   * tear down and re-open the live terminal. xterm applies `scrollback` at
   * construction, so a new value takes effect on the next terminal opened —
   * same "applies to newly created terminals" rule as the replay buffer.
   */
  const scrollbackLines = useSettingsStore((s) => s.terminalScrollbackLines);
  const scrollbackLinesRef = useRef(scrollbackLines);
  useEffect(() => { scrollbackLinesRef.current = scrollbackLines; }, [scrollbackLines]);
  /** Per-terminal auto-scroll state — each session keeps its own on/off. */
  const autoScrollMapRef = useRef<Map<string, boolean>>(new Map());
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(false);
  const autoScrollRef = useRef(false);
  const projectPathRef = useRef(projectPath);
  /** Track which terminalId is currently subscribed on the server to avoid double-subscribe (#74) */
  const subscribedTerminalIdRef = useRef<string | null>(null);
  /** The socket whose replay the current xterm already received. */
  const subscribedSocketRef = useRef<WebSocket | null>(null);
  /** This xterm's identity in the per-socket holder registry (lib/terminalSocketHolds.ts). */
  const socketHolderRef = useRef<object>({});
  /** RAF handle for batched output writes (#76) */
  const outputRafRef = useRef<number | null>(null);
  // Fallback flush handle used when the window is hidden and rAF is throttled
  // to zero. Tracked separately from outputRafRef so cancellation uses the
  // right canceller (clearTimeout vs cancelAnimationFrame).
  const outputTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** IntersectionObserver fallback for hidden containers (always-mounted tabs like COMMANDS) */
  const pendingSetupObserverRef = useRef<IntersectionObserver | null>(null);
  /**
   * Monotonic attach token. Every `attach()` claims the next value; each async
   * continuation it schedules (the setupWhenReady rAF/timeout retry chain and
   * the IntersectionObserver fallback) captures that value and aborts if it is
   * no longer current.
   *
   * Without this, a retry chain started for terminal A kept running after the
   * user switched to B — `detach()` cannot clear it because the timeout handle
   * is never stored. Its `activeRef.current?.terminalId === terminalId` guard
   * reads "am I ALREADY set up", which is false for a stale chain, so it fell
   * through and ran doSetup(A): `term.open()` APPENDS, so A's xterm stacked
   * under B's inside the same container and stole activeRef, leaving B's
   * Terminal frozen on screen and never disposed.
   */
  const attachGenRef = useRef(0);

  const [isAttached, setIsAttached] = useState(false);
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [terminalClosed, setTerminalClosed] = useState<{ terminalId: string; reason: string } | null>(null);

  useEffect(() => {
    paletteRef.current = palette;
    paintTerminal(activeRef, containerRef.current, wsRef.current, appTheme, palette);
  }, [palette, appTheme]);

  useEffect(() => {
    projectPathRef.current = projectPath;
  }, [projectPath]);

  // memo(TerminalContainer) drops the parent re-render after onopen, so watch the store directly.
  const wsConnected = useWsStore((s) => s.connected);

  useEffect(() => {
    wsRef.current = ws;
    if (!activeRef.current || !ws || ws.readyState !== 1) return;
    const { terminalId } = activeRef.current;
    // Each subscribe replays the whole scrollback: send one per (socket, xterm).
    if (subscribedSocketRef.current === ws && subscribedTerminalIdRef.current === terminalId) return;
    if (subscribedTerminalIdRef.current && subscribedTerminalIdRef.current !== terminalId) {
      // Only the last holder on this socket disconnects (lib/terminalSocketHolds.ts).
      if (releaseTerminal(ws, subscribedTerminalIdRef.current, socketHolderRef.current)) {
        ws.send(JSON.stringify({ type: 'terminal_disconnect', terminalId: subscribedTerminalIdRef.current }));
      }
    }
    holdTerminal(ws, terminalId, socketHolderRef.current);
    // The same xterm on a new socket (a reconnect): it already holds the output up to a known position,
    // so only the rest is asked for. A fresh xterm (attach cleared the socket record) asks for everything.
    const sync = outputSyncRef.current;
    const resuming = subscribedSocketRef.current !== null && subscribedTerminalIdRef.current === terminalId
      && sync !== null && sync.terminalId === terminalId;
    ws.send(JSON.stringify(resuming
      ? { type: 'terminal_subscribe', terminalId, resume: { stream: sync.stream, offset: sync.offset } }
      : { type: 'terminal_subscribe', terminalId }));
    subscribedTerminalIdRef.current = terminalId;
    subscribedSocketRef.current = ws;
  }, [ws, ws?.readyState, wsConnected, activeTerminalId]);

  // Detach
  const detach = useCallback(() => {
    // Invalidate any in-flight attach continuation (the setupWhenReady retry
    // chain has no cancellable handle — bumping the token is what stops it).
    attachGenRef.current++;
    // Cancel pending IntersectionObserver from setupWhenReady fallback
    if (pendingSetupObserverRef.current) {
      pendingSetupObserverRef.current.disconnect();
      pendingSetupObserverRef.current = null;
    }
    // Cancel any pending RAF output flush (#76)
    if (outputRafRef.current !== null) {
      cancelAnimationFrame(outputRafRef.current);
      outputRafRef.current = null;
    }
    if (outputTimerRef.current !== null) {
      clearTimeout(outputTimerRef.current);
      outputTimerRef.current = null;
    }
    if (activeRef.current) {
      const { terminalId, term } = activeRef.current;
      // Save scroll position to localStorage for cross-mount restoration
      try {
        const buf = term.buffer.active;
        const offset = buf.baseY - buf.viewportY;
        if (offset > 0) {
          localStorage.setItem(`term-scroll:${terminalId}`, String(offset));
        }
      } catch { /* ignore */ }
      // Clear active terminal's batched output buffer
      pendingOutputRef.current.delete(`__active__${terminalId}`);
      activeRef.current.resizeObserver.disconnect();
      activeRef.current.ptyResize.cancel();
      activeRef.current.keys.flush();
      activeRef.current.visibilityObserver?.disconnect();
      disposeAfterOpenTimers(activeRef.current.term);
      activeRef.current = null;
    }
    if (containerRef.current) {
      containerRef.current.innerHTML = '';
    }
    setIsAttached(false);
    setActiveTerminalId(null);
    setIsFullscreen(false);
    // #85: Remove terminal-focused class to resume scanline animation
    document.body.classList.remove('terminal-focused');
  }, []);

  // Attach
  const attach = useCallback(
    (terminalId: string) => {
      setTerminalClosed(null);
      // Skip re-attach if already attached to the same terminal (prevents scroll position reset)
      if (activeRef.current?.terminalId === terminalId) return;

      // Save scroll position and auto-scroll state of the outgoing terminal
      if (activeRef.current) {
        const buf = activeRef.current.term.buffer.active;
        savedScrollRef.current.set(activeRef.current.terminalId, buf.baseY - buf.viewportY);
        autoScrollMapRef.current.set(activeRef.current.terminalId, autoScrollRef.current);
      }

      // Restore auto-scroll state for the incoming terminal (defaults to off)
      const restoredAutoScroll = autoScrollMapRef.current.get(terminalId) ?? false;
      autoScrollRef.current = restoredAutoScroll;
      setAutoScrollEnabled(restoredAutoScroll);

      // detach() bumps the attach token, aborting any chain still pending from
      // a previous attach. Claim OURS afterwards so we aren't invalidated by
      // our own detach.
      detach();
      const gen = ++attachGenRef.current;
      const isStale = () => gen !== attachGenRef.current;

      const containerOrNull = containerRef.current;
      if (!containerOrNull) return;
      const container: HTMLDivElement = containerOrNull;
      container.innerHTML = '';

      // Resolve Appearance at attachment, including for a retained remote panel.
      const theme = paletteRef.current ?? phoneTerminalTheme(useSettingsStore.getState().themeName);
      container.style.background = theme.background ?? '';

      // Clear stale pending output for this terminal
      pendingOutputRef.current.delete(terminalId);
      pendingOutputTtlRef.current.delete(terminalId);

      // Subscribe for output (#74: track subscription to prevent duplicates)
      subscribedSocketRef.current = null; // a fresh xterm needs its own replay
      outputSyncRef.current = null;
      if (wsRef.current && wsRef.current.readyState === 1) {
        if (subscribedTerminalIdRef.current && subscribedTerminalIdRef.current !== terminalId) {
          if (releaseTerminal(wsRef.current, subscribedTerminalIdRef.current, socketHolderRef.current)) {
            wsRef.current.send(JSON.stringify({ type: 'terminal_disconnect', terminalId: subscribedTerminalIdRef.current }));
          }
        }
        holdTerminal(wsRef.current, terminalId, socketHolderRef.current);
        wsRef.current.send(JSON.stringify({ type: 'terminal_subscribe', terminalId }));
        subscribedTerminalIdRef.current = terminalId;
        subscribedSocketRef.current = wsRef.current;
      }

      // Wait for container dimensions
      function setupWhenReady(retries: number) {
        // Stale attach: the user moved on to a different terminal while this
        // chain was waiting for the container to size. Abandon it — running
        // doSetup() now would open a SECOND xterm into the live container.
        if (isStale()) return;
        // Guard: another attach call may have already set up the terminal
        if (activeRef.current?.terminalId === terminalId) return;
        if (container.offsetWidth > 0 && container.offsetHeight > 0) {
          doSetup();
        } else if (retries > 0) {
          requestAnimationFrame(() => setTimeout(() => setupWhenReady(retries - 1), 50));
        } else {
          // Fallback: container is still hidden (e.g. always-mounted COMMANDS tab).
          // Use IntersectionObserver to wait indefinitely for it to become visible.
          const observer = new IntersectionObserver((entries) => {
            if (
              entries[0]?.isIntersecting &&
              container.offsetWidth > 0 &&
              container.offsetHeight > 0
            ) {
              observer.disconnect();
              pendingSetupObserverRef.current = null;
              if (isStale()) return;
              if (!activeRef.current || activeRef.current.terminalId !== terminalId) {
                doSetup();
              }
            }
          });
          observer.observe(container);
          pendingSetupObserverRef.current = observer;
        }
      }

      function doSetup() {
        // Last line of defence: never open a terminal for a superseded attach.
        // term.open() APPENDS to the container, so a stale call stacks a second
        // xterm on the live one and overwrites activeRef.
        if (isStale()) return;

        // Where a clicked file link goes (both triggers below share it): the FileOpenChooser at the
        // click; on a phone the app's viewer at once, since the chooser's other two choices (default
        // app, Finder) act on the Mac and a paired phone may not call them (AASC-18).
        const openLinkTarget = (target: LinkTarget, event: MouseEvent) => {
          const pp = projectPathRef.current || '';
          if (isMobileRef.current) {
            const absolute = target.kind === 'dir' ? target.projectPath : `${target.projectPath.replace(/\/+$/, '')}/${target.filePath}`;
            useUiStore.getState().openFileInProject(target.projectPath === pp ? target.filePath : absolute, pp, undefined, target.kind);
            return;
          }
          useUiStore.getState().openFileChooser(target.filePath, target.projectPath, { x: event.clientX, y: event.clientY }, target.hostProjectPath, target.kind);
        };
        // A Codex file link (Dec 11 2026): an OSC 8 hyperlink to a local path, whose label is often a
        // bare name. The Mac says whether it is a file or a folder (and expands ~); a path it can't
        // confirm still opens the chooser, whose actions say what went wrong.
        const openOsc8Path = (path: string, event: MouseEvent) => {
          const pp = projectPathRef.current || '';
          void resolveFileRef(path, 'dir', { projectPath: pp }).then((found) => {
            if (found) openLinkTarget(resolvedLinkTarget(found, pp), event);
            else if (path.startsWith('/')) openLinkTarget(linkTarget(path, pp), event);
          });
        };

        const term = new Terminal({
          cursorBlink: false,
          cursorStyle: 'bar',
          fontSize: getResponsiveFontSize(),
          ...terminalTypography(useSettingsStore.getState().themeName),
          fontWeight: '400',
          fontWeightBold: '700',
          letterSpacing: 0,
          theme: paletteRef.current ?? phoneTerminalTheme(useSettingsStore.getState().themeName),
          allowProposedApi: true,
          // OSC 8 hyperlinks otherwise use xterm's built-in confirm() warning.
          // HTTP(S) goes to the browser (Electron's setWindowOpenHandler routes
          // the new window to the system browser). A local path (Codex's file
          // links, Dec 11 2026) opens the FileOpenChooser; another computer's
          // terminal keeps HTTP(S) only, since its paths are on that computer.
          linkHandler: remoteRef.current ? TERMINAL_LINK_HANDLER : createTerminalLinkHandler(openOsc8Path),
          // How many lines this terminal retains. xterm allocates scrollback
          // lazily, but each retained line costs roughly cols × 12 bytes once
          // written and is never reclaimed while the terminal lives, so a busy
          // agent at the old hard-coded 100 000 could hold >100 MB in the
          // renderer. Now a user setting (Settings ▸ ADVANCED ▸ Terminal),
          // default 20 000 — still far deeper than the replay buffer restores.
          scrollback: scrollbackLinesRef.current,
          convertEol: false,
          drawBoldTextInBrightColors: true,
          minimumContrastRatio: TERMINAL_MIN_CONTRAST_RATIO,
          // TUIs like Claude Code enable mouse tracking (DECSET 1000/1002/1006),
          // which makes a plain drag send mouse reports to the app instead of
          // selecting text. On macOS the only way to force a real text selection
          // then is Option(⌥)-drag with this flag on — without it, you can't
          // select (or select-to-translate) inside a running agent's terminal.
          macOptionClickForcesSelection: true,
          // See CJK_WORD_SEPARATORS's own comment: xterm's default double-click
          // word-boundary set doesn't include CJK punctuation, so a double-click
          // on a Latin word next to it over-selects across the boundary.
          wordSeparator: DEFAULT_WORD_SEPARATOR + CJK_WORD_SEPARATORS,
        });

        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        installWidthModeFit(fitAddon, term, widthRulesRef);

        try {
          const unicode11 = new Unicode11Addon();
          term.loadAddon(unicode11);
          term.unicode.activeVersion = '11';
        } catch {
          // Unicode11 addon not available
        }

        // Paint via canvas instead of xterm's default DOM renderer.
        //
        // The DOM renderer forces each CJK glyph's <span> to exactly 2
        // cell-widths using compensating CSS letter-spacing (the fallback CJK
        // font's real glyph width doesn't match the assumed monospace cell
        // width). The SELECTION HIGHLIGHT overlay, though, is a separate
        // element positioned from idealized `column * cellWidth` math that
        // never learns about that compensation — so on any line mixing CJK
        // and Latin text, the highlight box visibly drifts from the glyphs it
        // is meant to cover. Measured directly via getBoundingClientRect() in
        // a harness reproduction: a uniform 13px drift across the whole
        // selected box (same width, shifted) — a rigid mispositioning, not
        // per-character smearing. The SELECTED TEXT itself was never wrong in
        // either renderer (term.getSelection() is buffer-based, independent
        // of how it's painted) — this is purely a paint-layer bug.
        //
        // The canvas renderer draws both the glyphs and the selection from
        // the SAME direct pixel math (no letter-spacing compensation trick
        // needed), which eliminates the drift entirely — confirmed via the
        // same harness with 0px measurable offset. It does not touch
        // fitAddon's column/row measurement or the PTY-facing resize path at
        // all (verified: .xterm / .xterm-viewport / .xterm-screen, which
        // terminalGeometry's pan-mode CSS targets, all still exist under
        // canvas mode — the addon only replaces how the row CONTENT paints),
        // and extractXtermSelection() reads term.getSelection() rather than
        // scraping DOM text, so the AI-popup select-to-translate flow is
        // unaffected. Loaded last among the paint-affecting addons, same
        // fail-soft pattern as Unicode11 above: a construction failure here
        // must fall back to the DOM renderer, not break the terminal.
        try {
          term.loadAddon(new CanvasAddon());
        } catch {
          // Canvas unavailable (e.g. no GPU context) — DOM renderer still works.
        }

        // Find-in-terminal: searches the scrollback and highlights matches (decorations need
        // allowProposedApi, set above). Fail-soft like the addons above.
        let searchAddon: SearchAddon | null = null;
        try {
          searchAddon = new SearchAddon({ highlightLimit: TERMINAL_SEARCH_HIGHLIGHT_LIMIT });
          term.loadAddon(searchAddon);
        } catch {
          searchAddon = null;
        }

        // Custom URL link provider — handles URLs spanning wrapped terminal lines.
        // Unlike @xterm/addon-web-links, this does NOT stop grouping wrapped lines
        // at whitespace, so very long URLs (OAuth redirects, etc.) stay fully clickable.
        const URL_LINK_RE = /https?:\/\/[^\s"'<>`]+/g;
        const MAX_URL_GROUP_LEN = 4096;

        term.registerLinkProvider({
          provideLinks(bufferLineNumber, callback) {
            const buffer = term.buffer.active;
            const requested = bufferLineNumber - 1; // 0-indexed

            // Walk up to find start of wrapped-line group
            let groupStart = requested;
            while (groupStart > 0 && buffer.getLine(groupStart)?.isWrapped) {
              groupStart--;
            }

            // Walk down to find end of wrapped-line group
            let groupEnd = requested;
            while (groupEnd + 1 < buffer.length && buffer.getLine(groupEnd + 1)?.isWrapped) {
              groupEnd++;
            }

            // Concatenate all lines in the group, track per-line offsets
            let fullText = '';
            const lineInfos: { lineIdx: number; offset: number; len: number }[] = [];
            for (let i = groupStart; i <= groupEnd && fullText.length < MAX_URL_GROUP_LEN; i++) {
              const line = buffer.getLine(i);
              if (!line) continue;
              const text = line.translateToString(true);
              lineInfos.push({ lineIdx: i, offset: fullText.length, len: text.length });
              fullText += text;
            }

            // Match URLs in the concatenated text
            URL_LINK_RE.lastIndex = 0;
            const links: Array<{
              range: { start: { x: number; y: number }; end: { x: number; y: number } };
              text: string;
              activate: (event: MouseEvent) => void;
              tooltip?: string;
            }> = [];

            let m: RegExpExecArray | null;
            while ((m = URL_LINK_RE.exec(fullText)) !== null) {
              let url = m[0];
              // Strip trailing punctuation unlikely to be part of the URL
              url = url.replace(/[.,;:!?\])}>]+$/, '');
              if (url.length < 10) continue;

              // Validate with the URL parser
              try { new URL(url); } catch { continue; }

              const urlStart = m.index;
              const urlEnd = urlStart + url.length;

              // Map character offsets → buffer line/column
              const startInfo = lineInfos.find(
                (li) => urlStart >= li.offset && urlStart < li.offset + li.len
              );
              const endInfo = lineInfos.find(
                (li) => urlEnd > li.offset && urlEnd <= li.offset + li.len
              );
              if (!startInfo || !endInfo) continue;

              const startX = urlStart - startInfo.offset + 1; // 1-indexed
              const startY = startInfo.lineIdx + 1;           // 1-indexed
              const endX = urlEnd - endInfo.offset;            // 1-indexed, inclusive
              const endY = endInfo.lineIdx + 1;                // 1-indexed

              // Only return links that overlap the requested line
              if (startY <= bufferLineNumber && bufferLineNumber <= endY) {
                const finalUrl = url;
                links.push({
                  range: {
                    start: { x: startX, y: startY },
                    end: { x: endX, y: endY },
                  },
                  text: finalUrl,
                  tooltip: finalUrl.length > 100 ? finalUrl.substring(0, 100) + '…' : finalUrl,
                  activate() {
                    openTerminalUrl(finalUrl);
                  },
                });
              }
            }

            callback(links.length > 0 ? links : undefined);
          },
        });

        // File path link provider (lib/terminalFileLinks.ts): clicking opens the FileOpenChooser popover
        // (open in app / default app / reveal in Finder); a path split across two lines links as one.
        // Not in another computer's terminal: its paths are on that computer.
        if (!remoteRef.current) term.registerLinkProvider(fileLinkProvider(term, {
          projectPath: () => projectPathRef.current || '',
          open: openLinkTarget,
        }));

        term.open(container);

        // On a phone the terminal is a viewer: typing goes through the compose box
        // and key bar under it (AASC-18). Tapping the canvas (to select, or to open
        // a link) must not raise the on-screen keyboard over it; a hardware
        // keyboard still types, because the textarea still takes focus.
        if (isMobileRef.current) term.textarea?.setAttribute('inputmode', 'none');

        // No auto-scroll tracking — terminal never auto-scrolls on output.

        // Custom key handler
        term.attachCustomKeyEventHandler((e) => {
          // The `/` list owns ↑ ↓ Tab Enter Esc while it is open. preventDefault
          // on keydown also stops the browser's keypress, which xterm would
          // otherwise turn into a second Enter.
          if (inputTapRef.current?.onKey(e)) {
            e.preventDefault();
            return false;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            if (e.type === 'keydown') sendInput(wsRef.current, terminalId, '\x1b');
            return false;
          }
          // ⌘F / Ctrl+F: this terminal's find bar, not the page-wide "find in file", and
          // nothing typed into the program.
          if (onFindRequestRef.current && isTerminalFindKey(e, isMac)) {
            e.preventDefault();
            e.stopPropagation();
            if (e.type === 'keydown') onFindRequestRef.current();
            return false;
          }
          // Shift+Enter → same as Alt+Enter (sends ESC + newline)
          if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            if (e.type === 'keydown') {
              inputTapRef.current?.onReset();
              sendInput(wsRef.current, terminalId, '\x1b\n');
            }
            return false;
          }
          // Cmd+Alt+1-9 (macOS) / Ctrl+Alt+1-9 (Win/Linux): session-switch
          // shortcuts — prevent xterm from processing these and let the event
          // bubble to the global handler in useKeyboardShortcuts.
          if (e.altKey && (e.metaKey || e.ctrlKey) && /^Digit[0-9]$/.test(e.code)) {
            return false;
          }
          // Ctrl+Cmd+1-7 (macOS): the detail-tab keys (Nov 18 2026). Never typed into the program.
          if (isMac && e.ctrlKey && e.metaKey && /^Digit[0-9]$/.test(e.code)) {
            return false;
          }
          // ⌘V (macOS) / Ctrl+V: xterm skips the key but the browser keeps its default, so a native paste event
          // follows and the capture listener below sends it (terminalPaste.ts). Never cancel it here: the async
          // Clipboard API that used to replace it is missing on plain http:// and refused in a remote computer's
          // window, so the paste vanished there.
          if (isPasteKey(e, isMac)) return false;
          return true;
        });

        // Only fit when the container has a real size. If the terminal is
        // attached while its tab/panel is hidden, fitAddon.fit() measures ~0 and
        // would hard-wrap the PTY (see MIN_SANE_COLS); the visibility/resize
        // observers below re-fit once it becomes visible. Settled, not just
        // non-zero: see fitAndSendWhenSettled — a remount (e.g. DetailTabs'
        // split/stacked toggle moving this terminal to a new JSX parent) can
        // attach mid-reflow, and a merely-non-zero first reading isn't proof
        // the layout is done moving.
        fitAndSendWhenSettled(term, fitAddon, container, wsRef.current, terminalId);

        // Send keystrokes (chunk large pastes: one terminal_input carries at most 262 144 chars)
        const CHUNK_SIZE = 4096;
        term.textarea?.addEventListener('blur', () => inputTapRef.current?.onReset());
        // Every paste (⌘V, the Edit menu, a phone's long-press) arrives here first. Capture phase on xterm's own
        // root, so its textarea's paste handler never runs and nothing is typed twice.
        // `term.paste` goes out through onData below (bracketed when the app asked for it, \n → \r, chunked),
        // and the `/` list never follows a paste.
        const pasteText = (text: string): void => {
          pastingRef.current = true;
          try {
            term.paste(text);
          } finally {
            pastingRef.current = false;
          }
        };
        // Every paste (⌘V, the Edit menu, a phone's long-press) arrives here first. Capture phase on xterm's own
        // root, so xterm's paste handlers (its textarea's, and its root's) never run and nothing is typed twice.
        term.element?.addEventListener('paste', (e: ClipboardEvent) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          inputTapRef.current?.onReset();
          const { text, files } = readPasteData(e.clipboardData);
          void (async () => {
            // Finder also includes local names in text/plain. Never type that fallback on another computer.
            if (files.length > 0 && remoteRef.current) {
              showToast('Open the remote dashboard to paste files into this terminal.', 'warning');
              return;
            }
            if (files.length > 0) {
              const paths = await attachTerminalFiles(files, { sshHost: sshHostRef.current });
              if (paths.length > 0) {
                pasteText(paths.join(' '));
                return;
              }
            }
            const stripped = stripTrailingNewlines(text);
            if (stripped) pasteText(stripped);
          })().catch((err: unknown) => {
            console.warn('Terminal paste failed:', err);
          });
        }, true);
        // A TUI that left the alt screen with mouse tracking on (Codex /logout)
        // would type every mouse move into the shell; see terminalMouseReset.ts.
        // Its parser handlers go with the terminal, so it needs no dispose here.
        const mouseGuard = installAltScreenMouseReset(term);
        term.onSelectionChange(() => { selectionSeqRef.current += 1; });
        const keys = createKeyBurst((data) => {
          if (!wsRef.current || wsRef.current.readyState !== 1) return;
          // A typed key (not a paste): its echo may skip the frame batch.
          const typed = data.length <= TYPED_KEY_MAX;
          if (typed) echoCreditRef.current = grantEchoCredit(performance.now());
          const probe = typed ? probeRef.current?.noteKey(performance.now()) ?? null : null;
          wsRef.current.send(JSON.stringify(probe === null
            ? { type: 'terminal_input', terminalId, data }
            : { type: 'terminal_input', terminalId, data, probe }));
        });
        term.onData((raw) => {
          const data = mouseGuard.filterInput(raw);
          if (data === null) return;
          const tap = inputTapRef.current;
          if (tap && !pastingRef.current) tap.onData(data, readCaretContext(term));
          if (!wsRef.current || wsRef.current.readyState !== 1) return;
          if (data.length <= TYPED_KEY_MAX) {
            keys.push(data);
          } else {
            keys.flush();
            const ws = wsRef.current;
            for (let i = 0; i < data.length; i += CHUNK_SIZE) {
              const chunk = data.slice(i, i + CHUNK_SIZE);
              if (ws.readyState !== 1) break;
              ws.send(JSON.stringify({ type: 'terminal_input', terminalId, data: chunk }));
            }
          }
        });

        term.onBinary((raw) => {
          const data = mouseGuard.filterInput(raw);
          if (data === null) return;
          sendInput(wsRef.current, terminalId, data);
        });

        // Resize observer — 200ms debounce (#83: was 50ms, caused excessive resize messages).
        // xterm re-fits at once; the PTY hears the size only once a drag has settled
        // (ptyResizeSettle.ts, Nov 18 2026): each resize it hears leaves Claude's old frame in
        // scrollback. It sends the size xterm has THEN, so a later direct resize is never undone.
        const ptyResize = createPtyResizeSettler(() => {
          if (activeRef.current?.terminalId !== terminalId) return;
          sendResize(wsRef.current, terminalId, term.cols, term.rows);
        });
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        const resizeObserver = new ResizeObserver(() => {
          if (resizeTimer) clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            // Skip resize when container is hidden (e.g. detail panel overlay display:none).
            // fitAddon.fit() would resize xterm to minimum 1 row, corrupting scroll state.
            if (!container.offsetWidth || !container.offsetHeight) return;
            // Skip scroll save/restore while pending scroll restore is waiting —
            // the terminal is empty and viewportY=0 would overwrite the saved position.
            if (activeRef.current?.pendingScrollRestore !== undefined) {
              fitAddon.fit();
              ptyResize.request(term.cols, term.rows);
              term.refresh(0, term.rows - 1);
              return;
            }
            const view = markView(term);
            fitAddon.fit();
            ptyResize.request(term.cols, term.rows);
            // Force canvas repaint — required when container transitions from
            // display:none to visible (tab switch), otherwise canvas stays blank.
            term.refresh(0, term.rows - 1);
            restoreView(term, view);
          }, 200);
        });
        resizeObserver.observe(container);

        // Compute saved scroll offset BEFORE setting activeRef — read from
        // in-memory ref first, then localStorage fallback. This offset persists
        // through the entire setup/flush cycle so it's applied no matter when
        // the buffered data arrives.
        let pendingScrollRestore = savedScrollRef.current.get(terminalId) ?? 0;
        if (pendingScrollRestore === 0) {
          try {
            pendingScrollRestore = parseInt(localStorage.getItem(`term-scroll:${terminalId}`) ?? '0', 10) || 0;
            localStorage.removeItem(`term-scroll:${terminalId}`);
          } catch { /* ignore */ }
        }

        // Visibility observer — detects when the always-mounted terminal
        // becomes visible after being hidden (e.g. user switches from PROMPTS
        // tab back to TERMINAL tab). The ResizeObserver alone is unreliable here
        // because display:none → display:flex may not register as a size change
        // if xterm's canvas dimensions already match the new container size.
        let wasVisible = container.offsetWidth > 0 && container.offsetHeight > 0;
        const visibilityObserver = new IntersectionObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          const visible = entry.isIntersecting && container.offsetWidth > 0 && container.offsetHeight > 0;
          if (visible && !wasVisible) {
            // Becoming visible — force fit + canvas repaint so blank canvas
            // is replaced with the actual buffered content.
            requestAnimationFrame(() => {
              if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
              if (!container.offsetWidth || !container.offsetHeight) return;
              const view = markView(term);
              try { fitAddon.fit(); } catch { /* fit may throw if container is mid-layout */ }
              sendResize(wsRef.current, terminalId, term.cols, term.rows);
              term.refresh(0, term.rows - 1);
              if (activeRef.current.pendingScrollRestore === undefined) {
                restoreView(term, view);
              } else {
                view.marker?.dispose();
              }
            });
          }
          wasVisible = visible;
        });
        visibilityObserver.observe(container);

        activeRef.current = { terminalId, term, fitAddon, searchAddon, resizeObserver, ptyResize, keys, visibilityObserver, layoutReady: false, pendingScrollRestore };
        echoCreditRef.current = null;
        probePaintRef.current = false;
        probeRef.current = isTypingProbeEnabled() ? createTypingProbe(terminalId) : null;
        setIsAttached(true);
        setActiveTerminalId(terminalId);

        term.focus();
        // #85: Add terminal-focused class to pause scanline animation
        document.body.classList.add('terminal-focused');
        // #77 + #78: single forceCanvasRepaint call that also sets layoutReady=true.
        // Buffered output is flushed after layout is confirmed stable (inside forceCanvasRepaint).
        forceCanvasRepaint(wsRef.current, terminalId, term, fitAddon, activeRef);

        // Helper: apply saved scroll offset after data is written, then clear the flag.
        const applyPendingScroll = () => {
          if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
          const savedOffset = activeRef.current.pendingScrollRestore ?? 0;
          activeRef.current.pendingScrollRestore = undefined;
          if (savedOffset > 0) {
            const buf = term.buffer.active;
            term.scrollToLine(Math.max(0, buf.baseY - savedOffset));
          } else {
            term.scrollToBottom();
          }
          fitAddon.fit();
          term.refresh(0, term.rows - 1);
        };

        // Flush buffered output after layout is ready (#77: prevent flush before layout stabilizes)
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
            const buffered = pendingOutputRef.current.get(terminalId);
            if (buffered && buffered.length > 0) {
              // Merge all buffered chunks (up to 500) into one write — avoids
              // firing up to 500 separate xterm parser runs on session switch.
              const merged = mergeTerminalChunks(buffered);
              pendingOutputRef.current.delete(terminalId);
              pendingOutputTtlRef.current.delete(terminalId);
              term.write(merged, () => {
                if (activeRef.current?.term === term) applyPendingScroll();
              });
            } else {
              // No buffered data yet — the server reply may still be in flight.
              // Leave pendingScrollRestore set so the active output handler applies
              // it when data arrives. Fall back after 1s if no data ever comes.
              setTimeout(() => {
                if (activeRef.current?.terminalId === terminalId && activeRef.current.pendingScrollRestore !== undefined) {
                  applyPendingScroll();
                }
              }, 1000);
            }
          });
        });

        // Safety-net repaint: if the initial forceCanvasRepaint ran before the
        // container dimensions stabilised (e.g. during a session switch with CSS
        // transitions), this delayed repaint catches it. Without it the canvas
        // stays blank until the user manually resizes (e.g. minimize+restore).
        setTimeout(() => {
          if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
          // Skip scroll manipulation if pending restore hasn't been applied yet
          if (activeRef.current.pendingScrollRestore !== undefined) {
            fitAddon.fit();
            sendResize(wsRef.current, terminalId, term.cols, term.rows);
            term.refresh(0, term.rows - 1);
            return;
          }
          const view = markView(term);
          fitAddon.fit();
          sendResize(wsRef.current, terminalId, term.cols, term.rows);
          term.refresh(0, term.rows - 1);
          restoreView(term, view);
        }, 150);
      }

      setupWhenReady(60);
    },
    [detach],
  );

  // Terminal output handler — batches writes via requestAnimationFrame (#76)
  const flushActiveOutput = useCallback(() => {
    outputRafRef.current = null;
    outputTimerRef.current = null;
    if (!activeRef.current) return;
    const tid = activeRef.current.terminalId;
    const activeKey = `__active__${tid}`;

    // Drop buffers orphaned by a terminal switch. Chunks buffered under the
    // PREVIOUS active id are never drained (this flush only reads the current
    // id) and never expire (the TTL sweep in the else-branch below only tracks
    // non-active ids), so without this each switch made while output was
    // streaming leaks one buffer for the lifetime of the process.
    for (const key of pendingOutputRef.current.keys()) {
      if (key.startsWith('__active__') && key !== activeKey) {
        pendingOutputRef.current.delete(key);
      }
    }

    const pending = pendingOutputRef.current.get(activeKey);
    if (!pending || pending.length === 0) return;
    pendingOutputRef.current.delete(activeKey);

    const { term } = activeRef.current;
    // If a pending scroll restore exists, apply it after this write batch
    // instead of saving/restoring the current (possibly wrong) viewportY.
    const hasPendingRestore = activeRef.current.pendingScrollRestore !== undefined;
    // Note the view before writes and put it back after (terminalViewport.ts): a view at the
    // bottom stays at the bottom (Nov 23 2026: keeping its absolute line made a working Codex's
    // newest output slide out of view), a view scrolled up to read stays on its line.
    const view = markView(term);
    // Merge all pending chunks into one Uint8Array and write once —
    // avoids N xterm parser runs + N canvas repaints + N GC allocations.
    const merged = mergeTerminalChunks(pending);
    const timePaint = probePaintRef.current;
    probePaintRef.current = false;
    term.write(merged, () => {
      if (activeRef.current?.term !== term) {
        view.marker?.dispose();
        return;
      }
      if (timePaint) {
        const probe = probeRef.current;
        requestAnimationFrame(() => probe?.notePainted(performance.now()));
      }
      if (hasPendingRestore || autoScrollRef.current) view.marker?.dispose();
      if (hasPendingRestore) {
        // Apply the saved scroll from the previous session view
        const savedOffset = activeRef.current!.pendingScrollRestore ?? 0;
        activeRef.current!.pendingScrollRestore = undefined;
        if (savedOffset > 0) {
          const buf = term.buffer.active;
          term.scrollToLine(Math.max(0, buf.baseY - savedOffset));
        } else {
          term.scrollToBottom();
        }
      } else if (autoScrollRef.current) {
        term.scrollToBottom();
      } else {
        restoreView(term, view);
      }
    });
  }, []);

  /**
   * Schedule a flush. requestAnimationFrame is throttled to zero while the
   * window is hidden or macOS App-Naps the process, so a hidden window would
   * never drain the buffer even as PTY output keeps arriving. Fall back to a
   * timer in that case — xterm's own scrollback is bounded, so writing into it
   * converts unbounded array growth into bounded terminal state.
   */
  const scheduleOutputFlush = useCallback(() => {
    if (outputRafRef.current !== null || outputTimerRef.current !== null) return;
    if (typeof document !== 'undefined' && document.hidden) {
      outputTimerRef.current = setTimeout(flushActiveOutput, HIDDEN_FLUSH_MS);
    } else {
      outputRafRef.current = requestAnimationFrame(flushActiveOutput);
    }
  }, [flushActiveOutput]);

  const handleTerminalOutput = useCallback((terminalId: string, data: string | Uint8Array) => {
    if (activeRef.current && activeRef.current.terminalId === terminalId) {
      // Count it towards this terminal's stream position (what a reconnect resumes from).
      const sync = outputSyncRef.current;
      if (sync && sync.terminalId === terminalId) sync.offset += terminalPayloadBytes(data);
      // Buffer this chunk for the active terminal; flushed via rAF, or via a
      // timer while hidden (see scheduleOutputFlush).
      const activeBuf = pendingOutputRef.current.get(`__active__${terminalId}`) || [];
      activeBuf.push(data);
      if (activeBuf.length > MAX_ACTIVE_CHUNKS) {
        activeBuf.splice(0, activeBuf.length - MAX_ACTIVE_CHUNKS);
      }
      pendingOutputRef.current.set(`__active__${terminalId}`, activeBuf);
      const now = performance.now();
      if (probeRef.current?.noteOutput(now)) probePaintRef.current = true;
      const hidden = typeof document !== 'undefined' && document.hidden;
      // The echo fast path measures a chunk by its base64 length; a binary frame's bytes count as the same.
      const size = typeof data === 'string' ? data.length : Math.ceil(data.length / 3) * 4;
      const echo = takeEchoCredit(echoCreditRef.current, now, size, hidden);
      echoCreditRef.current = echo.credit;
      if (echo.fast) {
        // Likely the echo of a key just typed: write now, so xterm paints it on
        // the coming frame rather than one frame later (echoFastPath.ts).
        if (outputRafRef.current !== null) {
          cancelAnimationFrame(outputRafRef.current);
          outputRafRef.current = null;
        }
        if (outputTimerRef.current !== null) {
          clearTimeout(outputTimerRef.current);
          outputTimerRef.current = null;
        }
        flushActiveOutput();
      } else {
        scheduleOutputFlush();
      }
    } else {
      // TTL-based cleanup for stale buffers (#27)
      const now = Date.now();
      pendingOutputTtlRef.current.set(terminalId, now);
      // Evict buffers older than 60s
      for (const [id, ts] of pendingOutputTtlRef.current) {
        if (now - ts > 60000) {
          pendingOutputRef.current.delete(id);
          pendingOutputTtlRef.current.delete(id);
        }
      }

      const buf = pendingOutputRef.current.get(terminalId) || [];
      buf.push(data);
      if (buf.length > 500) buf.shift();
      pendingOutputRef.current.set(terminalId, buf);
    }
  }, [scheduleOutputFlush, flushActiveOutput]);

  /** The server's half of the typing probe (dev flag only; server/typingProbe.ts). */
  const handleTerminalProbe = useCallback((terminalId: string, id: number, serverMs: number) => {
    if (activeRef.current?.terminalId !== terminalId) return;
    probeRef.current?.noteServer(id, serverMs);
  }, []);

  const handleTerminalReady = useCallback((terminalId: string, sync?: { stream?: unknown; offset?: unknown }) => {
    if (activeRef.current && activeRef.current.terminalId === terminalId) {
      // Where the bytes that follow begin in the server's stream. A server that names none (an older one)
      // leaves nothing to resume from.
      const stream = sync?.stream;
      const offset = sync?.offset;
      outputSyncRef.current = typeof stream === 'string' && stream !== '' && typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0
        ? { terminalId, stream, offset }
        : null;
      requestAnimationFrame(() => {
        if (!activeRef.current || !activeRef.current.fitAddon) return;
        const { term, fitAddon } = activeRef.current;
        // Skip scroll save/restore while pending restore is waiting —
        // viewportY may be 0 on an empty terminal and would overwrite the saved position.
        if (activeRef.current.pendingScrollRestore !== undefined) {
          fitAddon.fit();
          const newCols = term.cols;
          const newRows = term.rows;
          sendResize(wsRef.current, terminalId, newCols, newRows);
          return;
        }
        const view = markView(term);
        const prevCols = term.cols;
        const prevRows = term.rows;
        fitAddon.fit();
        const newCols = term.cols;
        const newRows = term.rows;
        if (newCols !== prevCols || newRows !== prevRows) {
          sendResize(wsRef.current, terminalId, newCols, newRows);
        }
        restoreView(term, view);
      });
    }
  }, []);

  const handleTerminalClosed = useCallback((terminalId: string, reason?: string) => {
    const active = activeRef.current;
    const isActive = active?.terminalId === terminalId;
    // A close can arrive for any terminal. Do not let an unrelated terminal
    // overwrite the selected terminal's unavailable/disconnected state.
    if (active && isActive) {
      setTerminalClosed({ terminalId, reason: reason || 'closed' });
      active.term.write(
        `\r\n\x1b[31m--- Terminal ${reason || 'closed'} ---\x1b[0m\r\n`,
      );
    }
    // Prune per-terminal map entries so they don't accumulate forever.
    // savedScrollRef and autoScrollMapRef are only written on every attach/detach
    // but never deleted, so they grow unboundedly as sessions are created.
    savedScrollRef.current.delete(terminalId);
    autoScrollMapRef.current.delete(terminalId);
    pendingOutputRef.current.delete(terminalId);
    pendingOutputTtlRef.current.delete(terminalId);
  }, []);

  const sendEscapeKey = useCallback(() => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    const { terminalId } = activeRef.current;
    sendInput(wsRef.current, terminalId, '\x1b');
    activeRef.current.term.focus();
  }, []);

  const sendArrowUp = useCallback(() => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    const { terminalId } = activeRef.current;
    sendInput(wsRef.current, terminalId, '\x1b[A');
    activeRef.current.term.focus();
  }, []);

  const sendArrowDown = useCallback(() => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    const { terminalId } = activeRef.current;
    sendInput(wsRef.current, terminalId, '\x1b[B');
    activeRef.current.term.focus();
  }, []);

  const sendEnter = useCallback(() => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    const { terminalId } = activeRef.current;
    sendInput(wsRef.current, terminalId, '\r');
    activeRef.current.term.focus();
  }, []);

  // Toolbar, phone and `/`-list writes skip onData, so the `/` list drops its token first.
  const sendKeys = useCallback((data: string) => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    sendInput(wsRef.current, activeRef.current.terminalId, data);
  }, []);

  const setInputTap = useCallback((tap: TerminalInputTap | null) => {
    inputTapRef.current = tap;
  }, []);

  // Stable, so an overlay can key its listeners on `activeTerminalId` alone.
  const getTerminal = useCallback((): Terminal | null => activeRef.current?.term ?? null, []);

  const getCaretRect = useCallback((): CaretRect | null => {
    const t = activeRef.current?.term;
    return t ? readCaretRect(t) : null;
  }, []);

  const pasteToTerminal = useCallback(async () => {
    if (!activeRef.current) return;
    inputTapRef.current?.onReset();
    const { terminalId } = activeRef.current;
    if (!wsRef.current || wsRef.current.readyState !== 1) return;

    /** Helper: send text to the terminal, chunked to stay under the WS frame cap */
    const sendText = async (raw: string) => {
      const text = raw.replace(/[\r\n]+$/, '');
      if (!text) return;
      const CHUNK_SIZE = 4096;
      if (text.length <= CHUNK_SIZE) {
        wsRef.current!.send(
          JSON.stringify({ type: 'terminal_input', terminalId, data: text }),
        );
      } else {
        const ws = wsRef.current!;
        for (let i = 0; i < text.length; i += CHUNK_SIZE) {
          const chunk = text.slice(i, i + CHUNK_SIZE);
          if (i > 0) await new Promise((r) => setTimeout(r, 5));
          if (ws.readyState !== 1) break;
          ws.send(
            JSON.stringify({ type: 'terminal_input', terminalId, data: chunk }),
          );
        }
      }
    };

    // Strategy 1: Full Clipboard API (supports text + images)
    try {
      const { text, imageBlobs } = await readClipboard();
      if (imageBlobs.length > 0 && remoteRef.current) {
        showToast('Open the remote dashboard to paste files into this terminal.', 'warning');
        return;
      }
      if (imageBlobs.length > 0) {
        const images = imageBlobs.map((blob, i) =>
          new File([blob], `clipboard-${Date.now()}-${i}.${blob.type.split('/')[1] || 'png'}`, { type: blob.type }));
        const paths = await attachTerminalFiles(images, { sshHost: sshHostRef.current });
        if (paths.length > 0) {
          await sendText(paths.join(' '));
          activeRef.current?.term.focus();
          return;
        }
      }
      if (text) {
        await sendText(text);
        activeRef.current?.term.focus();
        return;
      }
    } catch {
      // Fall through to legacy fallbacks
    }

    // Strategy 2: Hidden textarea + execCommand fallback
    let fallbackText: string | null = null;
    try {
      const textarea = document.createElement('textarea');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      document.execCommand('paste');
      fallbackText = textarea.value;
      document.body.removeChild(textarea);
    } catch {
      // execCommand paste not supported
    }

    // Strategy 3: Prompt as last resort
    if (!fallbackText) {
      fallbackText = window.prompt('Paste text to send to terminal:');
    }

    if (fallbackText) {
      await sendText(fallbackText);
    }
    activeRef.current?.term.focus();
  }, []);

  const attachFiles = useCallback(async (files: File[]) => {
    if (!activeRef.current || files.length === 0 || remoteRef.current) return;
    inputTapRef.current?.onReset();
    const paths = await attachTerminalFiles(files, { sshHost: sshHostRef.current });
    const term = activeRef.current?.term;
    if (!term || paths.length === 0) return;
    pastingRef.current = true;
    try {
      term.paste(paths.join(' '));
    } finally {
      pastingRef.current = false;
    }
    term.focus();
  }, []);

  const refitTerminal = useCallback(() => {
    if (!activeRef.current) return;
    const { terminalId, term, fitAddon } = activeRef.current;

    // #79: Don't clear terminal — preserve scrollback context.
    // Just refit and refresh canvas to fix layout issues.
    requestAnimationFrame(() => {
      if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
      const view = markView(term);
      fitAddon.fit();
      sendResize(wsRef.current, terminalId, term.cols, term.rows);
      term.refresh(0, term.rows - 1);
      restoreView(term, view);
    });
  }, []);

  const toggleFullscreenFn = useCallback(() => {
    setIsFullscreen((prev) => !prev);
  }, []);

  const reparent = useCallback((newContainer: HTMLElement) => {
    if (!activeRef.current) return;
    const { terminalId, term, fitAddon, resizeObserver } = activeRef.current;
    const xtermEl = term.element;
    if (!xtermEl || xtermEl.parentElement === newContainer) return;

    // Move xterm element to new container
    newContainer.appendChild(xtermEl);
    newContainer.style.background = term.options.theme?.background ?? '';

    // Replace resize observer to track new container dimensions (#29: disconnect old before replacing)
    resizeObserver.disconnect();
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const newObserver = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!activeRef.current) return;
        if (!newContainer.offsetWidth || !newContainer.offsetHeight) return;
        const view = markView(activeRef.current.term);
        activeRef.current.fitAddon.fit();
        activeRef.current.ptyResize.request(activeRef.current.term.cols, activeRef.current.term.rows);
        activeRef.current.term.refresh(0, activeRef.current.term.rows - 1);
        restoreView(activeRef.current.term, view);
      }, 200); // #83: match main resize debounce
    });
    newObserver.observe(newContainer);
    activeRef.current.resizeObserver = newObserver;

    // Refit + repaint in the new container
    requestAnimationFrame(() => {
      if (!activeRef.current || activeRef.current.terminalId !== terminalId) return;
      forceCanvasRepaint(wsRef.current, terminalId, term, fitAddon, activeRef);
      term.focus();
    });
  }, []);

  const scrollToBottom = useCallback(() => {
    if (activeRef.current) {
      activeRef.current.term.scrollToBottom();
    }
  }, []);

  const toggleAutoScroll = useCallback(() => {
    setAutoScrollEnabled((prev) => {
      const next = !prev;
      autoScrollRef.current = next;
      // Persist per-terminal
      if (activeRef.current) {
        autoScrollMapRef.current.set(activeRef.current.terminalId, next);
      }
      return next;
    });
  }, []);

  // Listen for global shortcut event to scroll terminal to bottom
  useEffect(() => {
    const handler = () => {
      if (activeRef.current?.term.element?.getClientRects().length) scrollToBottom();
    };
    document.addEventListener('terminal:scrollToBottom', handler);
    return () => document.removeEventListener('terminal:scrollToBottom', handler);
  }, [scrollToBottom]);

  /** Clear the terminal display and replay buffered output from the server. */
  const refreshOutput = useCallback(() => {
    if (!activeRef.current) return;
    const { term, terminalId } = activeRef.current;
    term.clear();
    // A repaint from the server's ring: everything, not a resume. The `terminal_ready` that answers
    // sets the position again.
    outputSyncRef.current = null;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId }));
    }
  }, []);

  /** Clear this terminal's output for good. The server empties its replay ring
   *  and announces it to every subscriber (`terminal_cleared`, handled below),
   *  so the screen is cleared at the same point of the output stream as the
   *  ring: clearing here first would let bytes printed in between survive on
   *  screen but vanish from the replay. With the socket down there is no one
   *  to ask, so the screen clears locally. `term.clear()` keeps the cursor's line; a TUI redraws the rest
   *  on its next update. Nothing is written to the PTY. */
  const clearOutput = useCallback(() => {
    if (!activeRef.current) return;
    const { term, terminalId } = activeRef.current;
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'terminal_clear', terminalId }));
      return;
    }
    term.clear();
  }, []);

  const handleTerminalCleared = useCallback((terminalId: string) => {
    if (activeRef.current?.terminalId !== terminalId) return;
    activeRef.current.term.clear();
    // The server started a new stream with the clear: the old position names nothing now.
    outputSyncRef.current = null;
  }, []);

  const scrollPageUp = useCallback(() => {
    if (activeRef.current) {
      activeRef.current.term.scrollPages(-1);
    }
  }, []);

  const scrollPageDown = useCallback(() => {
    if (activeRef.current) {
      activeRef.current.term.scrollPages(1);
    }
  }, []);

  /**
   * Record the PTY's real geometry, reported by the server on subscribe and
   * after any resize. In pan mode this is the width the canvas renders at, so
   * a change must trigger a refit — otherwise a phone keeps panning across a
   * width the PTY no longer has.
   */
  const handleTerminalGeometry = useCallback((terminalId: string, cols: number) => {
    widthRulesRef.current.ptyCols = Number.isFinite(cols) ? cols : null;
    const active = activeRef.current;
    if (!active || active.terminalId !== terminalId) return;
    // The wrapper reads the new ptyCols and re-widens the canvas. Safe in wrap
    // mode too: resolveRenderCols ignores ptyCols there.
    try { active.fitAddon.fit(); } catch { /* container mid-layout */ }
  }, []);

  /**
   * Switch between panning at the PTY's width and wrapping to the container.
   * Only the local canvas changes — the PTY is never resized either way, so
   * this cannot affect what any other device sees.
   */
  const setWidthMode = useCallback((mode: TerminalWidthMode) => {
    widthRulesRef.current.mode = mode;
    setWidthModeState(mode);
    if (mode !== 'fit') setFitState(null);
    const active = activeRef.current;
    if (!active) return;
    try {
      active.fitAddon.fit();
      active.term.refresh(0, active.term.rows - 1);
    } catch { /* container mid-layout */ }
  }, []);

  /**
   * A phone's text size (A− / A+, AASC-45). Local like the width mode: a refit
   * at the new size, never a resize of the PTY (`sendResize` stays gated by
   * the device rule).
   */
  const setTextSize = useCallback((px: number) => {
    if (!Number.isFinite(px) || px <= 0) return;
    widthRulesRef.current.fontSize = px;
    setTextSizeState(px);
    const active = activeRef.current;
    if (!active) return;
    try {
      active.fitAddon.fit();
      active.term.refresh(0, active.term.rows - 1);
    } catch { /* container mid-layout */ }
  }, []);

  const scrollToLine = useCallback((line: number) => {
    if (activeRef.current) {
      activeRef.current.term.scrollToLine(line);
    }
  }, []);

  // Retained sessions share one relay. Leaving the cache or losing a grant
  // removes only this terminal's subscription, never the computer's other terminals.
  useEffect(() => {
    if (!remote || !ws || !activeTerminalId) return;
    const holder = socketHolderRef.current;
    return () => {
      if (subscribedSocketRef.current !== ws || subscribedTerminalIdRef.current !== activeTerminalId) return;
      if (releaseTerminal(ws, activeTerminalId, holder) && ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'terminal_disconnect', terminalId: activeTerminalId }));
      }
      subscribedSocketRef.current = null;
      subscribedTerminalIdRef.current = null;
    };
  }, [remote, ws, activeTerminalId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (pendingSetupObserverRef.current) {
        pendingSetupObserverRef.current.disconnect();
        pendingSetupObserverRef.current = null;
      }
      if (outputRafRef.current !== null) {
        cancelAnimationFrame(outputRafRef.current);
        outputRafRef.current = null;
      }
      if (outputTimerRef.current !== null) {
        clearTimeout(outputTimerRef.current);
        outputTimerRef.current = null;
      }
      if (activeRef.current) {
        activeRef.current.resizeObserver.disconnect();
        activeRef.current.visibilityObserver?.disconnect();
        activeRef.current.ptyResize.cancel();
        activeRef.current.keys.flush();
        disposeAfterOpenTimers(activeRef.current.term);
        activeRef.current = null;
      }
    };
  }, []);

  // Alt+F11 fullscreen
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'F11' && e.altKey && activeRef.current?.term.element?.getClientRects().length) {
        e.preventDefault();
        setIsFullscreen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const lineAtClientY = useCallback((clientY: number): { line: number; text: string } | null => {
    const active = activeRef.current;
    const screen = active?.term.element?.querySelector('.xterm-screen');
    if (!active || !screen) return null;
    const rect = screen.getBoundingClientRect();
    const row = rowAtOffset(clientY - rect.top, rect.height, active.term.rows);
    if (row === null) return null;
    const buf = active.term.buffer.active;
    return logicalLineAt(buf, buf.viewportY + row);
  }, []);

  const revealLine = useCallback((bookmark: { line: number; text: string }): boolean => {
    const active = activeRef.current;
    if (!active) return false;
    const { term } = active;
    const line = locateBookmark(term.buffer.active, bookmark);
    if (line === null) return false;
    // A third of the way down, so the lines that led up to it show too.
    term.scrollToLine(Math.max(0, line - Math.floor(term.rows / 3)));
    term.selectLines(line, line);
    setTimeout(() => {
      if (activeRef.current?.term === term) term.clearSelection();
    }, REVEAL_MARK_MS);
    return true;
  }, []);

  const readRecentText = useCallback((options?: { lines?: number; sinceAbsLine?: number }): { text: string; absBottom: number } => {
    const active = activeRef.current;
    if (!active) return { text: '', absBottom: 0 };
    const { term } = active;
    const buf = term.buffer.active;
    const absBottom = buf.baseY + term.rows; // one past the last line
    const lineCount = options?.lines ?? 30;
    let absStart: number;
    if (typeof options?.sinceAbsLine === 'number') {
      absStart = Math.max(0, options.sinceAbsLine);
    } else {
      absStart = Math.max(0, absBottom - lineCount);
    }
    const parts: string[] = [];
    for (let abs = absStart; abs < absBottom; abs++) {
      const line = buf.getLine(abs);
      if (!line) continue;
      parts.push(line.translateToString(true));
    }
    // Strip control characters and collapse whitespace
    const text = parts
      .join('\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { text, absBottom };
  }, []);

  return {
    containerRef,
    attach,
    detach,
    handleTerminalGeometry,
    widthMode,
    setWidthMode,
    fitState,
    textSize,
    setTextSize,
    isAttached,
    activeTerminalId,
    terminalClosed,
    toggleFullscreen: toggleFullscreenFn,
    isFullscreen,
    sendEscape: sendEscapeKey,
    sendArrowUp,
    sendArrowDown,
    sendEnter,
    sendKeys,
    pasteToTerminal,
    attachFiles,
    refitTerminal,
    handleTerminalOutput,
    handleTerminalProbe,
    handleTerminalReady,
    handleTerminalClosed,
    reparent,
    scrollToBottom,
    refreshOutput,
    clearOutput,
    handleTerminalCleared,
    scrollPageUp,
    scrollPageDown,
    scrollToLine,
    autoScrollEnabled,
    toggleAutoScroll,
    readRecentText,
    lineAtClientY,
    revealLine,
    getXtermSelection: () => {
      const t = activeRef.current?.term;
      if (!t || !t.hasSelection()) return null;
      const sel = t.getSelection();
      return sel ? sel : null;
    },
    hasXtermSelection: () => {
      const t = activeRef.current?.term;
      return !!(t && t.hasSelection());
    },
    getSelectionSeq: () => selectionSeqRef.current,
    setInputTap,
    getCaretRect,
    getSearchAddon: () => activeRef.current?.searchAddon ?? null,
    getTerminal,
    focusTerminal: () => activeRef.current?.term.focus(),
    clearXtermSelection: () => activeRef.current?.term.clearSelection(),
  };
}
