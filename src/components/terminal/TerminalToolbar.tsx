/**
 * TerminalToolbar shows theme selector, ESC, paste icon, expand/collapse,
 * fullscreen toggle, and reconnect.
 */
import { useMemo, useRef } from 'react';
import { getThemeNames } from './themes';
import Select from '@/components/ui/Select';
import type { SelectOption } from '@/components/ui/Select';
import type { TerminalWidthMode } from '@/lib/terminalGeometry';
import type { AgentVoiceKind } from '@/lib/agentVoice';
import Tooltip from '@/components/ui/Tooltip';
import SwitchAgentMenu from './SwitchAgentMenu';
import { tooltips } from '@/lib/tooltips';
import styles from '@/styles/modules/Terminal.module.css';

/** Clipboard/paste SVG icon. */
function PasteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    </svg>
  );
}

/** Arrow-up SVG icon (send Up key). */
function ArrowUpIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  );
}

/** Enter/return SVG icon. */
function EnterIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="9 10 4 15 9 20" />
      <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </svg>
  );
}

/** Arrow-down SVG icon (send Down key). */
function ArrowDownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </svg>
  );
}

/** Magnifier: find in the terminal's output. */
function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

/** Maximize/fullscreen SVG icon. */
function MaximizeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

/** Minimize/exit-fullscreen SVG icon. */
function MinimizeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" y1="10" x2="21" y2="3" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

/** Scroll-to-bottom SVG icon (down arrow with baseline). */
function ScrollToBottomIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="4" x2="12" y2="16" />
      <polyline points="5 10 12 17 19 10" />
      <line x1="4" y1="20" x2="20" y2="20" />
    </svg>
  );
}

/** Auto-scroll toggle icon: down arrow with circular "auto" indicator. */
/** Wrap mode: a line turning back on itself. Pan mode: a horizontal
 *  double-arrow. Two distinct shapes rather than one icon plus a slash, so the
 *  current mode is readable at 14px without comparing against a remembered
 *  default. */
function WrapModeIcon({ wrapping }: { wrapping: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {wrapping ? (
        <>
          <path d="M4 6h13a4 4 0 0 1 0 8h-9" />
          <polyline points="11 11 8 14 11 17" />
          <line x1="4" y1="18" x2="6" y2="18" />
        </>
      ) : (
        <>
          <polyline points="7 8 3 12 7 16" />
          <polyline points="17 8 21 12 17 16" />
          <line x1="3" y1="12" x2="21" y2="12" />
        </>
      )}
    </svg>
  );
}

/** Sparkle — the AI selection popup. Distinct silhouette from every other
 *  toolbar glyph so the on/off state reads at 14px without a label. */
function AiPopupIcon({ active }: { active?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l1.8 4.9L18.7 9.7l-4.9 1.8L12 16.4l-1.8-4.9L5.3 9.7l4.9-1.8z" />
      {active
        ? <circle cx="18.5" cy="17.5" r="1.8" fill="currentColor" stroke="none" />
        : <line x1="4" y1="20" x2="20" y2="4" />}
    </svg>
  );
}

function AutoScrollIcon({ enabled }: { enabled: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="7 13 12 18 17 13" />
      <line x1="12" y1="6" x2="12" y2="18" />
      {enabled && <circle cx="12" cy="3" r="2" fill="currentColor" stroke="none" />}
      {!enabled && <line x1="10" y1="1" x2="14" y2="5" />}
      {!enabled && <line x1="14" y1="1" x2="10" y2="5" />}
    </svg>
  );
}

/** Clone/copy SVG icon (new session with same config). */
function CloneIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      <line x1="14" y1="11" x2="14" y2="17" />
      <line x1="11" y1="14" x2="17" y2="14" />
    </svg>
  );
}

/** Pop-out SVG icon (open in a separate window — two offset panes). */
function PopOutIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="12" height="12" rx="1.5" />
      <path d="M9 9h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10a1 1 0 0 1-1-1V9z" fill="var(--bg-panel)" />
    </svg>
  );
}

/** Fork/branch SVG icon (git fork). */
function ForkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <circle cx="18" cy="6" r="3" />
      <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
      <line x1="12" y1="12" x2="12" y2="15" />
    </svg>
  );
}

/** Refresh/replay SVG icon (circular arrow). */
function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  );
}

/** An eraser (Lucide's): "clear output". Not a bin, which would read as
 *  deleting the session. */
function ClearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
      <path d="M22 21H7" />
      <path d="m5 11 9 9" />
    </svg>
  );
}

