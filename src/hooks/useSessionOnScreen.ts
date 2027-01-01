/**
 * @module useSessionOnScreen
 * The selected session's id while it can be seen, else null (Jan 2 2027). Another computer's session or the calls panel
 * drawn over it leaves it selected, but a turn it finishes then is news: the same rule as `useFinishedSeen`'s caller.
 */
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useUiStore } from '@/stores/uiStore';

export function useSessionOnScreen(selectedId: string): string | null {
  const underRemote = useRemoteViewStore((s) => s.shown !== null);
  const underCalls = useUiStore((s) => s.callFocusOpen);
  return underRemote || underCalls ? null : selectedId;
}
