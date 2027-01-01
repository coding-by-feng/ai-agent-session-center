/**
 * SessionListRow — one session in a phone list (AASC-40), laid out as the Mac's rail card is (Dec 29 2026):
 *
 *   card  (◉)  agent-manager-2
 *              12 ✳ ★ Wants to run: npm run build  ■ Mobile  ≣4  10:31 ⚲
 *   list  (◉)  12 ✳ ★ agent-manager-2                      ≣4  10:31 ⚲
 *
 * The ring carries the status glyph (never colour alone). Then the card's number, when this phone can know it
 * (`number`), the agent's mark, ★ for a central (server/mcp), a green phone while this device is on a call with it, ⌁
 * for a session started outside AASC, what it is doing in words (its question while it waits for you), its room, a task
 * a central gave it, ≣ N queued prompts, the time it last did something, and a pin. `list` keeps the title's line, with
 * a second only for a usage limit or a fault. What a look leaves out is still spoken. No label: labels are each
 * device's own (labelStore never syncs), so the phone shows none (Oct 20 2026).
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
import { clockTime, formatAge } from '@/lib/chat/sessionsModel';
import { waitingLine } from '@/lib/chat/inboxModel';
import { workerBadgeCompactText, workerBadgeLabel, workerBadgeTone } from '@/lib/centralActivity';
import { openTaskFor, useMcpStore } from '@/stores/mcpStore';
import { roomColor } from '@/lib/roomColor';
import { detectAgentKind } from '@/lib/cliDetect';
import { centralGlyph, centralLabel } from '@/lib/centralChoice';
import { useClock } from '@/lib/chat/clock';
import type { PhoneListLook } from '@/stores/phoneListViewStore';
import { PhoneCallIcon, PinIcon } from '../phoneIcons';
import { cardToneOf } from '@/lib/cardEffect';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useOpenSessionBeside } from './useOpenSessionBeside';
import type { GripHandlers } from './useSessionRoomDrag';
import styles from '@/styles/modules/mobile/Sessions.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';

export interface SessionListRowProps {
  session: Session;
  /** Its number on the Mac; left out when this phone can't know it (some sessions aren't shared with it). */
  number?: number;
  /** It finished and you haven't looked yet: "Ready for review", the Mac's words. */
  unread?: boolean;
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
  return <span className={styles.cli} data-cli={cli} aria-hidden="true"><mark.Icon size={13} /></span>;
}

export default function SessionListRow({
  session,
  number,
  unread = false,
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
  const waiting = session.status === 'approval' || session.status === 'input' ? waitingLine(session) : null;
  // Finished and not opened: the ✓ and its words stay after the Mac lets the session go idle (Jan 2 2027).
  const finished = unread && (shown === 'waiting' || shown === 'idle');
  const words = stopped ?? waiting ?? (finished ? 'Ready for review' : status);
  const age = formatAge((now ?? clock) - (session.lastActivityAt ?? 0));
  const time = clockTime(session.lastActivityAt);
  // A task a central gave it that is not over: the Mac's WorkerBadge, as words (its tooltip would fight the row's hold).
  const task = useMcpStore((s) => (s.available === false ? undefined : openTaskFor(s.tasks, session.sessionId)));
  const taskCentral = useMcpStore((s) => (task ? s.centrals.get(task.centralId) : undefined));
  const taskRoom = useRoomStore((s) => (taskCentral?.kind === 'room' ? s.rooms.find((r) => r.id === taskCentral.scopeRef)?.name : undefined));
  const cli = detectAgentKind(session);
  const project = !hideProject && session.projectName && session.projectName !== title ? session.projectName : null;
  const cliWord = cli === 'claude' ? 'Claude Code' : cli ? agentLabel(cli) : null;
  const queuedWords = queued > 0 ? `${queued} queued prompt${queued === 1 ? '' : 's'}` : null;
  const ringing = alerting && !current;
  const shaking = useCardEffectStore((s) => s.shaking.has(session.sessionId));
  const centralWords = central ? centralLabel(central, centralRoomName) : null;
  const spoken = [
    title, number ? `number ${number}` : null, centralWords, cliWord, session.isExternal ? 'started outside AASC' : null, status,
    ringing && session.alerted ? 'alert' : null, calling ? 'on a call' : null, words === status ? null : words, project, room ? `room ${room.name}` : null,
    task ? workerBadgeLabel(task, taskCentral, taskRoom) : null, queuedWords, session.pinned ? 'pinned' : null, age === 'now' ? 'active now' : `${age} ago`,
  ]
    .filter(Boolean)
    .join(', ');

  const marks = (
    <>
      {!!number && !grip && <span className={styles.number} aria-hidden="true" data-testid={`session-number-${session.sessionId}`}>{number}</span>}
      <CliMark cli={cli} />
      {central && (
        <span className={styles.central} aria-hidden="true" data-testid={`session-central-${session.sessionId}`}>{centralGlyph(central.kind)}</span>
      )}
      {calling && <span className={styles.calling} aria-hidden="true" data-testid={`session-call-${session.sessionId}`}><PhoneCallIcon width={14} height={14} fill="currentColor" /></span>}
      {session.isExternal && <span className={styles.external} aria-hidden="true">⌁</span>}
    </>
  );
  const ends = (
    <>
      {task && <span className={styles.task} data-tone={workerBadgeTone(task.state)} aria-hidden="true">{workerBadgeCompactText(task)}</span>}
      {queued > 0 && (
        <span className={styles.queueCount} aria-hidden="true" data-testid={`session-queue-${session.sessionId}`}>
          <QueueTabIcon size={12} strokeWidth={2.2} />
          {queued}
        </span>
      )}
      {time && <span className={styles.time}>{time}</span>}
      {session.pinned && <span className={styles.pin} aria-hidden="true" data-testid={`session-pin-${session.sessionId}`}><PinIcon width={12} height={12} fill="currentColor" /></span>}
    </>
  );
  const titleText = <span className={styles.title}>{title}</span>;
  const wordsLine = <span className={styles.line} data-tone={waiting || stopped ? 'ask' : undefined}>{words}</span>;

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
      <span className={styles.avatar} data-alerting={ringing ? '' : undefined} data-alert-tone={ringing ? cardToneOf(session) : undefined}>
        <StatusRing status={finished ? 'waiting' : shown} interrupted={faultMark(session)} size={look === 'list' ? 'small' : 'regular'} />
      </span>
      {look === 'card' ? (
        <span className={styles.text}>
          <span className={styles.top}>{titleText}</span>
          <span className={styles.second}>
            {marks}
            {wordsLine}
            {/* A question, a limit or a fault takes the room's place; the room is still spoken. */}
            {room && !waiting && !stopped && (
              <span className={styles.roomMark} style={{ '--room-color': roomColor(room) } as CSSProperties}>
                <span className={styles.roomDot} />
                <span className={styles.roomName}>{room.name}</span>
              </span>
            )}
            {ends}
          </span>
        </span>
      ) : (
        <span className={styles.text}>
          <span className={styles.top}>{marks}{titleText}{ends}</span>
          {stopped && wordsLine}
        </span>
      )}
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
      data-session-card={session.sessionId}
      data-shaking={shaking && !dragging ? '' : undefined}
      style={dragging ? ({ '--drag-y': `${dragY}px` } as CSSProperties) : undefined}
    >
      {swipeActions?.length ? <SwipeRow actions={swipeActions}>{withMenu}</SwipeRow> : withMenu}
    </li>
  );
}
