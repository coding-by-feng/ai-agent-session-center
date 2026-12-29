/**
 * Store-reading halves of lib/liveBoard.ts and lib/liveHint.ts, shared by the
 * LIVE page (which draws the board and the tip) and the NavBar (which marks
 * the LIVE tab while the tip is up), so both decide from the same inputs.
 */
import { useEffect, useState } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore } from '@/stores/uiStore';
import { useWsStore } from '@/stores/wsStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { BOARD_TICK_MS, liveFlatState, type FlatState } from '@/lib/liveBoard';
import { shouldShowLiveHint } from '@/lib/liveHint';
import { shouldShowGuide } from '@/lib/firstRunGuide';
import { isListedSession } from '@/lib/sessionSort';
import { isNativeMobileApp } from '@/lib/platform';
import type { Session } from '@/types';

function countListed(sessions: ReadonlyMap<string, Session>): number {
  let n = 0;
  for (const s of sessions.values()) if (isListedSession(s)) n += 1;
  return n;
}

/** What the LIVE page shows: 'loading', 'empty' or 'board' (with 3D on, the office in the board's place). */
export function useLiveFlatState(): FlatState {
  // A number, so a session update that changes no count does not re-render.
  const listedCount = useSessionStore((s) => countListed(s.sessions));
  const snapshotReceived = useWsStore((s) => s.snapshotReceived);
  // A restore running, or not yet decided (the first snapshot of a fresh server is empty).
  // The phone app never restores a workspace (DesktopAutomation is the desktop's
  // job, AASC-17), so nothing is ever pending there: without this, the app on a
  // screen big enough for this page, with no sessions, said "Loading…" for ever.
  const restoring = useUiStore((s) => s.workspaceLoad.active || (s.workspaceRestorePending && !isNativeMobileApp()));
  return liveFlatState({ snapshotReceived, restoring, listedCount });
}

/**
 * Is the one-time tip up? `onLiveRoute` comes from the caller: the NavBar
 * reads it from the router, the LIVE page is the route.
 */
export function useLiveHint(onLiveRoute: boolean): { visible: boolean; dismiss: () => void } {
  const dismissed = useUiStore((s) => s.liveHintDismissed);
  const dismiss = useUiStore((s) => s.dismissLiveHint);
  const minimized = useUiStore((s) => s.detailPanelMinimized);
  const selected = useSessionStore((s) => s.selectedSessionId !== null);
  const scene3dEnabled = useSettingsStore((s) => s.scene3dEnabled);
  const guideActive = useFirstRunGuideStore((s) => !s.closed) && !isNativeMobileApp();
  const flatState = useLiveFlatState();
  const visible = shouldShowLiveHint({
    dismissed,
    onLiveRoute,
    scene3dEnabled,
    boardShown: flatState === 'board',
    panelOpen: selected && !minimized,
    guideActive,
  });
  return { visible, dismiss };
}

/**
 * Is the Getting started card up? The LIVE board asks: it is drawn only there,
 * so the route, the 3D scene and the board state are already settled.
 */
export function useFirstRunGuideVisible(): boolean {
  const closed = useFirstRunGuideStore((s) => s.closed);
  const minimized = useUiStore((s) => s.detailPanelMinimized);
  const selected = useSessionStore((s) => s.selectedSessionId !== null);
  return shouldShowGuide({ closed, panelOpen: selected && !minimized, nativeApp: isNativeMobileApp() });
}

/**
 * The board's clock: the time as of the last tick (`BOARD_TICK_MS`). A card's
 * "quiet for 14m" is measured against it, so the label keeps counting on an idle
 * board where no session update arrives to re-render it. One interval for the
 * whole board, not one per card.
 */
export function useBoardClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), BOARD_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
