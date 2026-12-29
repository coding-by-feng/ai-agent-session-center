/**
 * RobotCard: rest the mouse on a robot and its session's details open beside it, the preview the session cards show
 * (`SessionPromptPeek`) with its agent, model, room and what it is doing or asking. A robot is a spot on the canvas, not an element,
 * so this keeps `Tooltip`'s look, delay and placement but follows the pointer the scene reports.
 *
 * The pointer may move onto the card to scroll it or ask for a summary. A press or the wheel on the office, Escape, the
 * view moving (a zoom, a turn) or its session being killed closes it; a robot that stands up or slides takes it along.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import SessionPromptPeek from '@/components/session/SessionPromptPeek';
import { OWN_ESCAPE, useOwnEscape } from '@/hooks/useOwnEscape';
import { robotOpensOn } from '@/lib/liveSession';
import { bubbleWords, type Bubble } from '@/lib/office/people';
import { runsOnLine, waitingForLine } from '@/lib/office/robotCard';
import { robotBox, type RobotSpot } from '@/lib/office/view';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { arrowStyle, computePosition, type TooltipPos, type TriggerBox } from '@/lib/tooltipPosition';
import { useT } from '@/stores/languageStore';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import office from '@/styles/modules/OfficeScene.module.css';
import styles from '@/styles/modules/Tooltip.module.css';
import { onEveryFrame, type OfficeStage } from './stage';

/** The session cards' own delay (Tooltip). */
const OPEN_MS = 350;
/** Long enough to cross from the robot to its card. */
const LEAVE_MS = 250;
/** This far on screen from where its card points, a robot has moved. */
const DRIFT_PX = 24;
const AWAY: TooltipPos = { left: -9999, top: -9999, placement: 'right' };
const keep = (e: SyntheticEvent) => e.stopPropagation();

interface RobotCardProps { stage: OfficeStage; surface: RefObject<HTMLElement | null>; hovered: string | null; /** An open session lies over the office. */ covered?: boolean; /** In a call's panel, where a click may switch the call instead. */ inCall?: boolean; /** Whose card is open now. */ onShown: (id: string | null) => void; /** What that robot is busy with. */ doing: Bubble | null }

interface Opened { id: string; box: TriggerBox; /** Where the robot was then. */ spot: RobotSpot }
const drifted = (a: TriggerBox, b: TriggerBox): boolean => Math.abs(a.left - b.left) > DRIFT_PX || Math.abs(a.top - b.top) > DRIFT_PX;

function boxOf(stage: OfficeStage, surface: HTMLElement, spot: RobotSpot): TriggerBox {
  const at = surface.getBoundingClientRect();
  const box = robotBox(spot, stage.view, stage.size);
  return { left: at.left + box.left, right: at.left + box.right, top: at.top + box.top, bottom: at.top + box.bottom, width: box.right - box.left, height: box.bottom - box.top };
}

function placeOf(stage: OfficeStage, surface: HTMLElement | null, id: string): Opened | null {
  const spot = stage.spots.get(id);
  return spot && surface ? { id, spot, box: boxOf(stage, surface, spot) } : null;
}

