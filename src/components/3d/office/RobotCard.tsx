/**
 * RobotCard: rest the mouse on a robot and its session's details open beside it, the preview the session cards show
 * (`SessionPromptPeek`) with its agent, model, room and what it is doing or asking. A robot is a spot on the canvas, not an element,
 * so this keeps `Tooltip`'s look, delay and placement but follows the pointer the scene reports.
 *
 * The pointer may move onto the card to scroll it or ask for a summary. A press or the wheel on the office, Escape, or
 * the robot moving away (a zoom, a turn, its desk sliding, its session killed) closes it.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import SessionPromptPeek from '@/components/session/SessionPromptPeek';
import { bubbleWords, type Bubble } from '@/lib/office/people';
import { runsOnLine, waitingForLine } from '@/lib/office/robotCard';
import { robotBox } from '@/lib/office/view';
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
/** A robot that moved this far on screen is no longer where its card points. */
const DRIFT_PX = 24;
const AWAY: TooltipPos = { left: -9999, top: -9999, placement: 'right' };
const keep = (e: SyntheticEvent) => e.stopPropagation();

interface RobotCardProps { stage: OfficeStage; surface: RefObject<HTMLElement | null>; hovered: string | null; /** Whose card is open now. */ onShown: (id: string | null) => void; /** What that robot is busy with. */ doing: Bubble | null }

function boxOf(stage: OfficeStage, surface: HTMLElement | null, id: string): TriggerBox | null {
  const spot = stage.spots.get(id);
  if (!spot || !surface) return null;
  const at = surface.getBoundingClientRect();
  const box = robotBox(spot, stage.view, stage.size);
  return { left: at.left + box.left, right: at.left + box.right, top: at.top + box.top, bottom: at.top + box.bottom, width: box.right - box.left, height: box.bottom - box.top };
}

export default function RobotCard({ stage, surface, hovered, onShown, doing }: RobotCardProps) {
  const [open, setOpen] = useState<{ id: string; box: TriggerBox } | null>(null);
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
        const box = boxOf(stage, surface.current, hovered);
        setOpen((now) => (now?.id === hovered ? now : box && { id: hovered, box }));
      }, OPEN_MS);
    }
    return stop;
  }, [hovered, leave, stop, stage, surface]);

  useEffect(() => {
    const el = surface.current;
    const close = () => { stop(); setOpen(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    el?.addEventListener('pointerdown', close);
    el?.addEventListener('wheel', close, { passive: true });
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      el?.removeEventListener('pointerdown', close);
      el?.removeEventListener('wheel', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [surface, stop]);

  useEffect(() => {
    if (!open) {
      onCard.current = false;
      return undefined;
    }
    return onEveryFrame(stage, () => {
      const box = boxOf(stage, surface.current, open.id);
      if (!box || Math.abs(box.left - open.box.left) > DRIFT_PX || Math.abs(box.top - open.box.top) > DRIFT_PX) setOpen(null);
    });
  }, [open, stage, surface]);

  const shown = open?.id ?? null;
  useEffect(() => onShown(shown), [onShown, shown]);

  return open && <Card key={open.id} sessionId={open.id} doing={doing} box={open.box} onEnter={enter} onLeave={exit} />;
}

function Card({ sessionId, doing, box, onEnter, onLeave }: { sessionId: string; doing: Bubble | null; box: TriggerBox; onEnter: () => void; onLeave: () => void }) {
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
      ref={card} role="tooltip" tabIndex={-1} data-testid="robot-card"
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
      <p className={office.openHint}>{t('office.card.open')}</p>
      <span className={styles.arrow} style={arrowStyle(pos)} aria-hidden />
    </div>,
    document.body,
  );
}
