/**
 * SessionTerminal — the session screen's Terminal segment (AASC-45).
 *
 *   ● Live                                      ⋯  state · more actions
 *   ┌──────────────────────────────────────────┐
 *   │ xterm: fitted to the width, or panned     │  pinch = a visual zoom, with pan
 *   │                              [↓ Latest]  │  only while scrolled up
 *   └──────────────────────────────────────────┘
 *   Your Mac is driving            [Take control]  only when this phone can't type
 *   [ Type into the terminal…            🎙 ⏎ ]   raw input line, not the chat's box; in the app a
 *                                                  tap-to-talk mic fills it (Nov 16 2026, never sends)
 *   esc tab ctrl ↑ ↓ ← → 1 2 3 ⏎                   key bar, scrolls sideways
 *
 * The phone never resizes the shared PTY (`mayDrivePtyGeometry` is false on
 * phones). The width picks itself (Oct 23 2026: the Fit/Pan switch, A− / A+ and the
 * size label are gone — Fit could never fit a wide CLI on a phone): the local font
 * shrinks until the PTY's real columns fit, and below ~7 px it pans at the reading
 * size; pinch scales the drawn canvas; ⋯ still offers Wrap. None of them changes a column. It's built on
 * `useTerminal` directly (TerminalContainer draws the classic phone input), so
 * the replay ring, `verifySettled` and the resize guard all apply as they do there.
 *
 * Ask AI (⋯ → Ask AI about the terminal, AASC-57): with text selected in xterm (a hardware pointer) it asks about
 * that; otherwise it shows the terminal's recent text in a sheet the system's handles
 * can select (a touch can't drag-select in xterm, and holding a line bookmarks it).
 * The popup forks the session of THIS terminal (`spawnTerminalId`), as the desktop's
 * terminal popup does. Agent terminals only, never the plain shell.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Session } from '@/types';
import { Button, EmptyState } from '../kit';
import { CloseIcon, EllipsisIcon } from '../kit/kitIcons';
import { useSoftKeyboardOpen } from '../app/useSoftKeyboardOpen';
import DrivingBanner from '../chat/DrivingBanner';
import ZoomViewport from '../terminal/ZoomViewport';
import PhoneKeyBar from '../terminal/PhoneKeyBar';
import RawInputLine from '../terminal/RawInputLine';
import DictateButton from '../DictateButton';
import { usePhoneDictation } from '@/hooks/usePhoneDictation';
import { insertDictation } from '@/lib/phoneDictation';
import CommandsInput from '../terminal/CommandsInput';
import TerminalMoreSheet from '../terminal/TerminalMoreSheet';
import { useAtBottom } from '../terminal/useAtBottom';
import { ExitFullscreenIcon } from '../phoneIcons';
import { useTerminal } from '@/hooks/useTerminal';
import { useControlBaton } from '@/hooks/useControlBaton';
import { useTerminalBookmarks } from '@/hooks/useTerminalBookmarks';
import { useLongPress, type LongPressPoint } from '@/hooks/useLongPress';
import { usePhoneAiScopeOn, usePhoneAiStore } from '@/stores/phoneAiStore';
import type { AiSource } from '@/lib/floatingSpawn';
import { phoneTerminalAiScope } from '@/lib/phoneAiScopes';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { sessionHasChat } from '@/lib/chat/phoneRoutes';
import { detectCli } from '@/lib/cliDetect';
import { useWsStore } from '@/stores/wsStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { submitComposed } from '@/lib/terminalCompose';
import { bookmarkLabel, type TerminalBookmark } from '@/lib/terminalBookmarks';
import type { TerminalWidthMode } from '@/lib/terminalGeometry';
import { pressKey, type KeyBarKey } from '@/lib/chat/terminalKeys';
import { zoomLabel } from '@/lib/chat/terminalZoom';
import { copyText } from '@/lib/chat/copyText';
import { phoneTerminalTheme } from '@/lib/phoneThemes';
import { showToast } from '@/components/ui/ToastContainer';
import '@xterm/xterm/css/xterm.css';
import styles from '@/styles/modules/mobile/PhoneTerminal.module.css';
import { readTerminalMessage } from '@/lib/terminalFrame';

const PhoneSelectionAi = lazy(() => import('../ai/PhoneSelectionAi'));
const TerminalTextSheet = lazy(() => import('../ai/TerminalTextSheet'));

/** How much of the terminal "Ask AI" shows as selectable text. */
const AI_TEXT_LINES = 400;

