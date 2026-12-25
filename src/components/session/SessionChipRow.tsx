/**
 * SessionChipRow — quiet sessions in the rail as one wrapping row of chips (agent mark, ★ for a central, name) in place
 * of a card each. CENTRAL since Dec 22 2026 (while every central is quiet); every rail frame in Chips mode since
 * Dec 23 2026 (lib/centralChips.ts `splitQuiet`: the cards first, then this row).
 *
 *   ┌ Payments ─────────────────── ▾ ┐
 *   │ [card: checkout  ✓]            │
 *   │ [◎ refunds] [◎ docs] [★ Pay…]  │
 *   └────────────────────────────────┘
 *
 * With `actions` a chip does what a card does in the rail: a click opens it, a drag files it into a room
 * (startSessionDrag), the hover shows the prompt peek and Kill. Pin and Put down are on its card once it is open.
 */
import { useId } from 'react';
import type { Session } from '@/types';
import { useUiStore } from '@/stores/uiStore';
import { startRemoteSessionDrag, startSessionDrag } from '@/hooks/useSessionRoomDrop';
import { detectAgentKind } from '@/lib/cliDetect';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import { PEEK_HOVER_DELAY_MS } from '@/lib/promptPeek';
import { tooltips } from '@/lib/tooltips';
import Tooltip from '@/components/ui/Tooltip';
import CentralBadge from './CentralBadge';
import SessionCallMark from '@/components/voice/SessionCallMark';
import { useCardCallDescription } from '@/hooks/useCardCallDescription';
import SessionPromptPeek from './SessionPromptPeek';
import { SkullIcon } from '@/components/ui/icons';
import type { CardHost } from './remoteCardHost';
import styles from '@/styles/modules/DetailPanel.module.css';

function chipStatus(s: Session): string {
  if (s.asleepAt) return 'Asleep: open it to resume.';
  return s.status === 'waiting' ? 'Done. Click to open it.' : 'Idle. Click to open it.';
}

function SessionChip({ session, onSwitch, actions, host }: {
  session: Session; onSwitch: (id: string) => void; actions: boolean; host?: CardHost;
}) {
  const name = session.title || session.projectName || '(untitled)';
  const cliMark = actions ? launcherForKind(detectAgentKind(session)) : null;
  const canKill = host ? !!host.onKill : actions && session.status !== 'ended';
  const killLabel = host ? `Kill ${name} on ${host.computerName}` : tooltips.ctrlKill.label;
  const callId = useId();
  const ownCallText = useCardCallDescription(session);
  const callText = host ? null : ownCallText;
  const chip = (
    <button
      type="button"
      className={styles.centralChip}
      aria-describedby={callText ? callId : undefined}
      onClick={() => onSwitch(session.sessionId)}
      aria-label={host ? `${name}, on ${host.computerName}` : undefined}
      draggable={host ? host.canMove : actions}
      onDragStart={actions ? (e) => (host ? startRemoteSessionDrag(e, host.computerId, session.sessionId) : startSessionDrag(e, session.sessionId)) : undefined}
      data-session-id={session.sessionId}
    >
      {cliMark && (
        <span className={styles.sessionTabCli} role="img" aria-label={cliMark.label}>
          <cliMark.Icon size={11} />
        </span>
      )}
      {session.central && <CentralBadge central={session.central} bare className={styles.sessionTabCentral} />}
      {/* 📞 while it owns a voice call (Dec 24 2026), as on its card. */}
      {!host && <SessionCallMark session={session} />}
      <span className={styles.centralChipName}>{name}</span>
      {callText && <span id={callId} hidden>{callText}</span>}
    </button>
  );
  if (!actions) {
    return <Tooltip label={name} description={chipStatus(session)} placement="right">{chip}</Tooltip>;
  }
  return (
    <span className={styles.sessionChipHost}>
      <Tooltip label={name} description={chipStatus(session)} content={host ? host.peek : <SessionPromptPeek session={session} />}
        wide interactive delay={PEEK_HOVER_DELAY_MS} placement="right" triggerClassName={styles.sessionChipTrigger}>
        {chip}
      </Tooltip>
      {canKill && (
        <Tooltip {...(host ? { label: `${killLabel}…` } : tooltips.ctrlKill)} placement="top" triggerClassName={styles.sessionChipKillSlot}>
          <button
            type="button"
            className={styles.sessionTabKill}
            onClick={(e) => {
              e.stopPropagation();
              if (host) host.onKill?.();
              else useUiStore.getState().openSessionKill(session.sessionId);
            }}
            aria-label={killLabel}
            data-testid="session-chip-kill"
            data-session-id={session.sessionId}
          >
            <SkullIcon />
          </button>
        </Tooltip>
      )}
    </span>
  );
}

export default function SessionChipRow({ sessions, onSwitch, actions = false, testId = 'central-chip-row', hostOf }: {
  sessions: readonly Session[];
  onSwitch: (id: string) => void;
  /** Drag into a room, the prompt peek and Kill: every frame but CENTRAL. */
  actions?: boolean;
  testId?: string;
  /** Another computer's sessions: how each acts there. */
  hostOf?: (session: Session) => CardHost;
}) {
  return (
    <div className={styles.centralChipRow} data-testid={testId}>
      {sessions.map((s) => <SessionChip key={s.sessionId} session={s} onSwitch={onSwitch} actions={actions} host={hostOf?.(s)} />)}
    </div>
  );
}
