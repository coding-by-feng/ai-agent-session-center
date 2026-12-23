/**
 * Shortcut types — keyboard shortcut bindings and action identifiers.
 */

export interface KeyCombo {
  key: string;              // e.g. '/', 'Escape', 'F11', 's'
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type ShortcutActionId =
  // Open the ＋ New menu (QuickCreateMenu): a session by project, a room, or the full form
  | 'newSession'
  | 'scrollToBottom'
  // Terminal toolbar buttons (act on the selected session's terminal)
  | 'terminalToggleAutoScroll'
  | 'terminalRefresh'
  | 'terminalClone'
  | 'terminalFork'
  | 'terminalPopOut'
  | 'switchSession1'
  | 'switchSession2'
  | 'switchSession3'
  | 'switchSession4'
  | 'switchSession5'
  | 'switchSession6'
  | 'switchSession7'
  | 'switchSession8'
  | 'switchSession9'
  | 'switchLatestSession'
  // Type a session's badge number to go to it (SessionJumpOverlay)
  | 'jumpToSession'
  // Focus the session strip's search box
  | 'searchSessions'
  // Open AGENDA, or go back to what it was opened from
  | 'toggleAgenda'
  // Open the devices panel on its Switch part, or close it (plan 18). Only where that part exists.
  | 'switchDevice'
  | 'prevComputer'
  | 'nextComputer'
  // Detail panel tabs
  | 'switchTabProject'
  | 'switchTabTerminal'
  | 'switchTabCommands'
  | 'switchTabPrompts'
  | 'switchTabAiPopups'
  | 'switchTabQueue'
  | 'switchTabAgents'
  | 'switchTabNotes'
  // File Browser
  | 'fileBrowserSearch'
  | 'fileBrowserNewFile'
  | 'fileBrowserNewFolder'
  | 'fileBrowserRefresh'
  | 'fileBrowserOpenNewTab'
  | 'fileBrowserFormat'
  | 'fileBrowserToggleOutline'
  | 'fileBrowserToggleBookmark'
  | 'fileBrowserToggleWordWrap'
  | 'fileBrowserFullscreen'
  // Floating terminal window (acts on the focused float)
  | 'floatMinimize'
  | 'floatMaximize'
  | 'floatClose';

export interface ShortcutBinding {
  actionId: ShortcutActionId;
  label: string;           // "Focus search"
  section: string;         // "Navigation" | "Actions" | "Selected Session" | "Terminal"
  combo: KeyCombo | null;  // null = unbound (no shortcut)
  defaultCombo: KeyCombo | null;  // Original default; null for file browser actions
}
