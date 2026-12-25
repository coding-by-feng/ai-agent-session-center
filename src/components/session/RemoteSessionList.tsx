/**
 * RemoteSessionList — one other computer's sessions, drawn as this computer's own list is (Dec 25 2026): the same frames
 * (`buildStripItems`), cards (SessionTabCard) and chips, over that computer's rooms.
 *
 *   alone (its chip chosen)   PINNED · ACTIVE NOW · a frame per room (or project, or one flat list: the View menu's)
 *   among all computers       its room frames only: its pinned and active sessions are in this list's own frames above
 *
 * Folding a frame here is this window's; nothing folds there. A card dropped on another of its rooms moves there.
 * Making, moving, renaming or killing a whole room is not offered: that computer's own window does it (⧉).
 */
import { useMemo, type ReactNode } from 'react';
import type { Room, Session } from '@/types';
import type { RemoteFrame } from '@/lib/remoteStrip';
import { useCompletionAttention } from '@/hooks/useSessionStrip';
import { useRemoteSessionRoomDrop, type SessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { groupByRoom } from '@/lib/builtinFrameGroups';
import { splitQuiet } from '@/lib/centralChips';
import type { ComputerSessionRow } from '@/lib/computersApi';
import { listedSummaries, remoteRooms, remoteSession } from '@/lib/remoteSessions';
import { remoteStripItems } from '@/lib/remoteStripItems';
import { ancestorsOf, roomPathOf } from '@/lib/roomTree';
import type { StripItem } from '@/lib/sessionStrip';
import type { ComputerControl } from '@/stores/computerControlStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useUiStore } from '@/stores/uiStore';
import BuiltinFrame from './BuiltinFrame';
import FrameRoomGroups from './FrameRoomGroups';
import FrameRoomViewToggle from './FrameRoomViewToggle';
import RecentOrderToggle from './RecentOrderToggle';
import SessionChipRow from './SessionChipRow';
import { FrameCollapseIcon } from './SessionFrameIcons';
import SessionTabCard from './SessionTabCard';
import { patchAndAct, remoteCardHost } from './remoteCardHost';
import { showRemoteSession } from './showRemoteSession';
import styles from '@/styles/modules/DetailPanel.module.css';

const NO_ROWS: Readonly<Record<string, ComputerSessionRow>> = {};

/** What its rows would call the room: an older computer's rooms are named from them. */
const roomPathLabel = (rooms: readonly Room[], roomId: string): string | null => {
  const room = rooms.find((r) => r.id === roomId);
  return room ? [...ancestorsOf(rooms, room)].reverse().concat(room).map((r) => r.name).join(' › ') : null;
};

interface Props {
  frame: RemoteFrame;
  control: ComputerControl | undefined;
  now: number;
  vertical: boolean;
  /** Only this computer is listed. */
  alone: boolean;
  searching: boolean;
}

export default function RemoteSessionList({ frame, control, now, vertical, alone, searching }: Props) {
  const { id: computerId, name: computerName } = frame;
  const rows = control?.rows ?? NO_ROWS;
  const level = control?.level ?? null;
  const mode = useUiStore((s) => s.sessionSortMode);
  const cardMode = useUiStore((s) => s.cardDisplayMode);
  const projectOrder = useUiStore((s) => s.projectOrder);
  const recentOrder = useUiStore((s) => s.recentRoomOrder);
  const pinnedFlat = useUiStore((s) => s.pinnedRoomFlat);
  const folds = useUiStore((s) => s.frameGroupFolds);
  const toggleFold = useUiStore((s) => s.toggleFrameGroupFold);
  const currentId = useRemoteViewStore((s) => (s.shown?.computerId === computerId ? s.shown.sessionId : ''));

  const sessions = useMemo(
    () => new Map(listedSummaries(frame.sessions, control).map((s) => [s.id, remoteSession(s, rows[s.id] ?? null, now)])),
    [frame.sessions, control, rows, now],
  );
  const rooms = useMemo(() => remoteRooms(rows, control?.rooms), [rows, control?.rooms]);
  const [attentionIds, acknowledge] = useCompletionAttention(sessions, currentId);

  const items = useMemo((): StripItem[] => {
    // The top bar is one row: its cards name nothing below them, so no frame inside this computer's frame.
    if (!vertical) return remoteStripItems({ sessions: sessions.values(), rooms: [], mode: 'activity', projectOrder, recentOrder, builtins: false, now });
    return remoteStripItems({ sessions: sessions.values(), rooms, mode, projectOrder, recentOrder, builtins: alone && !searching, now });
  }, [sessions, rooms, mode, alone, searching, vertical, projectOrder, recentOrder, now]);

  const hostOf = (session: Session) =>
    remoteCardHost({ computerId, computerName, session, row: rows[session.sessionId] ?? null, level });
  const open = (id: string) => {
    acknowledge(id);
    showRemoteSession(computerId, computerName, id);
  };
  const drop = useRemoteSessionRoomDrop(computerId, (sessionId, roomId) => {
    const row = rows[sessionId];
    if (row && row.roomId !== roomId) void patchAndAct(computerId, row, { roomId, roomPath: roomPathLabel(rooms, roomId) }, 'room_move', { roomId });
  });

  const card = (s: Session, copy: { showPath?: boolean } | null = null) => {
    const host = hostOf(s);
    return (
      <SessionTabCard
        key={s.sessionId}
        session={s}
        host={host}
        isCurrent={s.sessionId === currentId}
        isCopy={copy !== null}
        roomPath={copy?.showPath ? roomPathOf(rooms, s.sessionId) : null}
        canDrag={host.canMove}
        onSwitch={open}
        isCompact={cardMode !== 'detailed'}
        // No number: the number shortcuts open this computer's sessions.
        index={0}
        needsAttention={attentionIds.has(s.sessionId)}
      />
    );
  };
  const withChips = (list: Session[], cards: (list: Session[]) => ReactNode) => {
    if (!vertical || cardMode !== 'chips') return cards(list);
    const queuedIds = new Set(list.filter((s) => (rows[s.sessionId]?.queueCount ?? 0) > 0).map((s) => s.sessionId));
    const split = splitQuiet(list, { currentId, attentionIds, queuedIds });
    return (
      <>
        {split.cards.length > 0 && cards(split.cards)}
        {split.chips.length > 0 && <SessionChipRow sessions={split.chips} onSwitch={open} actions testId="remote-chip-row" hostOf={hostOf} />}
      </>
    );
  };
  const own = (list: Session[]) => withChips(list, (shown) => shown.map((s) => card(s)));

  const foldKey = (key: string) => `remote:${computerId}:${key}`;
  const folded = (key: string) => !searching && folds.has(foldKey(key));
  const foldProps = (key: string) => ({ collapsed: folded(key), onToggle: () => toggleFold(foldKey(key)) });

  return items.map((item) => {
    switch (item.type) {
      case 'pinned': {
        const { collapsed, onToggle } = foldProps('pinned');
        return (
          <BuiltinFrame
            key="pinned" label="Pinned" className={styles.pinnedRoomGroup} count={item.sessions.length}
            title={`Pinned on ${computerName}. Each is also listed below.`}
            collapsed={collapsed} onToggleCollapse={onToggle} headerControl={<FrameRoomViewToggle />}
          >
            {pinnedFlat
              ? withChips(item.sessions, (list) => list.map((s) => card(s, { showPath: true })))
              : <FrameRoomGroups frame={`Pinned on ${computerName}`} foldKey={foldKey('pinned')} searching={searching}
                  groups={groupByRoom(item.sessions, rooms)} cards={(list) => withChips(list, (shown) => shown.map((s) => card(s, {})))} />}
          </BuiltinFrame>
        );
      }
      case 'recent': {
        const { collapsed, onToggle } = foldProps('recent');
        return (
          <BuiltinFrame
            key="recent" label="Active now" className={styles.recentRoomGroup} count={item.sessions.length}
            title={`Active now: the sessions on ${computerName} working or waiting for you. Each is also listed below.`}
            collapsed={collapsed} onToggleCollapse={onToggle}
            headerControl={item.sessions.length > 1 ? <RecentOrderToggle /> : undefined}
          >
            {item.sessions.map((s) => card(s, {}))}
          </BuiltinFrame>
        );
      }
      case 'room': {
        if (ancestorsOf(rooms, item.room).some((r) => folded(r.id))) return null;
        return (
          <RemoteGroupFrame
            key={item.room.id} name={item.room.name} noun={item.sub ? 'Sub-room' : 'Room'} computerName={computerName}
            color={item.color} depth={item.sub ? item.depth ?? 1 : 0} count={item.subtreeCount ?? item.sessions.length}
            foldable={!searching} {...foldProps(item.room.id)} dropProps={drop.dropProps(item.room.id)}
          >
            {own(item.sessions)}
          </RemoteGroupFrame>
        );
      }
      case 'project': return (
        <RemoteGroupFrame
          key={item.group.key} name={item.group.label} noun="Project" computerName={computerName} title={item.group.path}
          color={item.color} depth={0} count={item.group.sessions.length}
          foldable={!searching} {...foldProps(item.group.key)}
        >
          {own(item.group.sessions)}
        </RemoteGroupFrame>
      );
      case 'session': return card(item.session);
      default: return null;
    }
  });
}

/** A room's or project's frame there: this list's own (RailFrames RoomFrame), without the controls that change a room. */
function RemoteGroupFrame({ name, noun, computerName, title, color, depth, count, collapsed, onToggle, foldable, dropProps, children }: {
  name: Room['name'];
  noun: 'Room' | 'Sub-room' | 'Project';
  computerName: string;
  title?: string;
  color: string;
  depth: number;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  foldable: boolean;
  dropProps?: ReturnType<SessionRoomDrop['dropProps']>;
  children: ReactNode;
}) {
  const toggleName = `${collapsed ? 'Expand' : 'Collapse'} ${noun.toLowerCase()} ${name} on ${computerName}`;
  return (
    <div
      className={`${styles.sessionTabRoomGroup}${depth > 0 ? ` ${styles.subRoomGroup}` : ''}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}`}
      style={{ '--room-color': color, ...(depth > 0 ? { '--room-depth': Math.min(depth, 3) } : {}) } as React.CSSProperties}
      title={title ?? name}
      role="group"
      aria-label={`${noun} ${name} on ${computerName}`}
      {...dropProps}
    >
      <div className={styles.roomHeaderRow}>
        {foldable && (
          <button type="button" className={styles.roomCollapseToggle} onClick={onToggle} title={toggleName} aria-label={toggleName} aria-expanded={!collapsed}>
            <FrameCollapseIcon collapsed={collapsed} />
          </button>
        )}
        <span className={styles.sessionTabRoomGroupLabel}>{name}</span>
        {collapsed && <span className={styles.roomCollapsedCount}>{count}</span>}
      </div>
      {!collapsed && children}
    </div>
  );
}
