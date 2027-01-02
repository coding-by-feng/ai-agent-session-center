import { IS_LITE_CLIENT } from '@/lib/liteClient';
/**
 * TerminalToolbar — the buttons above a terminal: what you use while reading it (attach, AI popup, to the bottom, voice,
 * call, find, full screen). The rest is in More, by name (Dec 24 2026: sixteen icons in a row were too many to tell
 * apart). A touch screen also gets the keys its keyboard lacks.
 */
import { useRef } from 'react';
import type { TerminalWidthMode } from '@/lib/terminalGeometry';
import type { AgentVoiceKind } from '@/lib/agentVoice';
import IconButton from '@/components/ui/IconButton';
import lite from '@/styles/modules/LiteClient.module.css';
import Tooltip from '@/components/ui/Tooltip';
import SwitchAgentMenu from './SwitchAgentMenu';
import TerminalMoreMenu from './TerminalMoreMenu';
import {
  PasteIcon,
  ArrowUpIcon,
  EnterIcon,
  ArrowDownIcon,
  SearchIcon,
  MaximizeIcon,
  MinimizeIcon,
  ScrollToBottomIcon,
  WrapModeIcon,
  AiPopupIcon,
  CloneIcon,
  PopOutIcon,
  ForkIcon,
  RestartIcon,
  CallIcon,
  VoiceInputIcon,
  EscIcon,
  PaperclipIcon,
} from './terminalIcons';
import { tooltips } from '@/lib/tooltips';
import styles from '@/styles/modules/Terminal.module.css';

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
  /** Make this session a Global central (More menu). Hidden when omitted. */
  onMakeGlobalCentral?: () => void;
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
  /** The agent CLI's own voice input (lib/agentVoice.ts): one click starts, the next stops. Hidden when null. */
  agentVoice?: AgentVoiceKind | null;
  /** A voice call with this session (Dec 2 2026): starts one, or ends the one in progress. Hidden when undefined. */
  onCall?: () => void;
  /** A call with this session is starting or live. */
  callActive?: boolean;
  /** The session whose Codex voice holds the microphone: 📞 is dimmed and says so. */
  callBlockedBy?: string | null;
  /** This session's call is paused (Dec 24 2026): 📞 resumes it, so it says so. */
  callPaused?: boolean;
  /** The session a call is live with: 🎙 can't start, and says so (it can still stop). */
  voiceBlockedBy?: string | null;
  agentVoiceActive?: boolean;
  onAgentVoiceStart?: () => void;
  onAgentVoiceStop?: () => void;
  onAgentVoiceToggle?: () => void;
}

export default function TerminalToolbar({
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
  onMakeGlobalCentral,
  onPopOut,
  onToggleSearch,
  searchOpen = false,
  onToggleReader,
  readerOpen = false,
  isFullscreen,
  showReconnect = false,
  agentVoice = null,
  onCall,
  callActive = false,
  callBlockedBy = null,
  callPaused = false,
  voiceBlockedBy = null,
  agentVoiceActive = false,
  onAgentVoiceStart,
  onAgentVoiceStop,
  onAgentVoiceToggle,
}: TerminalToolbarProps) {
  // One microphone (Dec 3 2026): the blocked button stays, dimmed (aria-disabled keeps its tooltip), and names why.
  const callBlocked = !callActive && !callPaused && !!callBlockedBy;
  const callBlockedTip = {
    ...tooltips.termCallBlocked,
    description: `Codex voice is on in ${callBlockedBy ?? 'a session'}. Turn it off with 🎙 there to start a call.`,
  };
  const callTip = callBlocked ? callBlockedTip
    : callPaused ? tooltips.termCallResume
    : callActive ? tooltips.termCallEnd
    : tooltips.termCall;
  const voiceBlocked = !agentVoiceActive && !!voiceBlockedBy;
  const voiceBlockedTip = {
    ...tooltips.termVoiceBlocked,
    description: `A call is live with ${voiceBlockedBy ?? 'a session'}. End it to use voice input here.`,
  };

  if (IS_LITE_CLIENT) {
    return (
      <div className={lite.toolbar} role="toolbar" aria-label="Terminal">
        {onAttachFiles && <AttachFilesButton onAttachFiles={onAttachFiles} />}
        <IconButton {...(isFullscreen ? tooltips.termFullscreenExit : tooltips.termFullscreen)} onClick={onFullscreen}>
          {isFullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
        </IconButton>
        {onToggleSearch && <IconButton {...tooltips.termSearch} pressed={searchOpen} onClick={onToggleSearch}><SearchIcon /></IconButton>}
        {onPopOut && <IconButton {...tooltips.termPopOut} onClick={onPopOut}><PopOutIcon /></IconButton>}
        {onFork && <IconButton {...tooltips.termFork} onClick={onFork}><ForkIcon /></IconButton>}
        {onClone && <IconButton {...tooltips.termClone} onClick={onClone}><CloneIcon /></IconButton>}
        {switchAgentSessionId && <SwitchAgentMenu sessionId={switchAgentSessionId} />}
        {onRestart && <span className={lite.danger}>
          <IconButton {...tooltips.termRestart} tone="danger" disabled={restartPending} onClick={onRestart}><RestartIcon /></IconButton>
        </span>}
      </div>
    );
  }

  return (
    <div className={styles.toolbar}>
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
            aria-pressed={wrapMode === 'pan'}
            aria-label={(wrapMode === 'wrap' ? tooltips.termWrapOn : tooltips.termWrapOff).label}
          >
            <WrapModeIcon wrapping={wrapMode === 'wrap'} />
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
        <Tooltip {...callTip}>
          <button
            type="button"
            className={`${styles.toolbarBtn}${callActive ? ` ${styles.autoScrollActiveBtn}` : ''}`}
            onClick={callBlocked ? undefined : onCall}
            aria-pressed={callActive}
            aria-disabled={callBlocked || undefined}
            aria-label={callTip.label}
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

      <TerminalMoreMenu
        autoScrollEnabled={autoScrollEnabled}
        onToggleAutoScroll={onToggleAutoScroll}
        onRefreshOutput={onRefreshOutput}
        onClearOutput={onClearOutput}
        onRestart={onRestart}
        restartPending={restartPending}
        switchAgentSessionId={switchAgentSessionId}
        onMakeGlobalCentral={onMakeGlobalCentral}
        onClone={onClone}
        onFork={onFork}
        onPopOut={onPopOut}
        onToggleReader={onToggleReader}
        readerOpen={readerOpen}
      />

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
