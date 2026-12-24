/**
 * SessionQuickActions — the four things done most to a session, as one row of buttons (Dec 25 2026): Call (in the
 * app only), Terminal, Pin or Unpin, Rename. On Info under the summary, and on top of the session's ⋯ sheet. One
 * that can't be done now stays in place, greyed, and a tap says why.
 */
import type { ReactNode } from 'react';
import type { Session } from '@/types';
import { TerminalIcon } from '../../chat/chatIcons';
import { PhoneCallIcon, PinIcon, RenameIcon } from '../../phoneIcons';
import { showToast } from '@/components/ui/ToastContainer';
import { sessionCallBlocker, sessionCallUrl } from '@/lib/voice/sessionCall';
import styles from '@/styles/modules/mobile/SessionSummary.module.css';

interface QuickButtonProps {
  label: string;
  /** Spoken instead of the label, when that needs context. */
  spoken?: string;
  icon: ReactNode;
  blocked?: string | null;
  onClick: () => void;
}

function QuickButton({ label, spoken, icon, blocked, onClick }: QuickButtonProps) {
  return (
    <button
      type="button"
      className={styles.quick}
      aria-label={blocked ? `${spoken ?? label}. ${blocked}` : spoken}
      aria-disabled={blocked ? true : undefined}
      onClick={() => (blocked ? showToast(blocked, 'info') : onClick())}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

export interface SessionQuickActionsProps {
  session: Session;
  /** Left out: no Terminal button (the terminal is already on screen). */
  onTerminal?: () => void;
  onPin: () => void;
  onRename: () => void;
  /** Runs just before the app's call page replaces this one. */
  onLeave?: () => void;
  /** On a sheet, whose surface is a page card's own colour in dark. */
  onSheet?: boolean;
}

export default function SessionQuickActions({ session, onTerminal, onPin, onRename, onLeave, onSheet }: SessionQuickActionsProps) {
  // Null in a phone browser: the call needs the app's own page for the microphone.
  const callUrl = sessionCallUrl(session, `${window.location.pathname}${window.location.search}`);
  return (
    <div className={styles.quickRow} role="group" aria-label="Quick actions" data-on-sheet={onSheet ? '' : undefined}>
      {callUrl && (
        <QuickButton
          label="Call"
          spoken="Call this session"
          icon={<PhoneCallIcon />}
          blocked={sessionCallBlocker(session)}
          onClick={() => {
            onLeave?.();
            window.location.assign(callUrl);
          }}
        />
      )}
      {onTerminal && <QuickButton label="Terminal" icon={<TerminalIcon />} onClick={onTerminal} />}
      <QuickButton label={session.pinned ? 'Unpin' : 'Pin'} icon={<PinIcon />} onClick={onPin} />
      <QuickButton label="Rename" icon={<RenameIcon />} onClick={onRename} />
    </div>
  );
}
