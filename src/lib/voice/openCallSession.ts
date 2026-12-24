// openCallSession.ts — where the calls UI takes the person (Dec 24 2026): a call's session on its CALL tab (a row click,
// after switching to that call), or on its TERMINAL tab for [Handle] (the desktop answers a tool approval or a question
// in the session's own terminal: there is no separate approval card), without switching the call.
import { openSessionPanel } from '@/lib/liveSession';
import { useUiStore } from '@/stores/uiStore';

/** The tab to open on; omitted: the session's panel as it was. */
export type CallSessionTab = 'call' | 'terminal';

export function openCallSession(sessionId: string, tab?: CallSessionTab): void {
  // Leaving the focus panel: the session's panel is under it.
  if (useUiStore.getState().callFocusOpen) useUiStore.getState().setCallFocusOpen(false);
  openSessionPanel(sessionId);
  if (tab) document.dispatchEvent(new CustomEvent('detailTabs:switchTab', { detail: { tabId: tab } }));
}