/** Power symbol whose ring ends in an arrowhead: "quit and start again". Drawn
 *  apart from RefreshIcon's plain loop arrow, which sits next to it and only
 *  repaints the screen, and from a bare power glyph, which would read as "quit". */
function RestartIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />
      <polyline points="2.4 6.6 5.6 6.6 5.6 9.9" />
      <line x1="12" y1="2" x2="12" y2="10" />
    </svg>
  );
}

/** Microphone SVG icon (hold-to-speak). */
function MicIcon({ active }: { active?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24"
      fill={active ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
      <line x1="9" y1="22" x2="15" y2="22" />
    </svg>
  );
}

/** A phone handset: a voice call with this session (Dec 2 2026). */
function CallIcon({ active }: { active?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"
      fill={active ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" />
    </svg>
  );
}

/** Microphone with sound arcs: the agent CLI's own voice input (distinct from the TTS mic). */
function VoiceInputIcon({ active }: { active?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="3" width="6" height="11" rx="3" fill={active ? 'currentColor' : 'none'} />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <path d="M3.5 6c-1.4 2.5-1.4 6.5 0 9" />
      <path d="M20.5 6c1.4 2.5 1.4 6.5 0 9" />
    </svg>
  );
}

/** ESC key SVG icon. */
function EscIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <text x="12" y="15" textAnchor="middle" fill="currentColor" stroke="none"
        fontSize="8" fontWeight="700" fontFamily="sans-serif">ESC</text>
    </svg>
  );
}

const ReaderIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z" />
    <path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z" />
  </svg>
);

const PaperclipIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

/** 📎: a hidden multi-file picker behind an icon button. The picker is cleared after each pick, so the same file can
 *  be picked again. */
function AttachFilesButton({ onAttachFiles }: { onAttachFiles: (files: File[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Tooltip {...tooltips.termAttach}>
        <button
          type="button"
          className={styles.toolbarBtn}
          onClick={() => inputRef.current?.click()}
          aria-label={tooltips.termAttach.label}
        >
          <PaperclipIcon />
        </button>
      </Tooltip>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        data-testid="terminal-attach-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          if (files.length > 0) onAttachFiles(files);
        }}
      />
    </>
  );
}

interface TerminalToolbarProps {
  themeName: string;
  onThemeChange: (theme: string) => void;
  onFullscreen: () => void;
  onSendEscape: () => void;
  onSendArrowUp: () => void;
  onSendArrowDown: () => void;
  onSendEnter: () => void;
  onPaste: () => void;
  /** Upload the picked files and type their paths (Nov 26 2026); no 📎 button without it. */
  onAttachFiles?: (files: File[]) => void;
  onReconnect?: () => void;
  onScrollToBottom?: () => void;
  onRefreshOutput?: () => void;
  /** Clear this terminal's screen and scrollback (see useTerminal.clearOutput). */
  onClearOutput?: () => void;
  /** Per-session AI selection popup. Omit both to hide the control. */
  aiPopupEnabled?: boolean;
  onToggleAiPopup?: () => void;
  autoScrollEnabled?: boolean;
  onToggleAutoScroll?: () => void;
  /** Line-width mode. Omit both to hide the control (desktop keeps fitting). */
  wrapMode?: TerminalWidthMode;
  onToggleWrapMode?: () => void;
  onFork?: () => void;
  onClone?: () => void;
  /** Quit the agent and reconnect the same session in a fresh terminal. Hidden when omitted. */
  onRestart?: () => void;
  /** A restart is in flight: the button is shown but cannot be pressed again. */
  restartPending?: boolean;
  /** Switch agent (Dec 11 2026): the card whose agent the menu after Restart switches. Hidden when omitted. */
  switchAgentSessionId?: string;
  /** Pop this terminal out into its own OS window (Electron only). */
  onPopOut?: () => void;
  /** Open / close find-in-terminal (Nov 6 2026); no button without it. */
  onToggleSearch?: () => void;
  searchOpen?: boolean;
  /** Formatted view (internally Reader: formatted chat + composer over the terminal); no button without it. */
  onToggleReader?: () => void;
  readerOpen?: boolean;
  isFullscreen: boolean;
  showReconnect?: boolean;
  /** Show hold-to-speak mic button (TTS enabled in settings). */
  ttsEnabled?: boolean;
  ttsActive?: boolean;
  onTtsPressStart?: () => void;
  onTtsPressEnd?: () => void;
  /** The agent CLI's own voice input (lib/agentVoice.ts): one click starts, the next stops. Hidden when null. */
  agentVoice?: AgentVoiceKind | null;
  /** A voice call with this session (Dec 2 2026): starts one, or ends the one in progress. Hidden when undefined. */
  onCall?: () => void;
  /** A call with this session is starting or live. */
  callActive?: boolean;
  /** The session whose Codex voice holds the microphone: 📞 is dimmed and says so. */
  callBlockedBy?: string | null;
  /** The session a call is live with: 🎙 can't start, and says so (it can still stop). */
  voiceBlockedBy?: string | null;
  agentVoiceActive?: boolean;
  onAgentVoiceStart?: () => void;
  onAgentVoiceStop?: () => void;
  onAgentVoiceToggle?: () => void;
}

