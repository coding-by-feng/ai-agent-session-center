/**
 * Centralized tooltip copy for all icon/action buttons in the detail-panel area.
 *
 * Each entry is { label, description?, shortcut? } and is consumed by the
 * <Tooltip> component. Keep label short (≤ 4 words). Description is one
 * sentence (≤ 120 chars) explaining what the action does and when to use it.
 */

export interface TooltipCopy {
  label: string;
  description?: string;
  shortcut?: string;
}

export const tooltips = {
  // ---- DetailTabs: split / float toggles + search ----
  mergeProjectTerminal: {
    label: 'Merge with Terminal',
    description: 'Show Terminal and Project side-by-side in this tab with a draggable divider.',
  },
  splitProjectTerminal: {
    label: 'Separate tabs',
    description: 'Stop the side-by-side view and return Terminal and Project to individual tabs.',
  },
  stackProjectTerminal: {
    label: 'Stack over Terminal',
    description: 'Show Terminal on top and Project below in this tab, split by a draggable horizontal divider.',
  },
  unstackProjectTerminal: {
    label: 'Separate tabs',
    description: 'Stop the stacked view and return Terminal and Project to individual tabs.',
  },
  // The same layouts with the BROWSER tab in Project's place (Dec 8 2026).
  mergeBrowserTerminal: {
    label: 'Merge with Terminal',
    description: 'Show Terminal and Browser side-by-side in this tab with a draggable divider.',
  },
  splitBrowserTerminal: {
    label: 'Separate tabs',
    description: 'Stop the side-by-side view and return Terminal and Browser to individual tabs.',
  },
  stackBrowserTerminal: {
    label: 'Stack under Terminal',
    description: 'Show Terminal on top and Browser below in this tab, split by a draggable horizontal divider.',
  },
  unstackBrowserTerminal: {
    label: 'Separate tabs',
    description: 'Stop the stacked view and return Terminal and Browser to individual tabs.',
  },
  floatProject: {
    label: 'Detach Project into its own window',
    description: 'Open the Project browser in a separate OS window you can drag to another monitor.',
  },
  floatBrowser: {
    label: 'Detach Browser into its own window',
    description: "Open this session's page in a separate OS window you can drag to another monitor. With no page open yet, it shows the Browser tab.",
  },
  floatQueue: {
    label: 'Detach Queue into its own window',
    description: "Open this session's queue in a separate OS window you can drag to another monitor. The queue here folds down to its header.",
  },
  collapseQueue: {
    label: 'Collapse the queue',
    description: 'Fold it down to its header. The queue keeps running while it is folded.',
  },
  expandQueue: {
    label: 'Expand the queue',
    description: 'Show the whole queue again.',
  },
  floatSessionPopOut: {
    label: 'Detach session into its own window',
    description: 'Open every tab of this session in a separate OS window you can drag to another monitor.',
  },
  sessionPin: {
    label: 'Pin session',
    description: 'Keep this session fixed at the top of the list and auto-recreate it if it dies or the app restarts.',
  },
  sessionUnpin: {
    label: 'Unpin session',
    description: 'Stop keeping this session fixed and auto-recreating it.',
  },
  // RECENT's Put down on each card (Nov 23 2026; shared Tooltip since Nov 24 so it shows on focus too).
  recentPutDown: {
    label: 'Put down for today',
    description: 'Hide it from Recent until midnight. It stays in its room.',
  },
  // The strip toolbar's toggle for the built-in PINNED frame. One label, the
  // pressed state says which: a toggle's name stays put. Empty = on, but the
  // frame has nothing to list (nothing pinned, or filtered out).
  pinnedRoomShown: {
    label: 'Pinned room',
    description: 'Every pinned session in one frame at the top of the list, each still in its own room or project; click to hide it.',
  },
  pinnedRoomHidden: {
    label: 'Pinned room',
    description: 'Hidden; click to show every pinned session in one frame at the top of the list.',
  },
  pinnedRoomEmpty: {
    label: 'Pinned room',
    description: 'On, but no pinned session is listed here; click to turn it off.',
  },
  searchPrev: {
    label: 'Previous match',
    description: 'Jump to the previous search hit in the current tab.',
    shortcut: 'Shift+Enter',
  },
  searchNext: {
    label: 'Next match',
    description: 'Jump to the next search hit in the current tab.',
    shortcut: 'Enter',
  },
  searchClose: {
    label: 'Close search',
    description: 'Hide the search bar and clear the current query.',
    shortcut: 'Esc',
  },

  termPopOut: {
    label: 'Pop out to a window',
    description: 'Open this terminal in a separate window you can drag to another monitor.',
  },

  // ---- TerminalToolbar ----
  termTheme: {
    label: 'Terminal theme',
    description: 'Pick a color theme for this terminal. Per-session preference is remembered.',
  },
  termSendEsc: {
    label: 'Send Escape',
    description: 'Press the Esc key inside the terminal — useful to dismiss menus or cancel input.',
  },
  termPaste: {
    label: 'Paste from clipboard',
    description: 'Paste the system clipboard into the terminal at the cursor.',
  },
  termAttach: {
    label: 'Attach files',
    description: 'Pick files to upload; their saved paths are typed at the prompt. You can also paste files.',
  },
  termSendUp: {
    label: 'Send Up arrow',
    description: 'Step backward through the shell history without leaving the mouse.',
  },
  termSendDown: {
    label: 'Send Down arrow',
    description: 'Step forward through the shell history without leaving the mouse.',
  },
  termSendEnter: {
    label: 'Send Enter',
    description: 'Submit the current line in the terminal (equivalent to pressing Return).',
  },
  termScrollBottom: {
    label: 'Scroll to bottom',
    description: 'Jump to the latest output. New output keeps you pinned at the bottom from now on.',
  },
  termRefresh: {
    label: 'Refresh terminal',
    description: 'Clear the rendered buffer and replay the ring-buffer snapshot from the server.',
  },
  termClear: {
    label: 'Clear output',
    description: 'Clear this terminal’s screen and scrollback, on every device showing it. '
      + 'It stays cleared after a refresh. Nothing is sent to the program running in it.',
  },
  termRestart: {
    label: 'Restart session',
    description: 'Quit the agent in this terminal and reconnect the same session in a fresh one, '
      + 'with the same name, model and effort. Asks first if it is mid-turn.',
  },
  termNewSession: {
    label: 'New session like this',
    description: 'Start a new session reusing this session’s command, working directory, and config.',
  },
  termFork: {
    label: 'Fork this session',
    description: 'Create a new Claude session that branches from the current conversation history.',
  },
  termSpeak: {
    label: 'Speak latest output',
    description: 'Hold to read the most recent terminal output aloud via TTS. Hold Space when focused.',
  },
  termVoiceHold: {
    label: 'Talk to Claude',
    description: "Click to dictate with Claude Code's own voice mode; click again to stop. Needs voice on in Claude (/voice) and this Mac's microphone.",
  },
  termVoiceHoldStop: {
    label: 'Stop talking to Claude',
    description: 'Listening. Click to stop and let Claude type what you said.',
  },
  termCall: {
    label: 'Call this session',
    description: 'A voice call with this session: what you say goes to it as a prompt, and its answer is read aloud. Uses the OpenAI key in Settings → Voice.',
  },
  termCallEnd: {
    label: 'End call',
    description: 'Ends the voice call with this session.',
  },
  // Dec 9 2026: the header's Call AASC (the Voice central, as on the phone) and the LIVE card's 📞.
  callAasc: {
    label: 'Call AASC',
    description: 'A voice call with AASC: ask about or hand work to any session. Your Voice central does the work (Settings → ADVANCED). Uses the OpenAI key in Settings → Voice.',
  },
  callAascEnd: {
    label: 'End call with AASC',
    description: 'Ends the voice call with AASC.',
  },
  termVoiceStart: {
    label: 'Start Codex voice',
    description: "Starts Codex's own spoken conversation (/voice) on this Mac's microphone and speakers.",
  },
  termVoiceStop: {
    label: 'Stop Codex voice',
    description: 'Ends the Codex voice conversation (/voice stop).',
  },
  // One microphone (Dec 3 2026): Codex voice and an AASC call never run together. The description names the session.
  termCallBlocked: {
    label: "Can't call while Codex voice is on",
    description: 'Codex voice is using the microphone.',
  },
  termVoiceBlocked: {
    label: "Can't use voice during a call",
    description: 'A call is using the microphone.',
  },
  termReconnect: {
    label: 'Reconnect terminal',
    description: 'Re-establish the PTY/SSH connection if it dropped. Buffer is restored on reconnect.',
  },
  ctrlRemoteVisibleOn: {
    label: 'Visible to other devices',
    description: 'Phones and other devices on your network can see and open this '
      + 'session. Click to hide it again.',
  },
  ctrlRemoteVisibleOff: {
    label: 'Host-only',
    description: 'Hidden from every device except this Mac — its list entry, live '
      + 'terminal output and history are all withheld. Click to share it.',
  },
  termAiPopupOn: {
    label: 'AI popup on',
    description: 'Selecting terminal text opens the Explain / Translate menu. '
      + 'Click to turn it off for this session only.',
  },
  termAiPopupOff: {
    label: 'AI popup off',
    description: 'Selecting terminal text will NOT open the Explain / Translate '
      + 'menu in this session. Click to turn it back on.',
  },
  termWrapOn: {
    label: 'Wrapping lines',
    description: 'Long lines wrap to fit the screen — easier for reading prose, '
      + 'but box drawing and tables lose their alignment. Click to pan instead.',
  },
  termWrapOff: {
    label: 'Panning (no wrap)',
    description: "Lines render at the terminal's real width — swipe sideways to "
      + 'read long ones. Box drawing, tables and diffs stay aligned. Click to wrap.',
  },
  termAutoScrollOn: {
    label: 'Auto-scroll on',
    description: 'Auto-scroll is enabled — output stays pinned to the bottom. Click to disable.',
  },
  termAutoScrollOff: {
    label: 'Auto-scroll off',
    description: 'Auto-scroll is disabled — your scroll position stays put. Click to re-enable.',
  },
  termClone: {
    label: 'Clone session',
    description: 'Start a new session reusing this command, working directory, and config.',
  },
  termSearch: {
    label: 'Find in terminal',
    description: 'Search this terminal’s output, scrollback included. Enter and Shift+Enter step through the matches; Esc closes.',
    shortcut: 'Cmd+F',
  },
  termReader: {
    label: 'Formatted view',
    description: 'Replies as formatted chat (headings, lists, code, tables) with a reply box underneath. Stays tidy when you resize the window; the terminal keeps running underneath.',
  },
  termFullscreen: {
    label: 'Fullscreen terminal',
    description: 'Maximize the terminal to take over the panel.',
    shortcut: 'Alt+F11',
  },
  termFullscreenExit: {
    label: 'Exit fullscreen',
    description: 'Return the terminal to its normal size.',
    shortcut: 'Alt+F11',
  },
  termThemePicker: {
    label: 'Terminal theme',
    description: 'Pick a color theme for this terminal. The choice is remembered per session.',
  },

  // ---- Selection popup (translate / explain) ----
  selExplainLearning: {
    label: 'Explain (learning language)',
    description: 'Open a forked session that explains the selected text in your learning language. Same language — deeper unpacking.',
  },
  selExplainNative: {
    label: 'Explain (native language)',
    description: 'Open a forked session that explains the selected text in your native language. Use when there\'s a language gap.',
  },
  selVocabNative: {
    label: 'Vocabulary (native language)',
    description: 'Open a session that explains the selected word or phrase as a dictionary entry in your native language — part of speech, definition, examples, synonyms, and its meaning in context.',
  },
  selTranslateLearning: {
    label: 'Translate (learning language)',
    description: 'Direct translation of the selection into your learning language. No explanation, no commentary — just the equivalent text.',
  },
  selTranslateNative: {
    label: 'Translate (native language)',
    description: 'Direct translation of the selection into your native language. No explanation, no commentary — just the equivalent text.',
  },
  selCustomPrompt: {
    label: 'Custom prompt',
    description: 'Type your own instruction; it\'s combined with the selected text to start a fresh floating session. Enter or ⌘/Ctrl+Enter to run. Supports / commands, $ Codex skills, and @ file references.',
  },
  floatTerminalPopOut: {
    label: 'Detach popup into its own window',
    description: 'Open this floating session in a separate OS window you can drag to another monitor.',
  },
  floatTerminalClose: {
    label: 'Close floating session',
    description: 'Close this floating terminal. The underlying session is killed.',
  },

  // ---- ProjectTab toolbar ----
  projSearchFiles: {
    label: 'Search files by name',
    description: 'Fuzzy-search for files in this project by filename.',
  },
  projSearchContent: {
    label: 'Search file contents',
    description: 'Search inside files for text matches across the project.',
    shortcut: 'Cmd+F',
  },
  projFindInFile: {
    label: 'Find in current file',
    description: 'Search inside the file open in the viewer.',
    shortcut: 'Cmd+F',
  },
  projNewFile: {
    label: 'New file',
    description: 'Create a new empty file in the currently selected folder.',
  },
  projNewFolder: {
    label: 'New folder',
    description: 'Create a new folder in the currently selected folder.',
  },
  projUpload: {
    label: 'Upload files',
    description: 'Send files from this device into the selected folder. You can also drop files or whole folders on the tree.',
  },
  projOpenInTab: {
    label: 'Open project in new tab',
    description: 'Open the project root in the standalone Project Browser view.',
  },
  projOpenExternal: {
    label: 'Open external path',
    description: 'Browse a directory outside this project (e.g. ~/.config/…) without changing the project root.',
  },
  projRevealInFinder: {
    label: 'Reveal in Finder',
    description: 'Show the current file or folder in the OS file manager.',
  },
  projCopyPath: {
    label: 'Copy file path',
    description: 'Copy the absolute path of the current file to the clipboard.',
  },
  projDownload: {
    label: 'Download file',
    description: 'Save a copy of the current file to your computer.',
  },
  projFormat: {
    label: 'Format file',
    description: 'Pretty-print JSON or XML in the current file viewer.',
  },
  projOutline: {
    label: 'Markdown outline',
    description: 'Toggle the heading outline for the current Markdown file.',
  },
  projWordWrap: {
    label: 'Word wrap',
    description: 'Wrap long lines in the file viewer instead of horizontal scrolling.',
  },
  projFullscreen: {
    label: 'Open fullscreen',
    description: 'Open the current file in a distraction-free fullscreen viewer.',
  },
  projCollapseAll: {
    label: 'Collapse all',
    description: 'Collapse every expanded folder in the file tree.',
  },
  projRefresh: {
    label: 'Refresh',
    description: 'Re-scan the file tree and reload the open file from disk.',
  },
  projCloseTab: {
    label: 'Close tab',
    description: 'Close this file tab. Unsaved edits are discarded.',
  },
  projImageZoomOut: {
    label: 'Zoom out',
    description: 'Decrease zoom on the current image.',
    shortcut: '−',
  },
  projImageZoomReset: {
    label: 'Reset zoom',
    description: 'Restore the image to 100% size.',
    shortcut: '0',
  },
  projImageFit: {
    label: 'Fit to screen',
    description: 'Scale the image so the whole frame fits the viewer.',
    shortcut: 'F',
  },
  projImageZoomIn: {
    label: 'Zoom in',
    description: 'Increase zoom on the current image.',
    shortcut: '+',
  },
  projFullscreenClose: {
    label: 'Close fullscreen',
    description: 'Exit the fullscreen viewer.',
    shortcut: 'Esc',
  },
  projMdEditEnter: {
    label: 'Edit markdown',
    description: 'Switch the current Markdown file into inline edit mode. Save with Cmd+S.',
  },
  projMdEditExit: {
    label: 'Exit edit mode',
    description: 'Discard unsaved edits and return to the rendered preview.',
  },

  // ---- SessionControlBar ----
  ctrlResume: {
    label: 'Resume session',
    description: 'Re-attach to a disconnected session — replays history and restores the working dir.',
  },
  ctrlKill: {
    label: 'Kill session',
    description: 'Terminate the underlying process and close this session. Cannot be undone.',
  },
  ctrlMute: {
    label: 'Mute session',
    description: 'Silence sound alerts for this session only.',
  },
  ctrlUnmute: {
    label: 'Unmute session',
    description: 'Re-enable sound alerts for this session.',
  },
  ctrlAlertOff: {
    label: 'Enable alerts',
    description: 'When this session finishes or needs you: a loud sound, a glowing card in the list and a desktop notification, even when muted.',
  },
  ctrlAlertOn: {
    label: 'Disable alerts',
    description: 'Stop alerting for this session’s state changes.',
  },
  ctrlAutomationOff: {
    label: 'Automation',
    description: 'Lite hooks: this session reports only start, prompt, approval, stop and end. Saves work on long unattended runs; tool activity and subagents stop showing live. Applies from its next launch.',
  },
  ctrlAutomationOn: {
    label: 'Automation on',
    description: 'This session reports only start, prompt, approval, stop and end. Turn off for full live activity from its next launch.',
  },
  // Both say what happens to a task a central already handed over (pinned by HandsOffToggle.test.tsx).
  ctrlHandsOffOff: {
    label: 'Hands off',
    description:
      'Keep every central from typing into this session or giving it tasks. They can still read it. ' +
      'A task AASC is still typing in stops; one the session is already running keeps going until it ends or you stop it.',
  },
  ctrlHandsOffOn: {
    label: 'Hands off is on',
    description:
      'No central may type into this session or give it tasks. ' +
      'A task AASC is still typing in stops; one the session is already running keeps going until it ends or you stop it. ' +
      'Click to let centrals steer it again.',
  },
} satisfies Record<string, TooltipCopy>;

export type TooltipKey = keyof typeof tooltips;
