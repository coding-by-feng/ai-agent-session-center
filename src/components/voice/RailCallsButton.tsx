/**
 * RailCallsButton — 📞N in the rail heading, `Sessions  📞N  🔔  +` (Dec 24 2026, voice-ui-spec Part 3): opens the calls
 * focus panel. N is how many calls this window holds; amber while a call or a pinned session waits on the person,
 * plain with calls, grey with none. Full only, main window (the caller decides where it shows).
 */
import { useShallow } from 'zustand/react/shallow';
import { IS_LITE } from '@/lib/edition';
import { PhoneIcon } from '@/components/ui/icons';
import Tooltip from '@/components/ui/Tooltip';
import { useUiStore } from '@/stores/uiStore';
import { openCalls, useVoiceCallStore } from '@/stores/voiceCallStore';
import { useSessionStore } from '@/stores/sessionStore';
import { callCountBadge, headingTone, sessionWaits } from '@/lib/voice/callPresence';
import { RAIL_CALLS_TEST_ID } from '@/lib/voice/callFocusPrefs';
import headerStyles from '@/styles/modules/Header.module.css';
import styles from '@/styles/modules/VoiceCalls.module.css';

export default function RailCallsButton() {
  if (IS_LITE) return null;
  return <CallsButton />;
}

function CallsButton() {
  const open = useVoiceCallStore(useShallow((s) => openCalls(s.calls)));
  const pinnedWaiting = useSessionStore((s) => {
    for (const x of s.sessions.values()) if (x.pinned && x.status !== 'ended' && sessionWaits(x)) return true;
    return false;
  });
  const tone = headingTone(open, pinnedWaiting ? [{ status: 'approval' }] : []);
  const count = open.length;
  const label = count === 0 ? 'Calls: none. Open the calls panel' : `Calls: ${count}${tone === 'waiting' ? ', something waits on you' : ''}. Open the calls panel`;
  return (
    <Tooltip label="Calls panel" description={count === 0 ? 'Your calls and pinned sessions, full window' : `${count} call${count === 1 ? '' : 's'} · your pinned sessions, full window`}>
      <button
        type="button"
        className={`${headerStyles.headerIconBtn} ${styles.railCalls}`}
        data-tone={tone}
        aria-label={label}
        onClick={() => useUiStore.getState().setCallFocusOpen(true)}
        data-testid={RAIL_CALLS_TEST_ID}
      >
        <PhoneIcon width={14} height={14} filled={count > 0} />
        {count > 0 && <span className={styles.railCallsCount} aria-hidden="true">{callCountBadge(count)}</span>}
      </button>
    </Tooltip>
  );
}
