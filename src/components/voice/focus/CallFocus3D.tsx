/**
 * CallFocus3D — the focus panel's 3D view (Dec 24 2026, voice-ui-spec Part 5): the existing CyberdromeScene, lazy, with
 * only the panel's sessions (`onlySessionIds`) and the camera flown to the live call's robot (`frameOn`). Their name
 * chips are the scene's own. The focus panel replaces the main area, so LIVE's scene is unmounted and this is the only
 * scene. Clicking a robot: a call becomes the live one; any other session opens (the scene selects it).
 *
 * Whether 3D can show at all (`scene3dAvailable`): the 3D setting is on and the page can make a WebGL context.
 */
import { Component, lazy, Suspense, useEffect, useMemo, type ReactNode } from 'react';
import type { FocusGroups } from '@/lib/voice/callFocusTree';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/CallFocus.module.css';

// @__PURE__: the Lite build never renders the focus panel, so Rollup can drop the chunk (and Three.js) there.
const CyberdromeScene = /* @__PURE__ */ lazy(() => import('@/components/3d/CyberdromeScene'));

/** A crash in the scene falls back to the 2D view rather than a blank panel. */
class SceneFallback extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function CallFocus3D({ groups }: { groups: FocusGroups }) {
  const entries = useMemo(() => [...groups.inCall, ...groups.pinned], [groups]);
  const ids = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.sessionId) set.add(e.sessionId);
      for (const r of e.rows) if (r.type === 'session') set.add(r.session.sessionId);
    }
    return set;
  }, [entries]);
  const frameOn = useMemo(() => entries.flatMap((e) => (e.sessionId ? [e.sessionId] : [])), [entries]);
  // Stable across renders while the same sessions show: the scene memoises on it.
  const idsKey = [...ids].sort().join('|');
  const onlySessionIds = useMemo(() => new Set(idsKey ? idsKey.split('|') : []), [idsKey]);

  useEffect(() => {
    const onSelect = (e: Event) => {
      const { sessionId } = (e as CustomEvent<{ sessionId: string }>).detail;
      const entry = entries.find((x) => x.sessionId === sessionId && x.call);
      if (entry?.call) void useVoiceCallStore.getState().switchTo(entry.call.key);
      else useUiStore.getState().setCallFocusOpen(false);
    };
    window.addEventListener('robot-select', onSelect);
    return () => window.removeEventListener('robot-select', onSelect);
  }, [entries]);

  return (
    <div className={styles.scene}>
      <SceneFallback onFail={() => useUiStore.getState().setCallFocusView('2d')}>
        <Suspense fallback={<p className={styles.sceneLoading}>Loading 3D…</p>}>
          <CyberdromeScene onlySessionIds={onlySessionIds} frameOn={frameOn} />
        </Suspense>
      </SceneFallback>
    </div>
  );
}
