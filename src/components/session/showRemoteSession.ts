/**
 * Show a paired computer's shared session (Dec 3 2026): in this window's panel when the relay is there (desktop
 * Full), else in that computer's own window as before (a Client edition, an older preload). The strip's computer
 * frames and ⌘E use it; a frame's ⧉ still opens the whole dashboard on purpose (openRemoteSession).
 */
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useUiStore } from '@/stores/uiStore';
import { openRemoteSession } from './openRemoteSession';

export function showRemoteSession(computerId: string, computerName: string, sessionId: string): void {
  if (!window.electronAPI?.remotes?.relay) {
    void openRemoteSession(computerId, computerName, sessionId);
    return;
  }
  useRemoteViewStore.getState().show({ computerId, computerName, sessionId });
  useUiStore.getState().restoreDetailPanel();
}
