/**
 * SessionListRow — one session in a phone list (AASC-40):
 *
 *   (◉)  agent-manager-2                         2m
 *    C   Wants to run: npm run build        ■ Mobile
 *
 * The CLI's mark (Claude / Codex) sits on a status ring that carries the status
 * glyph too (never colour alone); then the display title, how long since it
 * last did something, the one line that matters now (the pending ask, the
 * running tool, the start of the last answer), and the room. No label: labels are
 * each device's own (labelStore never syncs), so the phone shows none (Oct 20 2026).
 * Before the age, a ≣ N pill when prompts wait in its queue (Oct 21 2026): the
 * shared queueStore's count, as the desktop rail shows it; none when empty.
 * A central session (server/mcp) carries a ★ before its title, as its desktop
 * rail card does, and its scope in the row's name (Oct 27 2026).
 *
 * Two looks (Dec 27 2026, chosen in the View sheet): `card`, two lines in a box of its own (`.groupList[data-look='card']`);
 * `list`, the title's line alone, with a second only for a usage limit or a fault. What a look leaves out is still
 * spoken. A green phone marks a session this device is on a call with (`calling`).
 *
 * With `swipeActions` the row swipes left to reveal them; with `menuItems` a
 * press-and-hold (or right click, Shift+F10) opens them as a menu. The swipe is
 * never the only way: the menu repeats its actions. With `grip` (grouped by
 * room) a ≡ before the row drags it into another room (AASC-55).
 */
import type { CSSProperties } from 'react';
import type { Session } from '@/types';
import { ContextMenu, StatusRing, SwipeRow } from '../kit';
import type { ContextMenuItem, SwipeAction } from '../kit';
import { QueueTabIcon } from '../kit/kitIcons';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import { agentLabel, type AgentKind } from '@/lib/agentKinds';
import { useRoomStore } from '@/stores/roomStore';
import { useQueueStore } from '@/stores/queueStore';
import { useCentralSessionsShown } from '@/stores/centralFeatureStore';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { faultMark, isCompacting, isFinishingUp, phoneStatus } from '@/lib/chat/phoneStatus';
import { faultLabel } from '@/lib/resumeWatchdog';
import { LIMIT, PROCEED, displayStatus, limitLabel } from '@/lib/sessionStatusStyle';
import ProceedButton from './ProceedButton';
import { formatAge, nowLine } from '@/lib/chat/sessionsModel';
import { roomColor } from '@/lib/roomColor';
import { detectAgentKind } from '@/lib/cliDetect';
import { centralGlyph, centralLabel } from '@/lib/centralChoice';
import { useClock } from '@/lib/chat/clock';
import type { PhoneListLook } from '@/stores/phoneListViewStore';
import { PhoneCallIcon } from '../phoneIcons';
import { useOpenSessionBeside } from './useOpenSessionBeside';
import type { GripHandlers } from './useSessionRoomDrag';
import styles from '@/styles/modules/mobile/Sessions.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';

export interface SessionListRowProps {
  session: Session;
  /** The line under the title; default: what matters now (`nowLine`). */
  detail?: string;
  onOpen: (session: Session) => void;
  /** The clock the age is measured against; default: the shared phone clock. */
  now?: number;
  /** Leave the project out (a list grouped by project says it already). */
  hideProject?: boolean;
  /** Leave the room out (a list grouped by room says it already). */
  hideRoom?: boolean;
  /** `card` (two lines, the room beside the second) or `list` (one line). */
  look?: PhoneListLook;
  /** This device has a voice call with it. */
  calling?: boolean;
  swipeActions?: ReadonlyArray<SwipeAction>;
  menuItems?: ReadonlyArray<ContextMenuItem>;
  /** A grip before the row (Sessions grouped by room, AASC-55): hold and drag
   *  it into another room, or tap it for "Move to room…". Always shown, never
   *  revealed on hover, so the row never moves under a finger. */
  grip?: GripHandlers;
  /** This row is being dragged: it follows the finger by `dragY` px. */
  dragY?: number;
  /** Alert on and it finished unseen or needs you (lib/alertNotify `isAlerting`, Nov 24 2026): the status ring
   *  pulses, as the desktop card does. Not while this row's session is open beside the list (iPad split). */
  alerting?: boolean;
}

function GripIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M5 8h14M5 12h14M5 16h14" />
    </svg>
  );
}

function CliMark({ cli }: { cli: AgentKind | null }) {
  const mark = launcherForKind(cli);
  if (!mark) return null;
  return <span className={styles.cli} data-cli={cli} aria-hidden="true"><mark.Icon size={12} /></span>;
}

