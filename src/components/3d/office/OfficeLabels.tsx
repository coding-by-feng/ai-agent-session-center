/**
 * The words that show only up close or under the pointer: each robot's name and agent, what it is doing, and the name of
 * the room pointed at. Plain DOM over the canvas, so they follow the theme and stay sharp; the frame loop moves them.
 */
import { useEffect, useRef, useState } from 'react';
import { agentKindInfo } from '@/lib/agentKinds';
import type { OfficeLayout } from '@/lib/office/layout';
import { bubbleWords, type OfficePerson } from '@/lib/office/people';
import { BUBBLES_ZOOM, NAMES_ZOOM, project } from '@/lib/office/view';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/OfficeScene.module.css';
import type { CrewMember } from './crew';
import { onEveryFrame, type OfficeStage } from './stage';
import type { OfficeHover } from './useOfficePointer';

const HEAD_Y = 1.5;
const ROOM_NAME_Y = 1;
const EDGE = 80;

const mark = (person: OfficePerson): string => (person.agent === 'unknown' ? '?' : agentKindInfo(person.agent).label.slice(0, 2));

interface OfficeLabelsProps { members: readonly CrewMember[]; layout: OfficeLayout; stage: OfficeStage; hover: OfficeHover; selected: string | null; /** The robot whose card is open: the card says both. */ carded: string | null; /** Over a robot in the hand: what letting go does. */ held: { sessionId: string; text: string } | null }

export default function OfficeLabels({ members, layout, stage, hover, selected, carded, held }: OfficeLabelsProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [close, setClose] = useState(false);
  const room = hover.roomId ? layout.rooms.find((r) => r.id === hover.roomId) : undefined;
  const picked = (id: string) => id === hover.sessionId || id === selected;
  const shown = members.filter(({ person }) => person.id !== carded && (near || picked(person.id)));

  useEffect(() => {
    const place = () => {
      const { view, size, spots } = stage;
      setNear(view.zoom >= NAMES_ZOOM);
      setClose(view.zoom >= BUBBLES_ZOOM);
      for (const el of root.current?.children ?? []) {
        if (!(el instanceof HTMLElement)) continue;
        const { session, x: rx, z: rz } = el.dataset;
        const spot = session ? spots.get(session) : undefined;
        const at = spot
          ? project(view, size, [spot.x, spot.y + (el.dataset.part === 'bubble' ? HEAD_Y : 0), spot.z])
          : rx && rz ? project(view, size, [Number(rx), ROOM_NAME_Y, Number(rz)]) : null;
        const visible = at !== null && at.x > -EDGE && at.x < size.width + EDGE && at.y > -EDGE && at.y < size.height + EDGE && (spot?.grow ?? 1) > 0.6;
        el.dataset.visible = visible ? 'yes' : 'no';
        if (visible) el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
      }
    };
    return onEveryFrame(stage, place);
  }, [stage]);

  return (
    <div className={styles.labels} ref={root}>
      {shown.flatMap(({ person, leftAt }) => [
        <div key={person.id} className={styles.label} data-session={person.id} data-part="name">
          <span className={styles.name}>
            <span className={styles.mark} data-agent={person.agent} title={person.agent === 'unknown' ? t('office.agent.unknown') : agentKindInfo(person.agent).label}>{mark(person)}</span>
            <span className={styles.nameText}>{person.title}</span>
          </span>
        </div>,
        ...(person.bubble && person.kind === 'working' && leftAt === null && (close || picked(person.id))
          ? [<div key={`${person.id}-bubble`} className={styles.label} data-session={person.id} data-part="bubble"><span className={styles.bubble}>{bubbleWords(person.bubble, t)}</span></div>]
          : []),
      ])}
      {held && (
        <div key="held" className={styles.label} data-session={held.sessionId} data-part="bubble"><span className={`${styles.bubble} ${styles.held}`} role="status">{held.text}</span></div>
      )}
      {room && (
        <div key="room" className={styles.label} data-x={room.x} data-z={room.z - room.d / 2} data-part="room"><span className={styles.roomName}>{room.name}</span></div>
      )}
    </div>
  );
}
