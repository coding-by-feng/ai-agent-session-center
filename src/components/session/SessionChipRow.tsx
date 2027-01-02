/**
 * SessionChipRow — CENTRAL in the rail while every central is quiet (Dec 22 2026, lib/centralChips.ts `centralsAllQuiet`):
 * one wrapping row of chips (★, name) in place of a card each. A click opens the central.
 */
import { useId } from 'react';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Session } from '@/types';
import Tooltip from '@/components/ui/Tooltip';
import CentralBadge from './CentralBadge';
import SessionCallMark from '@/components/voice/SessionCallMark';
import { useCardCallDescription } from '@/hooks/useCardCallDescription';
import styles from '@/styles/modules/DetailPanel.module.css';

function chipStatus(s: Session): string {
  if (s.asleepAt) return 'Asleep: open it to resume.';
  return s.status === 'waiting' ? 'Done. Click to open it.' : 'Idle. Click to open it.';
}

function SessionChip({ session, onSwitch }: { session: Session; onSwitch: (id: string) => void }) {
  const name = sessionDisplayTitle(session);
  const callId = useId();
  const callText = useCardCallDescription(session);
  return (
    <Tooltip label={name} description={chipStatus(session)} placement="right">
      <button
        type="button"
        className={styles.centralChip}
        aria-describedby={callText ? callId : undefined}
        onClick={() => onSwitch(session.sessionId)}
        data-session-id={session.sessionId}
      >
        {session.central && <CentralBadge central={session.central} bare className={styles.sessionTabCentral} />}
        {/* 📞 while it owns a voice call (Dec 24 2026), as on its card. */}
        <SessionCallMark session={session} />
        <span className={styles.centralChipName}>{name}</span>
        {callText && <span id={callId} hidden>{callText}</span>}
      </button>
    </Tooltip>
  );
}

export default function SessionChipRow({ sessions, onSwitch }: { sessions: readonly Session[]; onSwitch: (id: string) => void }) {
  return (
    <div className={styles.centralChipRow} data-testid="central-chip-row">
      {sessions.map((s) => <SessionChip key={s.sessionId} session={s} onSwitch={onSwitch} />)}
    </div>
  );
}