export default function SessionListRow({
  session,
  detail,
  onOpen,
  now,
  hideProject,
  hideRoom,
  look = 'card',
  calling = false,
  swipeActions,
  menuItems,
  grip,
  dragY,
  alerting = false,
}: SessionListRowProps) {
  const room = useRoomStore((s) => (hideRoom ? undefined : s.rooms.find((r) => r.sessionIds.includes(session.sessionId))));
  // A string or undefined, as CentralBadge reads it: re-renders only when that room is renamed.
  const centralRoomName = useRoomStore((s) =>
    session.central?.kind === 'room' ? s.rooms.find((r) => r.id === session.central?.scopeRef)?.name : undefined,
  );
  // No ★ while central sessions are off: the marker stays, for when they are on again (centralFeatureStore).
  const central = useCentralSessionsShown() ? session.central : undefined;
  const queued = useQueueStore((s) => s.queues.get(session.sessionId)?.length ?? 0);
  // The iPad's split view: this row's session (or a screen of it) is open in the right pane.
  const current = useOpenSessionBeside() === session.sessionId;
  const clock = useClock();
  const title = sessionDisplayTitle(session);
  const shown = displayStatus(session); // the P while the last answer asks you to proceed
  const status = shown === LIMIT
    ? limitLabel(session.interruption) // "Limit reached · resets 1:30pm"
    : phoneStatus(shown, faultMark(session), isCompacting(session), isFinishingUp(session)).label;
  // A limit or a fault says so in both looks, in the desktop's words: the ring alone doesn't say what happened.
  const fault = session.status !== 'ended' && faultMark(session) === true ? session.interruption : null;
  const stopped = shown === LIMIT ? status : fault ? `Stopped: ${faultLabel(fault.kind)}` : null;
  const line = detail ?? stopped ?? nowLine(session);
  const age = formatAge((now ?? clock) - (session.lastActivityAt ?? 0));
  const cli = detectAgentKind(session);
  const project = !hideProject && session.projectName && session.projectName !== title ? session.projectName : null;
  const cliWord = cli === 'claude' ? 'Claude Code' : cli ? agentLabel(cli) : null;
  const queuedWords = queued > 0 ? `${queued} queued prompt${queued === 1 ? '' : 's'}` : null;
  const ringing = alerting && !current;
  const centralWords = central ? centralLabel(central, centralRoomName) : null;
  const spoken = [title, centralWords, cliWord, status, ringing ? 'alert' : null, calling ? 'on a call' : null, line, project, room ? `room ${room.name}` : null, queuedWords, age === 'now' ? 'active now' : `${age} ago`]
    .filter(Boolean)
    .join(', ');

  const button = (
    <button
      type="button"
      className={styles.row}
      onClick={() => onOpen(session)}
      aria-label={spoken}
      aria-current={current ? 'true' : undefined}
      data-current={current ? '' : undefined}
      data-look={look}
      data-testid={`session-row-${session.sessionId}`}
    >
      <span className={styles.avatar} data-alerting={ringing ? '' : undefined}>
        <StatusRing status={shown} interrupted={faultMark(session)} />
        <CliMark cli={cli} />
      </span>
      <span className={styles.text}>
        <span className={styles.top}>
          {central && (
            <span className={styles.central} aria-hidden="true" data-testid={`session-central-${session.sessionId}`}>{centralGlyph(central.kind)}</span>
          )}
          {calling && <span className={styles.calling} aria-hidden="true" data-testid={`session-call-${session.sessionId}`}><PhoneCallIcon width={14} height={14} fill="currentColor" /></span>}
          <span className={styles.title}>{title}</span>
          {queued > 0 && (
            <span className={styles.queueCount} aria-hidden="true" data-testid={`session-queue-${session.sessionId}`}>
              <QueueTabIcon size={12} strokeWidth={2.2} />
              {queued}
            </span>
          )}
          <span className={styles.age}>{age}</span>
        </span>
        {look === 'card' && (line || room) && (
          <span className={styles.second}>
            <span className={styles.line}>{line}</span>
            {room && (
              <span className={styles.roomMark} style={{ '--room-color': roomColor(room) } as CSSProperties}>
                <span className={styles.roomDot} />
                <span className={styles.roomName}>{room.name}</span>
              </span>
            )}
          </span>
        )}
        {look === 'list' && stopped && <span className={styles.line}>{stopped}</span>}
      </span>
    </button>
  );

  // Dec 19 2026 (plan D2): the amber P sends "proceed" in one tap, beside the row, as the desktop rail's does.
  const withProceed = shown === PROCEED ? (
    <div className={styles.proceedRow}>
      {button}
      <ProceedButton sessionId={session.sessionId} title={title} />
    </div>
  ) : button;

  const withGrip = grip ? (
    <div className={roomStyles.gripRow}>
      <button
        type="button"
        className={roomStyles.grip}
        aria-label={`Move ${title} to another room: hold and drag it onto a room, or tap to choose`}
        aria-haspopup="dialog"
        data-testid={`session-grip-${session.sessionId}`}
        {...grip}
      >
        <GripIcon />
      </button>
      {withProceed}
    </div>
  ) : withProceed;
  const withMenu = menuItems?.length
    ? <ContextMenu items={menuItems} label={`Actions for ${title}`}>{withGrip}</ContextMenu>
    : withGrip;
  const dragging = dragY !== undefined;
  return (
    <li
      className={styles.item}
      data-grip={grip ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      style={dragging ? ({ '--drag-y': `${dragY}px` } as CSSProperties) : undefined}
    >
      {swipeActions?.length ? <SwipeRow actions={swipeActions}>{withMenu}</SwipeRow> : withMenu}
    </li>
  );
}