export default function TerminalToolbar({
  themeName,
  onThemeChange,
  onFullscreen,
  onSendEscape,
  onSendArrowUp,
  onSendArrowDown,
  onSendEnter,
  onPaste,
  onAttachFiles,
  onReconnect,
  onScrollToBottom,
  onRefreshOutput,
  onClearOutput,
  aiPopupEnabled,
  onToggleAiPopup,
  autoScrollEnabled = true,
  wrapMode,
  onToggleWrapMode,
  onToggleAutoScroll,
  onFork,
  onClone,
  onRestart,
  restartPending = false,
  switchAgentSessionId,
  onPopOut,
  onToggleSearch,
  searchOpen = false,
  onToggleReader,
  readerOpen = false,
  isFullscreen,
  showReconnect = false,
  ttsEnabled = false,
  ttsActive = false,
  onTtsPressStart,
  onTtsPressEnd,
  agentVoice = null,
  onCall,
  callActive = false,
  callBlockedBy = null,
  voiceBlockedBy = null,
  agentVoiceActive = false,
  onAgentVoiceStart,
  onAgentVoiceStop,
  onAgentVoiceToggle,
}: TerminalToolbarProps) {
  // One microphone (Dec 3 2026): the blocked button stays, dimmed (aria-disabled keeps its tooltip), and names why.
  const callBlocked = !callActive && !!callBlockedBy;
  const callBlockedTip = {
    ...tooltips.termCallBlocked,
    description: `Codex voice is on in ${callBlockedBy ?? 'a session'}. Turn it off with 🎙 there to start a call.`,
  };
  const voiceBlocked = !agentVoiceActive && !!voiceBlockedBy;
  const voiceBlockedTip = {
    ...tooltips.termVoiceBlocked,
    description: `A call is live with ${voiceBlockedBy ?? 'a session'}. End it to use voice input here.`,
  };
  const themeOptions = useMemo<SelectOption[]>(() => [
    { value: 'auto', label: 'Auto' },
    ...getThemeNames().map((name) => ({
      value: name,
      label: name.charAt(0).toUpperCase() + name.slice(1),
    })),
  ], []);

  return (
    <div className={styles.toolbar}>
      <Tooltip {...tooltips.termThemePicker}>
        <Select
          value={themeName}
          onChange={onThemeChange}
          options={themeOptions}
        />
      </Tooltip>

      {/* The wrapper is hidden with its key: an empty Tooltip span still took a flex gap on a desktop. */}
      <Tooltip {...tooltips.termSendEsc} triggerClassName={styles.touchOnlyBtn}>
        <button
          className={`${styles.toolbarBtn} ${styles.touchOnlyBtn}`}
          onClick={onSendEscape}
          aria-label={tooltips.termSendEsc.label}
        >
          <EscIcon />
        </button>
      </Tooltip>

      <Tooltip {...tooltips.termPaste} triggerClassName={styles.touchOnlyBtn}>
        <button
          className={`${styles.toolbarBtn} ${styles.touchOnlyBtn}`}
          onClick={onPaste}
          aria-label={tooltips.termPaste.label}
        >
          <PasteIcon />
        </button>
      </Tooltip>

      <Tooltip {...tooltips.termSendUp} triggerClassName={styles.touchOnlyBtn}>
        <button
          className={`${styles.toolbarBtn} ${styles.touchOnlyBtn}`}
          onClick={onSendArrowUp}
          aria-label={tooltips.termSendUp.label}
        >
          <ArrowUpIcon />
        </button>
      </Tooltip>

      <Tooltip {...tooltips.termSendDown} triggerClassName={styles.touchOnlyBtn}>
        <button
          className={`${styles.toolbarBtn} ${styles.touchOnlyBtn}`}
          onClick={onSendArrowDown}
          aria-label={tooltips.termSendDown.label}
        >
          <ArrowDownIcon />
        </button>
      </Tooltip>

      <Tooltip {...tooltips.termSendEnter} triggerClassName={styles.touchOnlyBtn}>
        <button
          className={`${styles.toolbarBtn} ${styles.touchOnlyBtn}`}
          onClick={onSendEnter}
          aria-label={tooltips.termSendEnter.label}
        >
          <EnterIcon />
        </button>
      </Tooltip>

      {/* After the touch-only keys, so on a desktop (where they are hidden) it sits evenly beside the next button. */}
      {onAttachFiles && <AttachFilesButton onAttachFiles={onAttachFiles} />}

      {onToggleAiPopup && (
        <Tooltip {...(aiPopupEnabled ? tooltips.termAiPopupOn : tooltips.termAiPopupOff)}>
          <button
            className={`${styles.toolbarBtn} ${aiPopupEnabled ? styles.autoScrollActiveBtn : ''}`}
            onClick={onToggleAiPopup}
            aria-pressed={!!aiPopupEnabled}
            aria-label={(aiPopupEnabled ? tooltips.termAiPopupOn : tooltips.termAiPopupOff).label}
          >
            <AiPopupIcon active={aiPopupEnabled} />
          </button>
        </Tooltip>
      )}

      {wrapMode && onToggleWrapMode && (
        <Tooltip {...(wrapMode === 'wrap' ? tooltips.termWrapOn : tooltips.termWrapOff)}>
          <button
            className={`${styles.toolbarBtn} ${wrapMode === 'pan' ? styles.autoScrollActiveBtn : ''}`}
            onClick={onToggleWrapMode}
            aria-label={(wrapMode === 'wrap' ? tooltips.termWrapOn : tooltips.termWrapOff).label}
          >
            <WrapModeIcon wrapping={wrapMode === 'wrap'} />
          </button>
        </Tooltip>
      )}

      {onToggleAutoScroll && (
        <Tooltip {...(autoScrollEnabled ? tooltips.termAutoScrollOn : tooltips.termAutoScrollOff)}>
          <button
            className={`${styles.toolbarBtn} ${autoScrollEnabled ? styles.autoScrollActiveBtn : ''}`}
            onClick={onToggleAutoScroll}
            aria-label={(autoScrollEnabled ? tooltips.termAutoScrollOn : tooltips.termAutoScrollOff).label}
          >
            <AutoScrollIcon enabled={autoScrollEnabled} />
          </button>
        </Tooltip>
      )}

      {onScrollToBottom && (
        <Tooltip {...tooltips.termScrollBottom}>
          <button
            className={styles.toolbarBtn}
            onClick={onScrollToBottom}
            aria-label={tooltips.termScrollBottom.label}
          >
            <ScrollToBottomIcon />
          </button>
        </Tooltip>
      )}

      {onRefreshOutput && (
        <Tooltip {...tooltips.termRefresh}>
          <button
            className={styles.toolbarBtn}
            onClick={onRefreshOutput}
            aria-label={tooltips.termRefresh.label}
          >
            <RefreshIcon />
          </button>
        </Tooltip>
      )}

      {onClearOutput && (
        <Tooltip {...tooltips.termClear}>
          <button
            className={styles.toolbarBtn}
            onClick={onClearOutput}
            aria-label={tooltips.termClear.label}
          >
            <ClearIcon />
          </button>
        </Tooltip>
      )}

      {onRestart && (
        <Tooltip {...tooltips.termRestart}>
          <button
            className={styles.toolbarBtn}
            onClick={onRestart}
            disabled={restartPending}
            aria-busy={restartPending || undefined}
            aria-label={tooltips.termRestart.label}
          >
            <RestartIcon />
          </button>
        </Tooltip>
      )}
      {switchAgentSessionId && <SwitchAgentMenu sessionId={switchAgentSessionId} />}

      {onClone && (
        <Tooltip {...tooltips.termClone}>
          <button
            className={styles.toolbarBtn}
            onClick={onClone}
            aria-label={tooltips.termClone.label}
          >
            <CloneIcon />
          </button>
        </Tooltip>
      )}

      {onFork && (
        <Tooltip {...tooltips.termFork}>
          <button
            className={styles.toolbarBtn}
            onClick={onFork}
            aria-label={tooltips.termFork.label}
          >
            <ForkIcon />
          </button>
        </Tooltip>
      )}


      {onPopOut && (
        <Tooltip {...tooltips.termPopOut}>
          <button
            className={styles.toolbarBtn}
            onClick={onPopOut}
            aria-label={tooltips.termPopOut.label}
          >
            <PopOutIcon />
          </button>
        </Tooltip>
      )}

      {ttsEnabled && onTtsPressStart && onTtsPressEnd && (
        <Tooltip {...tooltips.termSpeak}>
          <button
            className={`${styles.toolbarBtn}${ttsActive ? ` ${styles.autoScrollActiveBtn}` : ''}`}
            onPointerDown={(e) => { e.preventDefault(); onTtsPressStart(); }}
            onPointerUp={onTtsPressEnd}
            onPointerLeave={() => { if (ttsActive) onTtsPressEnd(); }}
            onPointerCancel={onTtsPressEnd}
            aria-label={tooltips.termSpeak.label}
          >
            <MicIcon active={ttsActive} />
          </button>
        </Tooltip>
      )}

      {agentVoice === 'hold' && onAgentVoiceStart && onAgentVoiceStop && (
        <Tooltip {...(voiceBlocked ? voiceBlockedTip : agentVoiceActive ? tooltips.termVoiceHoldStop : tooltips.termVoiceHold)}>
          <button
            className={`${styles.toolbarBtn}${agentVoiceActive ? ` ${styles.autoScrollActiveBtn}` : ''}`}
            // Keep the focus in the terminal: an Enter typed next is for Claude, not for this button.
            onMouseDown={(e) => e.preventDefault()}
            onClick={voiceBlocked ? undefined : agentVoiceActive ? onAgentVoiceStop : onAgentVoiceStart}
            aria-pressed={agentVoiceActive}
            aria-disabled={voiceBlocked || undefined}
            aria-label={voiceBlocked ? voiceBlockedTip.label : (agentVoiceActive ? tooltips.termVoiceHoldStop : tooltips.termVoiceHold).label}
          >
            <VoiceInputIcon active={agentVoiceActive} />
          </button>
        </Tooltip>
      )}

      {agentVoice === 'toggle' && onAgentVoiceToggle && (
        <Tooltip {...(voiceBlocked ? voiceBlockedTip : agentVoiceActive ? tooltips.termVoiceStop : tooltips.termVoiceStart)}>
          <button
            className={`${styles.toolbarBtn}${agentVoiceActive ? ` ${styles.autoScrollActiveBtn}` : ''}`}
            onClick={voiceBlocked ? undefined : onAgentVoiceToggle}
            aria-pressed={agentVoiceActive}
            aria-disabled={voiceBlocked || undefined}
            aria-label={voiceBlocked ? voiceBlockedTip.label : (agentVoiceActive ? tooltips.termVoiceStop : tooltips.termVoiceStart).label}
          >
            <VoiceInputIcon active={agentVoiceActive} />
          </button>
        </Tooltip>
      )}

      {onCall && (
        <Tooltip {...(callBlocked ? callBlockedTip : callActive ? tooltips.termCallEnd : tooltips.termCall)}>
          <button
            type="button"
            className={`${styles.toolbarBtn}${callActive ? ` ${styles.autoScrollActiveBtn}` : ''}`}
            onClick={callBlocked ? undefined : onCall}
            aria-pressed={callActive}
            aria-disabled={callBlocked || undefined}
            aria-label={callBlocked ? callBlockedTip.label : (callActive ? tooltips.termCallEnd : tooltips.termCall).label}
          >
            <CallIcon active={callActive} />
          </button>
        </Tooltip>
      )}

      {onToggleSearch && (
        <Tooltip {...tooltips.termSearch}>
          <button
            className={`${styles.toolbarBtn} ${searchOpen ? styles.autoScrollActiveBtn : ''}`}
            onClick={onToggleSearch}
            aria-label={tooltips.termSearch.label}
            aria-pressed={searchOpen}
          >
            <SearchIcon />
          </button>
        </Tooltip>
      )}

      {onToggleReader && (
        <Tooltip {...tooltips.termReader}>
          <button
            className={`${styles.toolbarBtn} ${readerOpen ? styles.autoScrollActiveBtn : ''}`}
            onClick={onToggleReader}
            aria-label={tooltips.termReader.label}
            aria-pressed={readerOpen}
            data-testid="terminal-reader-toggle"
          >
            <ReaderIcon />
          </button>
        </Tooltip>
      )}

      <Tooltip {...(isFullscreen ? tooltips.termFullscreenExit : tooltips.termFullscreen)}>
        <button
          className={styles.toolbarBtn}
          onClick={onFullscreen}
          aria-label={(isFullscreen ? tooltips.termFullscreenExit : tooltips.termFullscreen).label}
        >
          {isFullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
        </button>
      </Tooltip>

      {showReconnect && onReconnect && (
        <Tooltip {...tooltips.termReconnect}>
          <button
            className={`${styles.toolbarBtn} ${styles.reconnectBtn}`}
            onClick={onReconnect}
            aria-label={tooltips.termReconnect.label}
          >
            RECONNECT
          </button>
        </Tooltip>
      )}
    </div>
  );
}
