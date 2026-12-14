// Dec 4 2026: "Open in app" always lands on the PROJECT tab, whatever kind of path was clicked.
//
// The request (`uiStore.pendingFileOpen`) can be gone before React renders: the always-mounted
// ProjectTabContainer takes a file outside the session folder, and every folder link, in a
// `useUiStore.subscribe` callback that clears it in the same tick. An effect on the selected value
// never saw those, so the panel stayed on the terminal while the file opened in a hidden sub-tab.
//
// Two orderings matter. Child effects run before parent effects, so the container subscribes (and,
// for a request waiting at mount, clears it) before this panel's passive effects run: subscribe in a
// layout effect, which runs before every passive effect. And a listener called after another one
// cleared the request receives the cleared state, with the request only in `prev`: look at both.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useUiStore } from '@/stores/uiStore';

type PendingFileOpen = ReturnType<typeof useUiStore.getState>['pendingFileOpen'];

/** Calls `onRequest` once for each file or folder asked to open in the app. */
export function useProjectTabOnFileOpen(onRequest: () => void): void {
  const latest = useRef(onRequest);
  useEffect(() => { latest.current = onRequest; }, [onRequest]);
  useLayoutEffect(() => {
    let seen: PendingFileOpen = null;
    const notice = (request: PendingFileOpen) => {
      if (!request || request === seen) return;
      seen = request;
      latest.current();
    };
    notice(useUiStore.getState().pendingFileOpen); // already waiting when the panel mounts
    return useUiStore.subscribe((s, prev) => {
      notice(s.pendingFileOpen);
      notice(prev.pendingFileOpen);
    });
  }, []);
}