export default function RobotCard({ stage, surface, hovered, covered = false, inCall = false, onShown, doing }: RobotCardProps) {
  const [open, setOpen] = useState<Opened | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The pointer is on the card. The scene says "left the robot" a moment after that, which must not close it. */
  const onCard = useRef(false);
  const stop = useCallback(() => clearTimeout(timer.current), []);
  const leave = useCallback(() => {
    stop();
    timer.current = setTimeout(() => setOpen(null), LEAVE_MS);
  }, [stop]);

  const enter = useCallback(() => { onCard.current = true; stop(); }, [stop]);
  const exit = useCallback(() => { onCard.current = false; leave(); }, [leave]);

  useEffect(() => {
    if (!hovered) {
      if (!onCard.current) leave();
    } else {
      stop();
      timer.current = setTimeout(() => {
        const next = placeOf(stage, surface.current, hovered);
        setOpen((now) => (now?.id === hovered ? now : next));
      }, OPEN_MS);
    }
    return stop;
  }, [hovered, leave, stop, stage, surface]);

  useEffect(() => {
    const el = surface.current;
    const close = () => { stop(); setOpen(null); };
    el?.addEventListener('pointerdown', close);
    el?.addEventListener('wheel', close, { passive: true });
    window.addEventListener('resize', close);
    return () => {
      el?.removeEventListener('pointerdown', close);
      el?.removeEventListener('wheel', close);
      window.removeEventListener('resize', close);
    };
  }, [surface, stop]);

  useEffect(() => {
    if (!open) {
      onCard.current = false;
      return undefined;
    }
    return onEveryFrame(stage, () => {
      const now = placeOf(stage, surface.current, open.id);
      if (!now) return setOpen(null);
      if (!drifted(now.box, open.box)) return undefined;
      // Seen from the view it opened in, has it moved? If not, the view did.
      const viewMoved = drifted(boxOf(stage, surface.current!, open.spot), open.box);
      return setOpen(viewMoved ? null : now);
    });
  }, [open, stage, surface]);

  const close = useCallback(() => { stop(); setOpen(null); }, [stop]);
  useOwnEscape(open !== null, close);
  // The office stands still behind it, so the frames that would close the card don't come.
  const [wasCovered, setWasCovered] = useState(covered);
  if (wasCovered !== covered) {
    setWasCovered(covered);
    if (covered) setOpen(null);
  }

  const shown = open?.id ?? null;
  useEffect(() => onShown(shown), [onShown, shown]);

  return open && <Card key={open.id} sessionId={open.id} doing={doing} inCall={inCall} box={open.box} onEnter={enter} onLeave={exit} />;
}

function Card({ sessionId, doing, inCall, box, onEnter, onLeave }: { sessionId: string; doing: Bubble | null; inCall: boolean; box: TriggerBox; onEnter: () => void; onLeave: () => void }) {
  const t = useT();
  const session = useSessionStore((s) => s.sessions.get(sessionId));
  const rooms = useRoomStore((s) => s.rooms);
  const card = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<TooltipPos>(AWAY);

  // Measured by its layout size, and again once narrowed to the room beside the robot (as Tooltip does).
  useLayoutEffect(() => {
    if (!card.current || !body.current) return;
    const height = card.current.offsetHeight + body.current.scrollHeight - body.current.clientHeight;
    setPos(computePosition(box, { width: card.current.offsetWidth, height }, 'right', true));
  }, [box, session, doing, pos.maxWidth]);

  if (!session) return null;
  const runsOn = runsOnLine(session, rooms);
  const now = waitingForLine(session) || (doing && bubbleWords(doing, t));
  return createPortal(
    <div
      ref={card} role="tooltip" tabIndex={-1} data-testid="robot-card" {...OWN_ESCAPE}
      className={`${styles.tooltip} ${styles.tooltipWide} ${styles.tooltipInteractive} ${styles[`placement_${pos.placement}`]}`}
      style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight, '--tooltip-room': pos.maxWidth === undefined ? undefined : `${pos.maxWidth}px` } as CSSProperties}
      onMouseEnter={onEnter} onMouseLeave={onLeave} onClick={keep} onDoubleClick={keep} onContextMenu={keep}
    >
      <div className={styles.label}>{sessionDisplayTitle(session)}</div>
      <div ref={body} className={styles.body}>
        {runsOn && <p className={office.runsOn}>{runsOn}</p>}
        {now && <p className={office.now}>{now}</p>}
        <SessionPromptPeek session={session} />
      </div>
      <p className={office.openHint}>{t(!inCall && robotOpensOn(session) === 'terminal' ? 'office.card.terminal' : 'office.card.open')}</p>
      <span className={styles.arrow} style={arrowStyle(pos)} aria-hidden />
    </div>,
    document.body,
  );
}
