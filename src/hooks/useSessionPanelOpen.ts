/**
 * Does the session panel lie over the page? A selection can outlive its session: one removed while this page was
 * disconnected is simply missing from the next snapshot, and `selectedSessionId` still names it. DetailPanel hides
 * then, so whoever makes way for the panel (the top bars, the Agenda's keys, the LIVE tips) must not wait for it.
 *
 * Another computer's session shown over that selection keeps the panel up. One shown with nothing selected here has no
 * session list beside it, so the top bars stay: not counted.
 */
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';

interface Selection {
  selectedSessionId: string | null;
  sessions: ReadonlyMap<string, unknown>;
}

const showsSession = ({ selectedSessionId, sessions }: Selection, remoteShown: boolean): boolean =>
  selectedSessionId !== null && (remoteShown || sessions.has(selectedSessionId));

export function useSessionPanelOpen(): boolean {
  const minimized = useUiStore((s) => s.detailPanelMinimized);
  const remoteShown = useRemoteViewStore((s) => s.shown !== null);
  const shown = useSessionStore((s) => showsSession(s, remoteShown));
  return shown && !minimized;
}

/** The same answer for an event handler. */
export function isSessionPanelOpen(): boolean {
  return showsSession(useSessionStore.getState(), useRemoteViewStore.getState().shown !== null) && !useUiStore.getState().detailPanelMinimized;
}
