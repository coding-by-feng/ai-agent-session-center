/**
 * useAgendaToggle — the AGENDA key: it opens AGENDA from anywhere and, pressed
 * again, goes back to the page and session panel it was opened from. Also reads
 * the tasks once, so the NavBar count is right before the tab is ever opened.
 */
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { AGENDA_TOGGLE_EVENT } from '@/lib/agendaToggle';
import { IS_LITE } from '@/lib/edition';
import { isListedSession } from '@/lib/sessionSort';
import { isPopoutWindow } from '@/lib/windowRole';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';

const AGENDA_PATH = '/agenda';

interface Origin {
  path: string;
  sessionId: string | null;
  minimized: boolean;
}

export function useAgendaToggle(): void {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const origin = useRef<Origin | null>(null);
  const enabled = !IS_LITE && !isPopoutWindow();

  useEffect(() => {
    if (enabled) void useAgendaStore.getState().fetchTasks();
  }, [enabled]);

  // Leaving AGENDA any other way ends the round trip.
  useEffect(() => {
    if (pathname !== AGENDA_PATH) origin.current = null;
  }, [pathname]);

  useEffect(() => {
    if (!enabled) return;

    function open(): void {
      const { selectedSessionId, deselectSession } = useSessionStore.getState();
      origin.current = { path: pathname + search, sessionId: selectedSessionId, minimized: useUiStore.getState().detailPanelMinimized };
      // The panel covers every route, so it has to close for AGENDA to show.
      deselectSession();
      void navigate(AGENDA_PATH);
    }

    function goBack(): void {
      const from = origin.current;
      origin.current = null;
      const session = from?.sessionId ? useSessionStore.getState().sessions.get(from.sessionId) : undefined;
      const gone = !!from?.sessionId && !(session && isListedSession(session));
      void navigate(!from || gone ? '/' : from.path);
      if (!from || !session || gone) return;
      useSessionStore.getState().selectSession(session.sessionId);
      const ui = useUiStore.getState();
      // After DetailPanel's own effect, which restores the panel for every newly selected session.
      if (from.minimized) setTimeout(() => ui.minimizeDetailPanel(), 0);
      else ui.restoreDetailPanel();
    }

    function onToggle(): void {
      const covered = !!useSessionStore.getState().selectedSessionId && !useUiStore.getState().detailPanelMinimized;
      if (pathname === AGENDA_PATH && !covered) goBack();
      else open();
    }

    document.addEventListener(AGENDA_TOGGLE_EVENT, onToggle);
    return () => document.removeEventListener(AGENDA_TOGGLE_EVENT, onToggle);
  }, [enabled, navigate, pathname, search]);
}
