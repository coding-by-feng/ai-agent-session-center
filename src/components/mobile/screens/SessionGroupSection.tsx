/**
 * SessionGroupSection — one group of the phone's Sessions list: a status section, a room, a project, or a built-in
 * frame (Central, Pinned, Active now). Its header, then its rows, then its quiet sessions as chips (Dec 25 2026).
 * Split out of SessionsScreen on Dec 25 2026.
 */
import { useCallback, type CSSProperties, type PointerEvent } from 'react';
import type { Session } from '@/types';
import { ListSection } from '../kit';
import type { ContextMenuItem, SwipeAction } from '../kit';
import { CentralGroupHeader, PinnedGroupHeader, ProjectGroupHeader, RecentGroupHeader, RoomGroupHeader } from './RoomGroupParts';
import SessionListRow from './SessionListRow';
import QuietChips from './QuietChips';
import type { GripHandlers, SessionDrag } from './useSessionRoomDrag';
import { splitQuiet, type QuietContext } from '@/lib/centralChips';
import type { SessionGroup, SessionsGroupBy } from '@/lib/chat/sessionsModel';
import type { RecentOrder } from '@/lib/recentSessions';
import styles from '@/styles/modules/mobile/Sessions.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';

/** What a group grouped by room adds (AASC-55): folding, both drags, the room's menu. */
export interface RoomGrouping {
  collapsed: ReadonlySet<string>;
  onToggleRoom: (roomId: string) => void;
  /** The built-in Central, Pinned and Active now groups' folds: the desktop's own flags, on this device. */
  centralCollapsed: boolean;
  onToggleCentral: () => void;
  recentCollapsed: boolean;
  onToggleRecent: () => void;
  /** The sessions put down from Active now today (Nov 24 2026): the header's Put back chip lists them. */
  recentPutDown: readonly Session[];
  pinnedCollapsed: boolean;
  onTogglePinned: () => void;
  /** Active now's order switch (Dec 19 2026, plan D7). */
  recentOrder: RecentOrder;
  onToggleRecentOrder: () => void;
  onRoomMenu: (roomId: string) => void;
  onRoomGripDown: (e: PointerEvent, roomId: string) => void;
  /** The room being reordered, and how far each passed room slides aside. */
  liftedRoomId: string | null;
  roomShifts: ReadonlyMap<string, number>;
  registerRoomEl: (roomId: string, el: HTMLElement | null) => void;
  registerGroup: (key: string, roomId: string | null, el: HTMLElement | null) => void;
  /** Sessions show their ≡ (Arrange, Dec 25 2026); rooms always show theirs. */
  arranging: boolean;
  gripFor: (sessionId: string, fromRoomId: string | null) => GripHandlers;
  sessionDrag: SessionDrag | null;
}

/** What a group grouped by project adds (Nov 4 2026): folding and the drag, both this phone's. */
export interface ProjectFrames {
  collapsed: ReadonlySet<string>;
  onToggle: (projectKey: string) => void;
  onGripDown: (e: PointerEvent, projectKey: string) => void;
  /** The project being reordered, and how far each passed project slides aside. */
  liftedKey: string | null;
  shifts: ReadonlyMap<string, number>;
  registerEl: (projectKey: string, el: HTMLElement | null) => void;
}

interface GroupProps {
  group: SessionGroup;
  /** The Idle section may fold (not while a search lists every match). */
  foldable: boolean;
  groupBy: SessionsGroupBy;
  now: number;
  folded: boolean;
  onToggleFold: () => void;
  /** `inRecent`: the row is Active now's copy, which alone offers Put down (as on the desktop). */
  rowProps: (session: Session, inRecent: boolean) => { swipeActions: SwipeAction[]; menuItems: ContextMenuItem[]; alerting: boolean; calling: boolean };
  onOpen: (session: Session) => void;
  /** Set when grouped by room. */
  rooms?: RoomGrouping;
  /** Set when grouped by project. */
  projects?: ProjectFrames;
  /** Rows in two lines (Dec 25 2026); off: the three-line look. */
  twoLine: boolean;
  /** Which sessions are quiet enough for a chip at the group's end; null: every session is a row. */
  quiet: QuietContext | null;
  /** A project group's ＋: a new session in its folder, as the desktop's project frames offer. */
  onNewHere?: (dir: string) => void;
}

