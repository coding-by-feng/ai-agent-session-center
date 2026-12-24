/**
 * useKeyboardShortcuts — global keyboard shortcut handler.
 * Reads bindings from shortcutStore so users can customize keybindings.
 */
import { useEffect } from 'react';
import { useUiStore } from '@/stores/uiStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { isTerminalPassThrough } from '@/lib/shortcutKeys';
import { showToast } from '@/components/ui/ToastContainer';
import { jumpToSessionNumber } from '@/lib/sessionJump';
import { SESSION_SEARCH_FOCUS_EVENT } from '@/lib/sessionStrip';
import { DEVICES_SWITCH_EVENT } from '@/lib/devicesSwitcher';
import { AGENDA_TOGGLE_EVENT } from '@/lib/agendaToggle';
import { IS_LITE } from '@/lib/edition';
import { useQuickCreateStore } from '@/stores/quickCreateStore';
import { isPopoutWindow } from '@/lib/windowRole';
import { stepScope } from '@/lib/computerScope';
import { useComputerFilterStore, useRemoteChecksStore } from '@/stores/remoteChecksStore';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isTyping(e: KeyboardEvent): boolean {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((e.target as HTMLElement)?.isContentEditable) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useKeyboardShortcuts(): void {
  const closeModal = useUiStore((s) => s.closeModal);
  const openModal = useUiStore((s) => s.openModal);
  const activeModal = useUiStore((s) => s.activeModal);

  // IMPORTANT: Do NOT subscribe to selectedSessionId via useSessionStore((s) => s.selectedSessionId).
  // That subscription forces AppLayout to re-render on every selection change, which cascades
  // through Canvas → SceneContent → all SessionRobots → drei <Html> portals, triggering
  // React Error #185 (maximum update depth exceeded). Instead, read from getState() at
  // event-handler time so the keyboard handler always gets the latest value without
  // causing re-renders.

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const currentModal = useUiStore.getState().activeModal;
      const selectedId = useSessionStore.getState().selectedSessionId;

      // Cmd+Shift+F (macOS) / Ctrl+Shift+F — open global session content search.
      // Not in Lite: a hit opens inside CONVERSATION, which Lite hides.
      if (!IS_LITE && e.shiftKey && (e.metaKey || e.ctrlKey) && e.key === 'f') {
        e.preventDefault();
        if (currentModal === 'global-search') {
          closeModal();
        } else {
          openModal('global-search');
        }
        return;
      }

      // Cmd+F (macOS) / Ctrl+F — find in current file (VS Code-style)
      if (!e.shiftKey && (e.metaKey || e.ctrlKey) && e.key === 'f') {
        // A focused terminal took it for its own find bar (useTerminal, Nov 6 2026).
        if (e.defaultPrevented) return;
        if (selectedId) {
          e.preventDefault();
          document.dispatchEvent(new CustomEvent('projectTab:findInFile'));
          return;
        }
        // No session selected — let browser native find through
      }

      // Escape is always special: close modal -> pass to terminal
      if (e.key === 'Escape') {
        if (currentModal) {
          closeModal();
        } else if ((e.target as HTMLElement)?.closest?.('.xterm')) {
          return; // let xterm handle Escape (sends \x1b to SSH)
        }
        return;
      }

      // `[` — go back to previous session (only when detail panel is open and not typing)
      if (e.key === '[' && !e.metaKey && !e.ctrlKey && !e.altKey && selectedId && !isTyping(e)) {
        e.preventDefault();
        switchToPreviousSession();
        return;
      }

      // `]` — jump to the latest session that just finished (waiting/idle with recent activity)
      if (e.key === ']' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e)) {
        e.preventDefault();
        switchToLatestFinishedSession();
        return;
      }

      // Don't intercept when typing in form fields.
      // Exception: modifier combos fire even when xterm is focused (xterm uses a hidden <textarea>, so
      // isTyping() is true): Cmd/Ctrl with Alt or Shift, Ctrl+Cmd (the Mac tab keys), and on a Mac Cmd alone
      // (⌘K), which never reaches the shell. A bare Ctrl+letter stays the terminal's (Ctrl+K kills the line).
      if (isTyping(e)) {
        const inXterm = !!(e.target as HTMLElement)?.closest?.('.xterm');
        // The AGENDA key works in text fields too: from the new-task box it is the way back.
        const agendaKey = isTerminalPassThrough(e) && useShortcutStore.getState().findActionForEvent(e) === 'toggleAgenda';
        if (!agendaKey && (!inXterm || !isTerminalPassThrough(e))) return;
        // fall through to shortcut lookup
      }

      // Look up action from store bindings
      const actionId = useShortcutStore.getState().findActionForEvent(e);
      if (!actionId) return;

      e.preventDefault();
      dispatchAction(actionId);
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [closeModal, openModal, activeModal]);
}

// ---------------------------------------------------------------------------
// Action dispatcher
// ---------------------------------------------------------------------------

