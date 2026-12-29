/**
 * CallFocusPanel — the calls focus panel (Dec 24 2026, voice-ui-spec Part 5). The rail's 📞N opens it; it fills the
 * window's main area (the session list and its CALLS collapse under it; LIVE's 3D scene is unmounted) with one thin top
 * bar:
 *
 *   Calls · 2  Pinned · 3          [2D] [3D] [☰]   🔔   ✕
 *   In a call   ◉ API tests ● 1:08   ○ Build fix ⏸ paused 4 min
 *   Pinned      ○ Docs pass  Working  [📞 Call]
 *                                            [⏸ Pause] [🔇 Mute] [✕ End]   ← the live call only
 *
 * Each entry carries every session below it (callFocusTree.ts). A call's avatar or row makes it the live call; a pinned
 * session not in a call, or any session below, closes the panel and opens it; [Handle] opens the session where its
 * request waits. Esc or ✕ closes. The open state and the view are remembered (uiStore). Arrow keys move between
 * entries. 3D is offered only where it can draw (the 3D setting on, WebGL); otherwise 2D shows. Full only: the host
 * (App.tsx) mounts it only there.
 */
import { lazy, Suspense, useEffect, useRef } from 'react';
import { RAIL_CALLS_TEST_ID } from '@/lib/voice/callFocusPrefs';
import { useUiStore } from '@/stores/uiStore';
import { OWN_ESCAPE_SELECTOR } from '@/hooks/useOwnEscape';
import { useSettingsStore } from '@/stores/settingsStore';
import { liveCallOf, openCalls, useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallClock } from '@/hooks/useCallClock';
import type { CallFocusView } from '@/lib/voice/callFocusPrefs';
import RailAttentionBell from '@/components/session/RailAttentionBell';
import Button from '@/components/ui/Button';
import Tooltip from '@/components/ui/Tooltip';
import { useFocusGroups, onEntryKeys } from './focusParts';
import CallFocusAvatars from './CallFocusAvatars';
import CallFocusList from './CallFocusList';
import { canUseWebGL } from './webgl';
import styles from '@/styles/modules/CallFocus.module.css';

const CallFocus3D = lazy(() => import('./CallFocus3D'));

const VIEWS: { id: CallFocusView; label: string; hint: string }[] = [
  { id: '2d', label: '2D', hint: 'Call avatars' },
  { id: '3d', label: '3D', hint: 'These sessions in the 3D office' },
  { id: 'list', label: '☰', hint: 'A list' },
];

function LiveControls() {
  const live = useVoiceCallStore((s) => liveCallOf(s.calls));
  const store = useVoiceCallStore.getState();
  const label = live ? `Live call: ${live.target.title}` : 'No live call';
  return (
    <div className={styles.controls} role="group" aria-label={label}>
      <span className={styles.controlsLabel}>{live ? live.target.title : 'No live call'}</span>
      <Button disabled={!live} onClick={() => live && store.togglePause(live.key)}>⏸ Pause</Button>
      <Button disabled={!live} pressed={live?.muted ?? false} onClick={() => live && store.toggleMute(live.key)}>
        {live?.muted ? '🔇 Unmute' : '🔇 Mute'}
      </Button>
      <Button variant="danger" disabled={!live} onClick={() => live && store.end(live.key)}>✕ End</Button>
    </div>
  );
}

export default function CallFocusPanel() {
  const view = useUiStore((s) => s.callFocusView);
  const setView = useUiStore((s) => s.setCallFocusView);
  const close = () => useUiStore.getState().setCallFocusOpen(false);
  const scene3d = useSettingsStore((s) => s.scene3dEnabled);
  const can3d = scene3d && canUseWebGL();
  const shown: CallFocusView = view === '3d' && !can3d ? '2d' : view;
  const groups = useFocusGroups();
  const anyCall = useVoiceCallStore((s) => openCalls(s.calls).length > 0);
  const now = useCallClock(anyCall);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Escape is this panel's: taken on the way down (window, capture) and stopped there, so the detail panel hidden
    // under it and the app's other Escape handlers never see it. A menu or dialog over the panel closes first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector(`[role="dialog"][aria-modal="true"], [role="menu"], ${OWN_ESCAPE_SELECTOR}`)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      useUiStore.getState().setCallFocusOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    rootRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey, true);
      // Focus goes back to the rail's 📞N, the panel's way in. A passive cleanup runs after App has dropped `inert`
      // from the detail panel's layer, so the button can take focus.
      document.querySelector<HTMLElement>(`[data-testid="${RAIL_CALLS_TEST_ID}"]`)?.focus();
    };
  }, []);

  const empty = groups.inCall.length === 0 && groups.pinned.length === 0;
  return (
    <section ref={rootRef} className={styles.root} aria-label="Calls and pinned sessions" tabIndex={-1} data-view={shown}>
      <header className={styles.bar}>
        <h1 className={styles.barTitle}>
          <span>Calls · {groups.inCall.length}</span>
          <span>Pinned · {groups.pinned.length}</span>
        </h1>
        <div className={styles.barTools}>
          <div className={styles.views} role="group" aria-label="View">
            {VIEWS.map((v) => {
              const off = v.id === '3d' && !can3d;
              return (
                <Tooltip key={v.id} label={v.hint} description={off ? 'Turn on 3D in Settings to use it' : undefined}>
                  <button type="button" className={styles.viewBtn} aria-pressed={shown === v.id} disabled={off}
                    aria-label={`${v.hint} (${v.label})`} onClick={() => setView(v.id)}>
                    {v.label}
                  </button>
                </Tooltip>
              );
            })}
          </div>
          <RailAttentionBell />
          <Tooltip label="Close" shortcut="Esc">
            <button type="button" className={styles.closeBtn} onClick={close} aria-label="Close calls panel">✕</button>
          </Tooltip>
        </div>
      </header>
      <div className={styles.body} onKeyDown={onEntryKeys}>
        {empty ? (
          <p className={styles.empty}>No calls and no pinned sessions. Call a session from its 📞, or pin one.</p>
        ) : shown === '3d' ? (
          <Suspense fallback={<p className={styles.sceneLoading}>Loading 3D…</p>}>
            <CallFocus3D groups={groups} />
          </Suspense>
        ) : shown === 'list' ? (
          <CallFocusList groups={groups} now={now} />
        ) : (
          <CallFocusAvatars groups={groups} now={now} />
        )}
      </div>
      <LiveControls />
    </section>
  );
}