export default function SessionGroupSection({ group, foldable, groupBy, now, folded, onToggleFold, rowProps, onOpen, rooms, projects, twoLine, quiet, onNewHere }: GroupProps) {
  const count = group.sessions.length;
  const roomId = group.room?.id ?? null;
  const projectKey = projects ? group.projectKey ?? null : null;
  // Central, Pinned and Recent (By room) list sessions that are also in their rooms: never a
  // drop target (their null room would read as "No room") and their copies have no grip.
  const builtin = group.kind === 'central' || group.kind === 'recent' || group.kind === 'pinned';
  const frameFolded = group.kind === 'central' ? !!rooms?.centralCollapsed
    : group.kind === 'recent' ? !!rooms?.recentCollapsed
    : group.kind === 'pinned' ? !!rooms?.pinnedCollapsed
    : projectKey ? !!projects?.collapsed.has(projectKey)
    : !!(rooms && roomId && rooms.collapsed.has(roomId));
  const groupRef = useCallback((el: HTMLDivElement | null) => {
    if (projectKey) projects?.registerEl(projectKey, el);
    if (!rooms || builtin) return;
    rooms.registerGroup(group.key, roomId, el);
    if (roomId) rooms.registerRoomEl(roomId, el);
  }, [rooms, projects, builtin, group.key, roomId, projectKey]);
  // The header sits outside the list's region, so the region is named by the
  // group alone ("Needs you"), not by its buttons too.
  const header = rooms && group.kind === 'central' ? (
    <CentralGroupHeader count={count} collapsed={frameFolded} onToggle={rooms.onToggleCentral} />
  ) : rooms && group.kind === 'pinned' ? (
    <PinnedGroupHeader count={count} collapsed={frameFolded} onToggle={rooms.onTogglePinned} />
  ) : rooms && group.kind === 'recent' ? (
    <RecentGroupHeader
      count={count}
      collapsed={frameFolded}
      onToggle={rooms.onToggleRecent}
      order={{ value: rooms.recentOrder, onToggle: rooms.onToggleRecentOrder }}
      putDown={rooms.recentPutDown}
    />
  ) : rooms && group.room ? (
    <RoomGroupHeader
      room={group.room}
      title={group.title}
      count={group.subtreeCount ?? count}
      color={group.color}
      collapsed={frameFolded}
      onToggle={rooms.onToggleRoom}
      onMenu={rooms.onRoomMenu}
      onGripDown={group.sub ? undefined : rooms.onRoomGripDown}
    />
  ) : projects && projectKey ? (
    <ProjectGroupHeader
      projectKey={projectKey}
      title={group.title}
      count={count}
      color={group.color}
      collapsed={frameFolded}
      onToggle={projects.onToggle}
      onGripDown={projects.onGripDown}
      onNew={group.launchPath && group.local !== false && onNewHere ? () => onNewHere(group.launchPath!) : undefined}
    />
  ) : (
    <div className={styles.groupHeader}>
      <h2 className={styles.groupTitle}>{group.title} · {count}</h2>
      {foldable && (
        <button type="button" className={styles.groupAction} onClick={onToggleFold} aria-expanded={!folded}>
          {folded ? `Show ${count}` : 'Hide'}
        </button>
      )}
    </div>
  );
  // A sub-room folds away with any room above it on this phone (Dec 14 2026; any depth, Dec 17).
  if (group.sub && rooms && (group.ancestorIds ?? (group.room?.parentId ? [group.room.parentId] : [])).some((id) => rooms.collapsed.has(id))) return null;
  const { cards, chips } = quiet ? splitQuiet(group.sessions, quiet) : { cards: group.sessions, chips: [] };
  const drag = builtin ? null : rooms?.sessionDrag ?? null;
  const frameId = roomId ?? projectKey;
  const frameShift = frameId ? (rooms?.roomShifts ?? projects?.shifts)?.get(frameId) : undefined;
  const lifted = frameId !== null && (rooms?.liftedRoomId ?? projects?.liftedKey) === frameId;
  return (
    <div
      ref={groupRef}
      className={`${styles.group} ${rooms || projects ? roomStyles.roomGroup : ''}${builtin ? ` ${roomStyles.recentGroup}` : ''}${group.sub ? ` ${roomStyles.subRoomGroup}` : ''}`}
      data-room-lifted={lifted ? '' : undefined}
      data-folded={frameFolded ? '' : undefined}
      data-drop-target={drag && drag.overRoomId === roomId && drag.fromRoomId !== roomId ? '' : undefined}
      style={frameShift || group.sub ? ({
        ...(frameShift ? { '--room-shift': `${frameShift}px` } : {}),
        ...(group.sub ? { '--room-depth': Math.min(group.depth ?? 1, 3) } : {}),
      } as CSSProperties) : undefined}
      data-testid={rooms ? `room-group-${builtin ? group.kind : roomId ?? 'none'}` : projectKey ? `project-group-${projectKey}` : undefined}
    >
      {header}
      {frameFolded ? null : (
      <ListSection label={group.title} className={styles.groupList}>
      {count === 0 && rooms && group.kind === 'recent' ? (
        <li className={roomStyles.emptyRoom}>All put down for today.</li>
      ) : count === 0 && rooms ? (
        <li className={roomStyles.emptyRoom}>{rooms.arranging ? 'No sessions. Hold a session’s ≡ and drop it here.' : 'No sessions. Hold a session and choose Move to room.'}</li>
      ) : folded ? (
        <li className={styles.foldedNote}>
          <button type="button" className={styles.foldedButton} onClick={onToggleFold} aria-expanded={false}>
            {count} idle sessions folded · Show them
          </button>
        </li>
      ) : (
        <>
          {cards.map((s) => (
            <SessionListRow
              key={s.sessionId}
              session={s}
              now={now}
              twoLine={twoLine}
              hideRoom={groupBy === 'room' && !builtin}
              hideProject={groupBy === 'project'}
              onOpen={onOpen}
              grip={builtin || !rooms?.arranging ? undefined : rooms.gripFor(s.sessionId, roomId)}
              dragY={drag?.sessionId === s.sessionId ? drag.dy : undefined}
              {...rowProps(s, group.kind === 'recent')}
            />
          ))}
          {chips.length > 0 && (
            <QuietChips sessions={chips} now={now} onOpen={onOpen} menuFor={(s) => rowProps(s, group.kind === 'recent').menuItems} />
          )}
        </>
      )}
      </ListSection>
      )}
    </div>
  );
}