function dispatchAction(actionId: string): void {
  switch (actionId) {
    case 'scrollToBottom':
      document.dispatchEvent(new CustomEvent('terminal:scrollToBottom'));
      break;
    case 'switchLatestSession':
      switchToPreviousSession();
      break;
    case 'jumpToSession':
      useUiStore.getState().openSessionJump();
      break;
    case 'newSession':
      // Not behind a dialog (it would open under it), and not in a popped-out session window, which
      // mounts neither the menu nor the new-session form.
      if (useUiStore.getState().activeModal || isPopoutWindow()) return;
      useQuickCreateStore.getState().toggle();
      break;
    case 'searchSessions':
      // SessionSwitcher owns the box (and opens a folded rail first). Not behind a
      // dialog: it would reshape the panel and pull focus out of the modal.
      if (useUiStore.getState().activeModal) return;
      document.dispatchEvent(new CustomEvent(SESSION_SEARCH_FOCUS_EVENT));
      break;
    case 'switchDevice':
      // DevicePresenceChip owns the panel: it opens on Switch, or closes when it is open there. Not behind
      // a dialog, which would keep the focus the panel is about to take.
      if (useUiStore.getState().activeModal) return;
      document.dispatchEvent(new CustomEvent(DEVICES_SWITCH_EVENT));
      break;
    case 'prevComputer':
    case 'nextComputer': {
      // The strip's Computer filter: All · This Mac · each other computer, wrapping (plan Part B).
      if (useUiStore.getState().activeModal || isPopoutWindow()) return;
      const { computers } = useRemoteChecksStore.getState();
      const filters = useComputerFilterStore.getState();
      filters.setFilter(stepScope(filters.filter, computers, actionId === 'nextComputer' ? 1 : -1));
      break;
    }
    case 'toggleAgenda':
      // useAgendaToggle (App.tsx, inside the router) navigates. A pop-out has no AGENDA.
      if (useUiStore.getState().activeModal || isPopoutWindow()) return;
      document.dispatchEvent(new CustomEvent(AGENDA_TOGGLE_EVENT));
      break;
    default:
      if (actionId.startsWith('fileBrowser')) {
        document.dispatchEvent(
          new CustomEvent('fileBrowser:action', { detail: { actionId } }),
        );
        return;
      }
      if (actionId.startsWith('switchTab')) {
        const tabId = TAB_ACTION_MAP[actionId];
        if (tabId) {
          document.dispatchEvent(
            new CustomEvent('detailTabs:switchTab', { detail: { tabId } }),
          );
        }
        return;
      }
      // Floating window controls — the focused float reacts.
      if (actionId.startsWith('float')) {
        const action = actionId === 'floatMinimize' ? 'minimize'
          : actionId === 'floatMaximize' ? 'maximize'
          : 'close';
        document.dispatchEvent(
          new CustomEvent('floatTerminal:hotkey', { detail: { action } }),
        );
        return;
      }
      // Terminal toolbar buttons — act on the SELECTED session's terminal only.
      // Scoped by terminalId so floating / other mounted terminals don't react
      // (firing clone/fork on every terminal would be destructive).
      if (actionId.startsWith('terminal')) {
        const action = TERMINAL_ACTION_MAP[actionId];
        if (!action) return;
        const st = useSessionStore.getState();
        const sel = st.selectedSessionId;
        const terminalId = sel ? st.sessions.get(sel)?.terminalId ?? null : null;
        if (terminalId) {
          document.dispatchEvent(
            new CustomEvent('terminal:action', { detail: { action, terminalId } }),
          );
        }
        return;
      }
      // Handle switchSession1..switchSession9
      if (actionId.startsWith('switchSession')) {
        const idx = parseInt(actionId.replace('switchSession', ''), 10) - 1;
        switchToSessionByIndex(idx);
      }
      break;
  }
}

const TAB_ACTION_MAP: Record<string, string> = {
  switchTabProject: 'project',
  switchTabTerminal: 'terminal',
  switchTabCommands: 'commands',
  switchTabPrompts: 'conversation',
  switchTabAiPopups: 'aiPopups',
  switchTabQueue: 'queue',
  switchTabAgents: 'agents',
  switchTabNotes: 'notes',
};

const TERMINAL_ACTION_MAP: Record<string, string> = {
  terminalToggleAutoScroll: 'toggleAutoScroll',
  terminalRefresh: 'refresh',
  terminalClone: 'clone',
  terminalFork: 'fork',
  terminalPopOut: 'popOut',
};

// ---------------------------------------------------------------------------
// Session switching helper
// ---------------------------------------------------------------------------

/** The calls focus panel covers the window (Dec 24 2026): the session behind it is not switched by a key. */
const callFocusCovers = (): boolean => useUiStore.getState().callFocusOpen;

function switchToPreviousSession(): void {
  if (callFocusCovers()) return;
  const { sessions, previousSessionId, selectedSessionId } = useSessionStore.getState();
  if (!previousSessionId) return;
  // Make sure the previous session still exists
  const prev = sessions.get(previousSessionId);
  if (!prev) return;
  // Don't switch to same session
  if (previousSessionId === selectedSessionId) return;
  useSessionStore.getState().selectSession(previousSessionId);
  const name = prev.title || prev.projectName || 'previous session';
  showToast(`Switched to ${name}`, 'info', 1500);
}

function switchToLatestFinishedSession(): void {
  if (callFocusCovers()) return;
  const { sessions, selectedSessionId } = useSessionStore.getState();
  // Find sessions that just finished a task: "waiting" (Stop received) or recently became "idle"
  // Sorted by lastActivityAt descending — pick the most recent one that isn't already selected
  const candidates = [...sessions.values()]
    .filter((s) => (s.status === 'waiting' || s.status === 'idle') && s.sessionId !== selectedSessionId)
    .sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  if (candidates.length === 0) return;
  const target = candidates[0];
  useSessionStore.getState().selectSession(target.sessionId);
  const name = target.title || target.projectName || 'finished session';
  showToast(`Jumped to ${name}`, 'info', 1500);
}

/** Alt+⌘+1…9: badge #(index+1). Same numbering and switch path as the
 *  "go to session #" box (lib/sessionJump.ts), which reaches any number. */
function switchToSessionByIndex(index: number): void {
  if (callFocusCovers()) return;
  jumpToSessionNumber(index + 1);
}