/** The reading size a phone starts at (the classic phone terminal's). */
const DEFAULT_TEXT_SIZE = 11;
const PREFS_KEY = 'aasc.phoneTerminal';

interface Prefs {
  mode: TerminalWidthMode;
  size: number;
}

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    // Wrap (from ⋯) or the automatic width; a "pan" chosen before Oct 23 2026 reads as automatic.
    const mode = raw.mode === 'wrap' ? 'wrap' : 'fit';
    const size = typeof raw.size === 'number' && raw.size >= 6 && raw.size <= 24 ? raw.size : DEFAULT_TEXT_SIZE;
    return { mode, size };
  } catch {
    return { mode: 'fit', size: DEFAULT_TEXT_SIZE };
  }
}

function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: the choice lasts until the page reloads */
  }
}

interface ViewProps {
  ws: WebSocket | null;
  session: Session;
  terminalId: string;
  /** The session whose baton gates typing; null for the plain shell (no baton). */
  controlSessionId: string | null;
  /** The Commands tab's plain shell (SessionCommands): its own keys and line, no status row. */
  shell?: boolean;
  /** What the line holds as it opens (never sent by itself). */
  initialLine?: string;
  onReconnect?: () => void;
  /** The terminal ended, or was closed to this phone. */
  onClosed?: () => void;
}

