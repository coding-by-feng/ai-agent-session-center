/**
 * RailCallsFrame — the rail's built-in CALLS section (Dec 24 2026, voice-ui-spec Part 3), at the top of the session
 * list like PINNED and RECENT, shown only while this window holds a call (and not while the calls focus panel is open:
 * that lists them already).
 *
 *   ┌ Calls ──────────────── 1 waiting ┐
 *   │ 🤖 API tests          ● 1:08     │   live
 *   │ 🤖 Build fix          ⏸ paused 4 min
 *   │ 🤖 Docs pass   Needs your OK [Handle]
 *   └──────────────────────────────────┘
 *
 * A row click goes to that call (resumes it when paused) and opens its session on the CALL tab. [Handle] opens the
 * session where the request waits (its terminal) without switching the call. Hover or focus shows ▶ resume / ⏸ pause
 * and ✕ end, laid over the row's end so nothing moves under the pointer; on a touch screen they always show. An ended
 * call keeps its row for a few seconds. Full only.
 */
import { IS_LITE } from '@/lib/edition';
import { useUiStore } from '@/stores/uiStore';
import { useVoiceCallStore, type DesktopCall } from '@/stores/voiceCallStore';
import { useCardOfCentral } from '@/hooks/useCardOfCentral';
import { callRowState, callSessionId, railCallRows, RAIL_CALLS_MAX_ROWS } from '@/lib/voice/callPresence';
import { openCallSession } from '@/lib/voice/openCallSession';
import BuiltinFrame from '@/components/session/BuiltinFrame';
import IconButton from '@/components/ui/IconButton';
import BotLogo from '@/components/ui/BotLogo';
import Tooltip from '@/components/ui/Tooltip';
import { useEffect, useMemo, useState } from 'react';
import panelStyles from '@/styles/modules/DetailPanel.module.css';
import styles from '@/styles/modules/VoiceCalls.module.css';

// This window's calls: the store holds the calls this page started (another window's or the phone's are not listed).
const CALLS_FRAME_TITLE = 'Calls in this window. One is live; the others wait, paused.';

export default function RailCallsFrame() {
  const focusOpen = useUiStore((s) => s.callFocusOpen);
  const hasCalls = useVoiceCallStore((s) => Object.keys(s.calls).length > 0);
  if (IS_LITE || focusOpen || !hasCalls) return null;
  return <Frame />;
}

function Frame() {
  // The clock runs only while a row shows (a duration, "paused 4 min", an ended row's last seconds): a call that ended
  // long ago keeps no timer going (code review, Dec 24 2026).
  const [now, setNow] = useState(() => Date.now());
  const expanded = useUiStore((s) => s.railCallsExpanded);
  const calls = useVoiceCallStore((s) => s.calls);
  const { rows, folded } = useMemo(() => railCallRows(calls, now, expanded), [calls, now, expanded]);
  const ticking = rows.length > 0;
  useEffect(() => {
    if (!ticking) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  const [collapsed, setCollapsed] = useState(false);
  if (rows.length === 0 && folded === 0) return null;
  const waiting = rows.filter((c) => c.waiting && (c.phase === 'live' || c.phase === 'starting')).length;
  // "+N paused" folds the plain paused calls with many calls; opened, "Fewer" folds them again. Remembered (uiStore).
  const canFold = folded > 0 || (expanded && rows.length > RAIL_CALLS_MAX_ROWS && rows.filter(isPlainPaused).length >= 2);
  return (
    <BuiltinFrame
      label="Calls"
      title={CALLS_FRAME_TITLE}
      className={`${panelStyles.pinnedRoomGroup} ${styles.callsFrame}`}
      collapsed={collapsed}
      onToggleCollapse={() => setCollapsed((c) => !c)}
      count={rows.length + folded}
      headerControl={waiting > 0 ? <span className={styles.waitingCount}>{waiting} waiting</span> : undefined}
    >
      <ul className={styles.callRows} aria-label="Calls">
        {rows.map((call) => <CallRow key={call.key} call={call} now={now} />)}
      </ul>
      {canFold && (
        <button
          type="button"
          className={styles.callsFold}
          aria-expanded={folded === 0}
          onClick={() => useUiStore.getState().setRailCallsExpanded(folded > 0)}
        >
          {folded > 0 ? `+${folded} paused` : 'Fewer'}
        </button>
      )}
    </BuiltinFrame>
  );
}

const isPlainPaused = (c: DesktopCall) => c.phase === 'live' && c.paused && !c.waiting;

function CallRow({ call, now }: { call: DesktopCall; now: number }) {
  const cardOfCentral = useCardOfCentral();
  const sessionId = callSessionId(call, cardOfCentral);
  const state = callRowState(call, now);
  const open = call.phase === 'live' || call.phase === 'starting';
  const store = useVoiceCallStore.getState();
  const go = () => {
    if (open) void store.switchTo(call.key);
    if (sessionId) openCallSession(sessionId, 'call');
  };
  const name = `${call.target.title} · ${state.text.replace(/^[●⏸] /, '')}`;
  return (
    <li className={styles.callRow} data-kind={state.kind}>
      <Tooltip label={call.target.title} placement="right" triggerClassName={styles.callRowTrigger}>
        <button type="button" className={styles.callRowMain} onClick={go} disabled={!open && !sessionId} aria-label={`${name}. Go to this call`}>
          <span className={styles.callRowBot} aria-hidden="true"><BotLogo size={18} /></span>
          <span className={styles.callRowTitle}>{call.target.title}</span>
          <span className={styles.callRowState} aria-hidden="true">{state.text}</span>
        </button>
      </Tooltip>
      {(state.kind === 'approval' || state.kind === 'input') && sessionId && (
        <button type="button" className={styles.handle} onClick={() => openCallSession(sessionId, 'terminal')} aria-label={`Handle what ${call.target.title} asks`}>
          Handle
        </button>
      )}
      {open && (
        <span className={styles.callRowActions}>
          {call.paused ? (
            <IconButton size="sm" label="Resume call" ariaLabel={`Resume call with ${call.target.title}`} className={styles.rowAction} onClick={() => void store.switchTo(call.key)}>
              <span aria-hidden="true">▶</span>
            </IconButton>
          ) : (
            <IconButton size="sm" label="Pause call" ariaLabel={`Pause call with ${call.target.title}`} className={styles.rowAction} disabled={call.phase !== 'live'} onClick={() => store.togglePause(call.key)}>
              <span aria-hidden="true">⏸</span>
            </IconButton>
          )}
          <IconButton size="sm" tone="danger" label="End call" ariaLabel={`End call with ${call.target.title}`} className={styles.rowAction} onClick={() => store.end(call.key)}>
            <span aria-hidden="true">✕</span>
          </IconButton>
        </span>
      )}
    </li>
  );
}
