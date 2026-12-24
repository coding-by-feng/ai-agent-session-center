/**
 * SessionCallMark — the 📞 beside a session card's title while that session owns a desktop call (Dec 24 2026,
 * voice-ui-spec Parts 3 and 4): green while live, grey with ⏸ while paused, amber while the session waits on the person
 * (by its alert level: Silent shows the words only, Loud and Urgent glow on and off). A Call AASC call shows on the
 * answering Voice central's card.
 *
 * It sits in the title's line, in the flow (like the queue chip), so it can never cover the card's own corner controls
 * (status badge, pin, kill). A click goes to that call (resumes it when paused) and does not open the card.
 *
 * It is decorative for assistive tech (aria-hidden): it sits inside the card's own button, so a label of its own would
 * join the card's name. The card says the call's state in its description (useCardCallDescription), and keyboard and
 * screen-reader users reach the switch from the rail's CALLS row. Full only.
 */
import type { MouseEvent } from 'react';
import { IS_LITE } from '@/lib/edition';
import { PhoneIcon } from '@/components/ui/icons';
import { useVoiceCallStore, type DesktopCall } from '@/stores/voiceCallStore';
import { useSessionAlert } from '@/lib/sessionAlertLevel';
import { callMarkOf, cardCallOf } from '@/lib/voice/callPresence';
import type { Session } from '@/types';
import styles from '@/styles/modules/VoiceCalls.module.css';

interface Props {
  session: Session;
  className?: string;
}

export default function SessionCallMark({ session, className }: Props) {
  if (IS_LITE) return null;
  return <Mark session={session} className={className} />;
}

function Mark({ session, className }: Props) {
  // One string, so the card re-renders on a state change of its call, not on every transcript line.
  const state = useVoiceCallStore((s) => {
    const call = cardCallOf(s.calls, session);
    return call ? `${call.key}|${call.phase}|${call.paused ? 1 : 0}|${call.waiting ?? ''}` : '';
  });
  const { outputs } = useSessionAlert(session);
  if (!state) return null;
  const [key, phase, paused, waiting] = state.split('|');
  const mark = callMarkOf(
    { phase, paused: paused === '1', waiting: waiting || null } as DesktopCall,
    outputs,
  );
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    void useVoiceCallStore.getState().switchTo(key);
  };
  return (
    <span
      className={`${styles.cardMark}${className ? ` ${className}` : ''}`}
      data-tone={mark.tone}
      data-flash={mark.flash || undefined}
      aria-hidden="true"
      title={mark.label}
      onClick={onClick}
      data-testid="session-call-mark"
    >
      <PhoneIcon filled={mark.tone === 'live'} width={11} height={11} />
      {mark.tone === 'paused' && <span className={styles.cardMarkPause} aria-hidden="true">⏸</span>}
      {mark.tone === 'plain' && <span className={styles.cardMarkWords} aria-hidden="true">{waiting === 'approval' ? 'OK?' : 'You?'}</span>}
    </span>
  );
}