export function PhoneTerminalView({ ws, session, terminalId, controlSessionId, shell = false, initialLine = '', onReconnect, onClosed }: ViewProps) {
  // The phone's theme paints its terminal too (AASC-58), live as it changes.
  const themeName = useSettingsStore((s) => s.themeName);
  const palette = useMemo(() => phoneTerminalTheme(themeName), [themeName]);
  const term = useTerminal({ ws, palette, projectPath: session.projectPath });
  const {
    attach, setWidthMode, setTextSize, handleTerminalOutput, handleTerminalGeometry, handleTerminalCleared,
    handleTerminalReady, handleTerminalClosed, reparent, containerRef, isFullscreen, sendKeys, lineAtClientY, revealLine,
  } = term;
  const wsConnected = useWsStore((s) => s.connected);
  const baton = useControlBaton(controlSessionId);
  const locked = baton.mode === 'spectator';
  const keyboardOpen = useSoftKeyboardOpen();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [closed, setClosed] = useState(false);
  const [geometry, setGeometry] = useState<{ cols: number; rows: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const [line, setLine] = useState(initialLine);
  const [sending, setSending] = useState(false);
  const fsRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fsWrapRef = useRef<HTMLDivElement>(null);
  const atBottom = useAtBottom(wrapRef, fsWrapRef);

  // This phone's width mode and reading size, before and after the terminal opens.
  useEffect(() => {
    setTextSize(prefs.size);
    setWidthMode(prefs.mode);
  }, [prefs, setTextSize, setWidthMode]);

  useEffect(() => {
    attach(terminalId);
  }, [terminalId, attach]);

  useEffect(() => {
    if (!ws) return undefined;
    const handler = (event: MessageEvent) => {
      // A JSON message, or a binary frame of terminal output (lib/terminalFrame.ts).
      const msg = readTerminalMessage(event.data);
      if (!msg || typeof msg.terminalId !== 'string' || !msg.terminalId) return;
      if (msg.type === 'terminal_output' && msg.data !== undefined) handleTerminalOutput(msg.terminalId, msg.data);
      else if (msg.type === 'terminal_geometry' && typeof msg.cols === 'number') {
        handleTerminalGeometry(msg.terminalId, msg.cols);
        if (msg.terminalId === terminalId) setGeometry({ cols: msg.cols, rows: typeof msg.rows === 'number' ? msg.rows : 0 });
      } else if (msg.type === 'terminal_cleared') handleTerminalCleared(msg.terminalId);
      // With the stream position the bytes that follow begin at: what a reconnect resumes from.
      else if (msg.type === 'terminal_ready') handleTerminalReady(msg.terminalId, { stream: msg.stream, offset: msg.offset });
      else if (msg.type === 'terminal_closed') {
        handleTerminalClosed(msg.terminalId, typeof msg.reason === 'string' ? msg.reason : undefined);
        if (msg.terminalId === terminalId) {
          setClosed(true);
          onClosed?.();
        }
      } else if (msg.type === 'terminal_error' && msg.terminalId === terminalId && typeof msg.error === 'string') {
        setNotice(msg.error);
      }
    };
    ws.addEventListener('message', handler);
    return () => ws.removeEventListener('message', handler);
  }, [ws, terminalId, handleTerminalOutput, handleTerminalGeometry, handleTerminalCleared, handleTerminalReady, handleTerminalClosed, onClosed]);

  // Full screen moves the xterm element into the overlay and back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const target = isFullscreen ? fsRef.current : containerRef.current;
      if (target) reparent(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [isFullscreen, reparent, containerRef]);

  // ---- Bookmarks: hold a line ----
  const { bookmarks, add: addBookmark, remove: removeBookmark } = useTerminalBookmarks(terminalId);
  const bookmarkAt = useCallback(({ clientY }: LongPressPoint) => {
    const hit = lineAtClientY(clientY);
    if (!hit || !addBookmark(hit.line, hit.text)) {
      showToast('Hold a line with text on it to bookmark it', 'info', 2500);
      return;
    }
    navigator.vibrate?.(10);
    showToast(`Bookmarked: ${bookmarkLabel(hit.text, 48)}`, 'success', 2500);
  }, [lineAtClientY, addBookmark]);
  useLongPress({ enabled: true, targets: [containerRef, fsRef], selector: '.xterm-screen', onLongPress: bookmarkAt });
  const jumpTo = useCallback((b: TerminalBookmark) => {
    if (!revealLine(b)) showToast('That line is no longer in the terminal’s scrollback', 'info', 3000);
  }, [revealLine]);

  // ---- Width: automatic, or Wrap from ⋯ ----
  const choose = (next: Partial<Prefs>) => {
    const merged = { ...prefs, ...next };
    setPrefs(merged);
    savePrefs(merged);
  };

  // ---- Typing ----
  const typingOff = locked || closed;
  const onKey = (key: KeyBarKey) => {
    const result = pressKey({ ctrl }, key);
    setCtrl(result.ctrl);
    if (result.send) sendKeys(result.send);
  };
  const sendLine = async () => {
    const text = line.replace(/\s+$/, '');
    if (!text || typingOff || sending) return;
    setSending(true);
    setNotice(null);
    const result = await submitComposed(terminalId, text, () => setLine((cur) => (cur.replace(/\s+$/, '') === text ? '' : cur)));
    setSending(false);
    if (!result.ok) setNotice(result.message);
  };
  // ---- Tap-to-talk dictation (the app only): the words join the line, on one line, and are never sent ----
  const onSpoken = useCallback((spoken: string) => {
    const flat = spoken.replace(/\s*\n+\s*/g, ' ');
    setLine((cur) => insertDictation(cur, null, flat).text);
  }, []);
  const dictation = usePhoneDictation(onSpoken);
  const dictationError = dictation.line?.tone === 'error' ? dictation.line.text : null;
  const shownNotice = notice ?? dictationError;
  const dismissNotice = () => {
    setNotice(null);
    dictation.dismiss();
  };
  // ---- Ask AI (agent terminals only) ----
  const aiScope = phoneTerminalAiScope(terminalId);
  // On once the terminal's AI host (PhoneSelectionAi, lazy) has registered: it holds the
  // sheet ✦ opens, and it registers only while AI popups are on for the session.
  const aiOn = usePhoneAiScopeOn(aiScope) && !!controlSessionId;
  // The choices (a BottomSheet) sit under the text sheet (a kit Sheet): step the text aside while they're up.
  const aiAsking = usePhoneAiStore((s) => s.pending?.scopeId === aiScope);
  const aiSource = useMemo<AiSource>(() => ({ kind: 'terminal', spawnTerminalId: terminalId }), [terminalId]);
  const [aiText, setAiText] = useState<string | null>(null);
  const closeAiText = useCallback(() => setAiText(null), []);
  const askAi = () => {
    const picked = term.getXtermSelection()?.trim();
    if (picked) {
      usePhoneAiStore.getState().ask(aiScope, { text: picked });
      return;
    }
    setAiText(term.readRecentText({ lines: AI_TEXT_LINES }).text.replace(/\s+$/, ''));
  };

  const copyScreen = async () => {
    const { text } = term.readRecentText({ lines: geometry?.rows || 40 });
    if (!text) {
      showToast('Nothing on the screen to copy', 'info', 2500);
      return;
    }
    const copied = await copyText(text);
    showToast(copied ? 'Copied the screen' : 'Couldn’t copy on this phone', copied ? 'success' : 'error', 2500);
  };

  const live = closed ? 'Disconnected' : !wsConnected ? 'Reconnecting…' : term.isAttached ? 'Live' : 'Connecting…';
  const liveTone = closed ? 'error' : live === 'Live' ? 'live' : 'wait';
  const placeholder = closed ? 'The terminal is disconnected' : locked ? 'Take control to type here' : 'Type into the terminal…';

  const inputs = (
    <div className={styles.inputs} data-keyboard={keyboardOpen || isFullscreen ? '' : undefined}>
      {controlSessionId && <DrivingBanner sessionId={controlSessionId} />}
      {shownNotice && (
        <p className={styles.notice} role="alert">
          <span>{shownNotice}</span>
          <button type="button" className={styles.noticeClose} onClick={dismissNotice} aria-label="Dismiss">
            <CloseIcon />
          </button>
        </p>
      )}
      {dictation.line && !dictationError && (
        <p className={styles.dictateLine} role="status" data-testid="dictation-line">{dictation.line.text}</p>
      )}
      {shell ? (
        <CommandsInput
          folder={session.projectPath?.split('/').filter(Boolean).pop() ?? ''}
          value={line}
          onChange={setLine}
          onKey={sendKeys}
          onRun={() => (line.trim() === '' ? sendKeys('\r') : void sendLine())}
          disabled={typingOff}
          sending={sending}
        />
      ) : (<>
      <RawInputLine
        value={line}
        onChange={setLine}
        ctrl={ctrl}
        onCtrlCode={(code) => {
          setCtrl(false);
          sendKeys(code);
        }}
        onCtrlRelease={() => setCtrl(false)}
        disabled={typingOff}
        placeholder={placeholder}
        sending={sending}
        onSubmit={() => void sendLine()}
        trailing={<DictateButton dictation={dictation} disabled={typingOff} className={`${styles.rawSend} ${styles.rawMic}`} />}
      />
      <PhoneKeyBar ctrl={ctrl} disabled={typingOff} onKey={onKey} />
      </>)}
    </div>
  );

  /** `onShow`: this viewer is the one on screen (the full-screen copy is hidden until opened). */
  const viewer = (
    ref: typeof containerRef | typeof fsRef,
    wrap: typeof wrapRef,
    testId: string,
    onShow: boolean,
  ) => (
    <div ref={wrap} className={styles.viewerWrap}>
      <ZoomViewport zoom={zoom} onZoom={setZoom} testId={testId}>
        <div ref={ref} className={styles.xterm} data-pan={prefs.mode === 'wrap' ? undefined : ''} />
      </ZoomViewport>
      {zoom > 1 && (
        <button type="button" className={styles.zoomChip} onClick={() => setZoom(1)} aria-label={`Zoomed to ${zoomLabel(zoom)}: reset`}>
          {zoomLabel(zoom)} · Reset
        </button>
      )}
      {onShow && !atBottom && !closed && (
        <button
          type="button"
          className={styles.latest}
          onClick={term.scrollToBottom}
          aria-label="Jump to the latest output"
        >
          <span aria-hidden="true">↓</span> Latest
        </button>
      )}
      {closed && (
        <div className={styles.closed}>
          <p>The terminal is disconnected</p>
          {onReconnect && <Button small variant="primary" onClick={onReconnect}>Reconnect</Button>}
        </div>
      )}
    </div>
  );

  return (
    <div className={styles.segment} data-testid="phone-session-terminal">
      {!shell && <div className={styles.statusRow}>
        <p className={styles.state}>
          <span className={styles.dot} data-tone={liveTone} aria-hidden="true" />
          <span className={styles.stateText}>
            <span>{live}</span>
          </span>
        </p>
        <button type="button" className={styles.iconButton} onClick={() => setMoreOpen(true)} aria-label="More terminal actions" aria-haspopup="dialog">
          <EllipsisIcon />
        </button>
      </div>}
      {shell && live !== 'Live' && !closed && <p className={styles.fitNote} role="status">{live}</p>}
      {prefs.mode === 'wrap' && <p className={styles.fitNote}>Wrapping long lines. Tables and boxes may break up.</p>}

      {viewer(containerRef, wrapRef, 'phone-terminal-viewport', !isFullscreen)}
      {!isFullscreen && inputs}

      <TerminalMoreSheet
        open={moreOpen}
        onClose={closeMore}
        wrap={prefs.mode === 'wrap'}
        onToggleWrap={() => choose({ mode: prefs.mode === 'wrap' ? 'fit' : 'wrap' })}
        follow={term.autoScrollEnabled}
        onToggleFollow={term.toggleAutoScroll}
        onScrollToBottom={term.scrollToBottom}
        isFullscreen={isFullscreen}
        onToggleFullscreen={term.toggleFullscreen}
        onCopy={() => void copyScreen()}
        onRefresh={term.refreshOutput}
        onClear={term.clearOutput}
        onReconnect={closed ? onReconnect : undefined}
        bookmarks={{ list: bookmarks, onJump: jumpTo, onRemove: removeBookmark }}
        onAskAi={aiOn ? askAi : undefined}
      />

      {controlSessionId && (
        <Suspense fallback={null}>
          <PhoneSelectionAi
            scopeId={aiScope}
            originSessionId={controlSessionId}
            source={aiSource}
            overSheet
            onSpawned={closeAiText}
          />
          {aiText !== null && <TerminalTextSheet open={!aiAsking} onClose={closeAiText} text={aiText} scopeId={aiScope} />}
        </Suspense>
      )}

      {createPortal(
        <div className={styles.fullscreen} data-open={isFullscreen ? '' : undefined} aria-hidden={isFullscreen ? undefined : true}>
          <div className={styles.fsBar}>
            <span className={styles.fsTitle}>Terminal{geometry ? ` · ${geometry.cols}×${geometry.rows || '?'}` : ''}</span>
            <button type="button" className={styles.iconButton} onClick={term.toggleFullscreen} aria-label="Leave full screen">
              <ExitFullscreenIcon />
            </button>
          </div>
          {viewer(fsRef, fsWrapRef, 'phone-terminal-fullscreen', isFullscreen)}
          {isFullscreen && inputs}
        </div>,
        document.body,
      )}
    </div>
  );
}

export default function SessionTerminal({ session }: { session: Session }) {
  // Re-read on every store change: the client is stable but swaps its socket on a
  // reconnect, so a cached socket would freeze the terminal.
  const ws = useWsStore((s) => s.client?.getRawSocket() ?? null);
  const { sessionId } = session;
  const terminalId = session.terminalId ?? null;
  const canReconnect = session.source === 'ssh' || !!session.startupCommand;

  const reconnect = useCallback(() => {
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/reconnect-terminal`, { method: 'POST' }).catch(() => {});
  }, [sessionId]);

  // "Use again" on an agent without a Chat (Dec 29 2026): there is no composer, so this line takes its draft, once.
  // One line, as the line is; a Claude or Codex draft stays with its Chat.
  const takesDraft = !sessionHasChat(detectCli(session));
  const draft = useComposerDraftStore((s) => (takesDraft ? s.drafts[sessionId] ?? '' : ''));
  useEffect(() => {
    if (takesDraft && terminalId) useComposerDraftStore.getState().setDraft(sessionId, '');
  }, [takesDraft, terminalId, sessionId]);

  if (!terminalId) {
    return (
      <div className={styles.segment} data-testid="phone-session-terminal">
        <EmptyState
          title="No terminal"
          message={session.status === 'ended' ? 'This session has ended.' : 'This session has no terminal attached yet.'}
          action={canReconnect && session.status === 'ended' ? <Button variant="primary" onClick={reconnect}>Reconnect</Button> : undefined}
        />
      </div>
    );
  }

  return (
    <PhoneTerminalView
      key={terminalId}
      ws={ws}
      session={session}
      terminalId={terminalId}
      controlSessionId={sessionId}
      initialLine={draft.replace(/\s*\n+\s*/g, ' ')}
      onReconnect={canReconnect ? reconnect : undefined}
    />
  );
}
