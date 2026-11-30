/**
 * Open a paired computer's window, at one of its shared sessions when given (`remotes.open`), telling the user
 * when it can't. Shared by the strip's computer frames and the ⌘E switcher.
 */
import { showToast } from '@/components/ui/ToastContainer';

export async function openRemoteSession(id: string, name: string, sessionId?: string): Promise<void> {
  const api = window.electronAPI?.remotes;
  if (!api) return;
  try {
    const res = await api.open(id, sessionId);
    if (!res.ok) showToast(`Couldn't open ${name}: ${res.error}`, 'error', 5000);
  } catch (err) {
    showToast(`Couldn't open ${name}: ${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
  }
}
