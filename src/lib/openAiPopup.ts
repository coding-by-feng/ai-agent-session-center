/**
 * openAiPopup — shows one saved AI popup in its session's AI POPUPS tab: from a highlight in a project
 * file, and from ✦ Explain's answer. (Until Dec 30 2026 both opened the REVIEW page, now removed.)
 */
import { findByUuid } from '@/lib/translationLog';
import { PROJECT_BROWSER_PATH } from '@/lib/phoneAppGate';
import { resolveWindowRole } from '@/lib/windowRole';
import { useUiStore } from '@/stores/uiStore';
import { showToast } from '@/components/ui/ToastContainer';

/** The dashboard and a session's own window have a session panel to switch; a phone's caller must leave this out itself. */
export function hasSessionPanel(): boolean {
  const own = resolveWindowRole();
  const hasPanel = own.role === 'dashboard' || (own.role === 'popout' && own.kind === 'session');
  return hasPanel && window.location.pathname !== PROJECT_BROWSER_PATH;
}

/** False when the record is gone or unreadable (it says so); callers then leave the screen as it is. */
export async function openAiPopup(sessionId: string, uuid: string, onOpen?: () => void): Promise<boolean> {
  try {
    if (!(await findByUuid(uuid))) {
      showToast('This saved lookup was deleted', 'info');
      return false;
    }
  } catch {
    showToast('Could not read this saved lookup', 'error');
    return false;
  }
  onOpen?.();
  useUiStore.getState().setFocusedAiPopup({ sessionId, uuid });
  document.dispatchEvent(new CustomEvent('detailTabs:switchTab', { detail: { tabId: 'aiPopups' } }));
  return true;
}
