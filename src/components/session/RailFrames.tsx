/**
 * RailFrames — the session list's frames: CENTRAL, PINNED, ACTIVE NOW, then one per room or project, each with its cards.
 */
import type { Session } from '@/types';
import { useUiStore, type SessionSortMode } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { ancestorsOf, roomPathOf, subtreeSessionIds } from '@/lib/roomTree';
import SessionChipRow from './SessionChipRow';
import { centralsAllQuiet } from '@/lib/centralChips';
import { useSessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { type RecentOrder } from '@/lib/recentSessions';
import BuiltinSeats from './BuiltinSeats';
import EmptySubRoomRow from './EmptySubRoomRow';
import { IS_LITE } from '@/lib/edition';
import ProjectFrameHeader from './ProjectFrameHeader';
import RecentOrderToggle from './RecentOrderToggle';
import FrameRoomViewToggle from './FrameRoomViewToggle';
import RecentPutDownMenu from './RecentPutDownMenu';
import RoomAlertToggle from './RoomAlertToggle';
import RoomAlertLevelPicker from './RoomAlertLevelPicker';
import BuiltinFrame from './BuiltinFrame';
import FrameRoomGroups from './FrameRoomGroups';
import LooseFrame from './LooseFrame';
import { FrameCollapseIcon } from './SessionFrameIcons';
import { MoveRoomDownIcon, MoveRoomUpIcon, RoomDragHandleIcon, SkullIcon } from '@/components/ui/icons';
import RemotePinnedCards, { RemoteBuiltinCard } from './RemoteBuiltinCards';
import styles from '@/styles/modules/DetailPanel.module.css';
import SessionTabCard from './SessionTabCard';
import type { StripItem } from '@/lib/sessionStrip';
import { looseFoldKey, withLooseFrame } from '@/lib/railLoose';
import { switchItemKey, type SwitchItem } from '@/lib/sessionSwitchItems';
import type { RailDrag } from './useRailDrag';

const RECENT_FRAME_KEY = 'builtin:recent';
/** Where a built-in frame's cards are listed again: their room, or in the Projects view their project. */
const alsoListedIn = (mode: SessionSortMode) => `Each is also listed in its own ${mode === 'project' ? 'project' : 'room'}.`;
const recentFrameTitle = (mode: SessionSortMode, order: RecentOrder) =>
  `Active now: the sessions working or waiting for you${order === 'created' ? ', newest created first' : ''}. ${alsoListedIn(mode)}`;
const FINISHED_FRAME_KEY = 'builtin:finished';
const finishedFrameTitle = (mode: SessionSortMode) =>
  `Finished: done, and not opened since. Opening one on any device takes it out. ${alsoListedIn(mode)}`;
const PINNED_FRAME_KEY = 'builtin:pinned';
const pinnedFrameTitle = (mode: SessionSortMode) => `Pinned: every pinned session. Drag a card to reorder. ${alsoListedIn(mode)}`;
const CENTRAL_FRAME_KEY = 'builtin:central';
const CENTRAL_FRAME_TITLE = 'Central: every central session (it reaches other sessions over MCP). Each is also listed in its own room.';
/** A copy card's room line, or none for the "Ungrouped" room a workspace restore files strays under (Dec 22 2026): it says nothing. */
function shownRoomPath<T extends { label: string; parent?: unknown }>(path: T | null): T | null {
  return path && !path.parent && path.label === 'Ungrouped' ? null : path;
}

type ItemOf<T extends StripItem['type']> = Extract<StripItem, { type: T }>;

interface FrameProps {
  searching: boolean;
  isVertical: boolean;
  cards: React.ReactNode;
}

function ProjectFrame({ item: { group, color }, drag, searching, isVertical, cards }: FrameProps & { item: ItemOf<'project'>; drag: RailDrag['projects'] }) {
  const folded = useUiStore((s) => s.collapsedProjects.has(group.key));
  const toggleFold = useUiStore((s) => s.toggleProjectCollapsed);
  // A search opens every frame: a match must not hide in a folded one.
  const collapsed = folded && !searching;
  const projectIdx = drag.ids.indexOf(group.key);
  const projectShift = drag.shifts.get(group.key);
  return (
    <div
      ref={(el) => drag.register(group.key, el)}
      className={`${styles.sessionTabRoomGroup} ${styles.projectGroup}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}${drag.draggingId === group.key ? ` ${styles.roomGroupDragging}` : ''}`}
      style={{
        '--room-color': color,
        '--room-shift': projectShift ? `${projectShift}px` : undefined,
      } as React.CSSProperties}
      title={group.local ? group.path : `${group.host}:${group.path}`}
      role="group"
      aria-label={`Project ${group.label}`}
    >
      <span className={styles.sessionTabRoomGroupLabel}>{group.label}</span>
      <ProjectFrameHeader
        group={group}
        collapsed={collapsed}
        onToggleCollapse={() => toggleFold(group.key)}
        foldable={!searching}
        reorder={searching ? undefined : {
          // Rail only, as for rooms: the drop maths compares Y.
          onDragPointerDown: isVertical ? (e) => drag.onPointerDown(e, group.key) : undefined,
          canMoveUp: projectIdx > 0,
          canMoveDown: projectIdx >= 0 && projectIdx < drag.ids.length - 1,
          onMove: (direction) => drag.move(group.key, direction),
        }}
      />
      {!collapsed && cards}
    </div>
  );
}

function RoomFrame({ item, sessions, dropProps, drag, searching, isVertical, cards }: FrameProps & {
  item: ItemOf<'room'>;
  sessions: Map<string, Session>;
  dropProps: ReturnType<ReturnType<typeof useSessionRoomDrop>['dropProps']>;
  drag: RailDrag['rooms'];
}) {
  const allRooms = useRoomStore((s) => s.rooms);
  const toggleRoomCollapse = useRoomStore((s) => s.toggleCollapse);
  const openRoomKill = useUiStore((s) => s.openRoomKill);
  const collapsed = item.room.collapsed && !searching;
  const isSub = item.sub === true;
  // Live (killable) sessions in this room and its sub-rooms, independent of the
  // room filter — ended cards and dropped ids don't count. The kill icon
  // is hidden when there's nothing to kill.
  const roomLiveCount = [...subtreeSessionIds(allRooms, item.room.id)].reduce((n, id) => {
    const s = sessions.get(id);
    return s && s.status !== 'ended' ? n + 1 : n;
  }, 0);
  const roomVisualIndex = drag.ids.indexOf(item.room.id);
  const isFirstRoom = roomVisualIndex <= 0;
  const isLastRoom = roomVisualIndex === drag.ids.length - 1;
  // How far this frame slides aside while another room is carried
  // past it (the opened slot is the drop indicator — there is no
  // separate caret). Unset outside a drag and for unpassed rooms.
  const roomShift = drag.shifts.get(item.room.id);
  return (
    <div
      ref={(el) => drag.register(item.room.id, el)}
      className={`${styles.sessionTabRoomGroup}${isSub ? ` ${styles.subRoomGroup}` : ''}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}${drag.draggingId === item.room.id ? ` ${styles.roomGroupDragging}` : ''}`}
      style={{
        '--room-color': item.color,
        '--room-shift': roomShift ? `${roomShift}px` : undefined,
        ...(isSub ? { '--room-depth': Math.min(item.depth ?? 1, 3) } : {}),
      } as React.CSSProperties}
      title={item.room.name}
      role="group"
      aria-label={isSub ? `Sub-room ${item.room.name}` : `Room ${item.room.name}`}
      {...dropProps}
    >
      {/* Header controls live in one flex row so the drag handle,
          collapse chevron, ▲▼ reorder buttons and the kill-all
          skull all stay on the SAME line — in the vertical rail
          the group itself is a column, which would otherwise
          stack each icon onto its own row. The session cards
          render as siblings below and keep their column stacking.
          Order is deliberate: grab (drag) → structural (collapse)
          → reorder (▲▼) → room Alert (bell) → destructive (skull) LAST, so the two
          reorder buttons never sit immediately next to the
          one-click "kill all" action.
          The hairline dividers are load-bearing, not decoration:
          collapse and "move down" were previously two near-
          identical down-chevrons two slots apart. The glyphs now
          differ by family (filled triangle vs arrow-with-shaft)
          AND the dividers separate them into clusters, so the
          distinction survives even if one of the two is ever
          restyled back toward the other. */}
      <div className={styles.roomHeaderRow}>
        {/* Rail only. In the top bar the rooms sit side by side,
            but the drop math (computeRoomInsertIndex) compares Y
            only, so a drag there could never land where it was
            released — and the carry preview's vertical slides
            would visibly break the row. ▲▼ still reorder there. */}
        {/* No reordering while a search hides rooms: ▲▼ would hop over
            the hidden ones and renumber only the rooms shown. */}
        {isVertical && !searching && !isSub && (
          <span
            className={styles.roomDragHandle}
            title="Drag to reorder this room"
            aria-hidden="true"
            onPointerDown={(e) => drag.onPointerDown(e, item.room.id)}
          >
            <RoomDragHandleIcon />
          </span>
        )}
        {/* A search draws every frame open, so the fold would only flip the
            hidden stored state (seen once the box is cleared): no fold then. */}
        {!searching && (
        <button
          type="button"
          className={styles.roomCollapseToggle}
          onClick={(e) => {
            e.stopPropagation();
            toggleRoomCollapse(item.room.id);
          }}
          title={collapsed ? `Expand ${item.room.name}` : `Collapse ${item.room.name}`}
          aria-label={collapsed ? `Expand room ${item.room.name}` : `Collapse room ${item.room.name}`}
          aria-expanded={!collapsed}
        >
          <FrameCollapseIcon collapsed={collapsed} />
        </button>
        )}
        {/* In the row, so the rail shows name and controls on one line (Dec 23 2026); the top bar still
            floats it on the frame's border. */}
        <span className={styles.sessionTabRoomGroupLabel}>{item.room.name}</span>
        {/* The rail shows these while the row is hovered or focused, so the name has the row at rest. */}
        <span className={styles.roomHeaderActions}>
        {!searching && !isSub && (
        <>
        <span className={styles.roomHeaderDivider} aria-hidden="true" />
        <button
          type="button"
          className={styles.roomMoveToggle}
          disabled={isFirstRoom}
          onClick={(e) => {
            e.stopPropagation();
            drag.move(item.room.id, -1);
          }}
          title={`Move ${item.room.name} up`}
          aria-label={`Move room ${item.room.name} up`}
        >
          <MoveRoomUpIcon />
        </button>
        <button
          type="button"
          className={styles.roomMoveToggle}
          disabled={isLastRoom}
          onClick={(e) => {
            e.stopPropagation();
            drag.move(item.room.id, 1);
          }}
          title={`Move ${item.room.name} down`}
          aria-label={`Move room ${item.room.name} down`}
        >
          <MoveRoomDownIcon />
        </button>
        </>
        )}
        {roomLiveCount > 0 && (
          <>
          {/* The room's alert level (Full, RoomAlertLevelPicker, Nov 25 2026); Lite keeps the one-shot
              room Alert (roomAlert.ts). Its own cluster, before the skull, which stays last behind its
              own divider. */}
          <span className={styles.roomHeaderDivider} aria-hidden="true" />
          {IS_LITE ? (
            <RoomAlertToggle roomName={item.room.name} sessionIds={item.room.sessionIds} sessions={sessions} />
          ) : (
            <RoomAlertLevelPicker
              roomId={item.room.id}
              roomName={item.room.name}
              sessionIds={item.room.sessionIds}
              sessions={sessions}
            />
          )}
          <span className={styles.roomHeaderDivider} aria-hidden="true" />
          <button
            type="button"
            className={styles.roomKillToggle}
            onClick={(e) => {
              e.stopPropagation();
              openRoomKill(item.room.id);
            }}
            title={`Kill all ${roomLiveCount} session${roomLiveCount === 1 ? '' : 's'} in ${item.room.name}`}
            aria-label={`Kill all ${roomLiveCount} session${roomLiveCount === 1 ? '' : 's'} in room ${item.room.name}`}
          >
            <SkullIcon />
          </button>
          </>
        )}
        </span>
        {collapsed && (
          <span className={styles.roomCollapsedCount}>{item.subtreeCount ?? item.sessions.length}</span>
        )}
      </div>
      {!collapsed && cards}
    </div>
  );
}

interface Props {
  items: readonly StripItem[];
  sessions: Map<string, Session>;
  currentId: string;
  indexOf: ReadonlyMap<string, number>;
  attentionIds: ReadonlySet<string>;
  /** Rooms in list order. */
  /** Active now with other computers' sessions in it, or null for this computer's own. */
  mixedRecent: SwitchItem[] | null;
  recentPutDown: Session[];
  computerFilter: string;
  searching: boolean;
  isVertical: boolean;
  drag: RailDrag;
  onSwitch: (id: string) => void;
}

export default function RailFrames({
  items, sessions, currentId, indexOf, attentionIds, mixedRecent, recentPutDown,
  computerFilter, searching, isVertical, drag, onSwitch,
}: Props) {
  const allRooms = useRoomStore((s) => s.rooms);
  const sessionSortMode = useUiStore((s) => s.sessionSortMode);
  const recentRoomCollapsed = useUiStore((s) => s.recentRoomCollapsed);
  const toggleRecentRoomCollapsed = useUiStore((s) => s.toggleRecentRoomCollapsed);
  const recentRoomOrder = useUiStore((s) => s.recentRoomOrder);
  const finishedRoomCollapsed = useUiStore((s) => s.finishedRoomCollapsed);
  const toggleFinishedRoomCollapsed = useUiStore((s) => s.toggleFinishedRoomCollapsed);
  // Dec 22 2026: each frame's header icon can show its cards as one flat list instead (no room rows).
  const pinnedRoomCollapsed = useUiStore((s) => s.pinnedRoomCollapsed);
  const togglePinnedRoomCollapsed = useUiStore((s) => s.togglePinnedRoomCollapsed);
  const centralRoomCollapsed = useUiStore((s) => s.centralRoomCollapsed);
  const toggleCentralRoomCollapsed = useUiStore((s) => s.toggleCentralRoomCollapsed);
  // A card dragged onto a room's frame or an empty sub-room's row moves there (Dec 15 2026).
  const sessionDrop = useSessionRoomDrop();
  // The built-in frames (CENTRAL, PINNED, ACTIVE NOW, FINISHED) list second copies of cards that are
  // also in their own rooms (see BuiltinFrame).
  // ACTIVE NOW's copies also carry Put down (Nov 23 2026, recentPutDown.ts): out of ACTIVE NOW for the rest of today.
  // Dec 16 2026: a built-in frame's copy (ACTIVE NOW, PINNED) says which room, and parent room, the session sits in.
  // Under a room group (Dec 19 2026) the card leaves the path out: the group row says it.
  const copyCards = (list: Session[], { putDown = false, canDrag = true, showPath = true } = {}) =>
    list.map((s) => (
      <SessionTabCard
        key={s.sessionId}
        session={s}
        isCurrent={s.sessionId === currentId}
        roomPath={showPath ? shownRoomPath(roomPathOf(allRooms, s.sessionId)) : null}
        isCopy
        canPutDown={putDown}
        canDrag={canDrag}
        onSwitch={onSwitch}
        index={indexOf.get(s.sessionId) ?? 0}
        needsAttention={s.sessionId !== currentId && attentionIds.has(s.sessionId)}
      />
    ));

  // PINNED's cards, each in a slot the drag lifts and slides (the carry preview, as for rooms).
  const pinnedCards = (list: Session[]) =>
    list.map((s) => {
      const shift = drag.pinned.shifts.get(s.sessionId);
      return (
        <div
          key={s.sessionId}
          ref={(el) => drag.pinned.register(s.sessionId, el)}
          data-pinned-slot={s.sessionId}
          className={`${styles.pinnedCardSlot}${drag.pinned.draggingId === s.sessionId ? ` ${styles.pinnedCardDragging}` : ''}`}
          style={shift ? ({ '--pin-shift': `${shift}px` } as React.CSSProperties) : undefined}
          onPointerDown={drag.pinned.on ? (e) => drag.pinned.press(e, s.sessionId) : undefined}
        >
          {/* A native drag would cancel the pointer drag that reorders these. */}
          {copyCards([s], { canDrag: !drag.pinned.on, showPath: !drag.pinned.groups })}
        </div>
      );
    });

  /** A session's card in its own room or project. */
  const ownCard = (s: Session) => (
    <SessionTabCard
      key={s.sessionId}
      session={s}
      isCurrent={s.sessionId === currentId}
      onSwitch={onSwitch}
      index={indexOf.get(s.sessionId) ?? 0}
      needsAttention={s.sessionId !== currentId && attentionIds.has(s.sessionId)}
    />
  );

  const centralFrame = (item: ItemOf<'central'>) => (
    <BuiltinFrame
      key={CENTRAL_FRAME_KEY}
      label="Central"
      title={CENTRAL_FRAME_TITLE}
      className={styles.centralRoomGroup}
      collapsed={centralRoomCollapsed}
      onToggleCollapse={toggleCentralRoomCollapsed}
      count={item.sessions.length}
      headerControl={<BuiltinSeats onOpen={onSwitch} />}
    >
      {item.sessions.length === 0 && <p className={styles.centralEmpty}>No central yet. + starts a Global.</p>}
      {/* Dec 22 2026: no room line on a central's card; all quiet in the rail, one row of chips. */}
      {isVertical && centralsAllQuiet(item.sessions, { currentId, attentionIds })
        ? <SessionChipRow sessions={item.sessions} onSwitch={onSwitch} />
        : copyCards(item.sessions, { showPath: false })}
    </BuiltinFrame>
  );

  const pinnedFrame = (item: ItemOf<'pinned'>) => (
    <BuiltinFrame
      key={PINNED_FRAME_KEY}
      label="Pinned"
      title={pinnedFrameTitle(sessionSortMode)}
      className={styles.pinnedRoomGroup}
      collapsed={pinnedRoomCollapsed}
      onToggleCollapse={togglePinnedRoomCollapsed}
      count={item.sessions.length}
      headerControl={isVertical ? <FrameRoomViewToggle /> : undefined}
    >
      {drag.pinned.groups
        ? <FrameRoomGroups frame="Pinned" foldKey="pinned" groups={drag.pinned.groups} searching={searching} cards={pinnedCards} />
        : pinnedCards(item.sessions)}
      {computerFilter === 'all' && <RemotePinnedCards />}
    </BuiltinFrame>
  );

  const recentFrame = (item: ItemOf<'recent'>) => {
    const count = mixedRecent?.length ?? item.sessions.length;
    // In the rail each card's room is right below, so only the top bar's copies name it.
    const cards = (list: Session[]) => copyCards(list, { putDown: true, showPath: !isVertical });
    return (
      <BuiltinFrame
        key={RECENT_FRAME_KEY}
        label="Active now"
        title={recentFrameTitle(sessionSortMode, recentRoomOrder)}
        className={styles.recentRoomGroup}
        collapsed={recentRoomCollapsed}
        onToggleCollapse={toggleRecentRoomCollapsed}
        count={count}
        headerControl={(count > 1 || recentPutDown.length > 0) ? (
          <>
            {/* Order only means something with two cards or more (Dec 18 2026). */}
            {count > 1 && <RecentOrderToggle />}
            <RecentPutDownMenu sessions={recentPutDown} />
          </>
        ) : undefined}
      >
        {mixedRecent ? mixedRecent.map((entry) => entry.kind === 'local'
          ? cards([entry.session])[0]
          : <RemoteBuiltinCard key={switchItemKey(entry)} kind="recent"
              computerId={entry.computerId} computerName={entry.computerName} summary={entry.session} />)
          : cards(item.sessions)}
      </BuiltinFrame>
    );
  };

  const finishedFrame = (item: ItemOf<'finished'>) => (
    <BuiltinFrame
      key={FINISHED_FRAME_KEY}
      label="Finished"
      title={finishedFrameTitle(sessionSortMode)}
      className={styles.finishedRoomGroup}
      collapsed={finishedRoomCollapsed}
      onToggleCollapse={toggleFinishedRoomCollapsed}
      count={item.sessions.length}
    >
      {copyCards(item.sessions, { showPath: !isVertical })}
    </BuiltinFrame>
  );

  const roomFrame = (item: ItemOf<'room'>) => {
    // A sub-room's frame (Dec 14 2026) folds away with any room above it (any depth, Dec 17 2026).
    const isSub = item.sub === true;
    if (isSub && !searching && ancestorsOf(allRooms, item.room).some((r) => r.collapsed)) return null;
    if (isSub && (item.subtreeCount ?? item.sessions.length) === 0) {
      return (
        <EmptySubRoomRow
          key={item.room.id}
          room={item.room}
          color={item.color}
          depth={item.depth}
          onAdd={() => sessionDrop.moveTo(currentId, item.room.id)}
          dropProps={sessionDrop.dropProps(item.room.id)}
        />
      );
    }
    return (
      <RoomFrame
        key={item.room.id}
        item={item}
        sessions={sessions}
        dropProps={sessionDrop.dropProps(item.room.id)}
        drag={drag.rooms}
        searching={searching}
        isVertical={isVertical}
        cards={item.sessions.map(ownCard)}
      />
    );
  };

  return (
    <>
      {(isVertical ? withLooseFrame(items, sessionSortMode) : items).map((item) => {
        switch (item.type) {
          case 'central': return centralFrame(item);
          case 'pinned': return pinnedFrame(item);
          case 'recent': return recentFrame(item);
          case 'finished': return finishedFrame(item);
          case 'room': return roomFrame(item);
          case 'project': return (
            <ProjectFrame
              key={item.group.key}
              item={item}
              drag={drag.projects}
              searching={searching}
              isVertical={isVertical}
              cards={item.group.sessions.map(ownCard)}
            />
          );
          case 'loose': return (
            <LooseFrame key="loose" label={item.label} count={item.sessions.length} foldKey={looseFoldKey(sessionSortMode)} searching={searching}>
              {item.sessions.map(ownCard)}
            </LooseFrame>
          );
          default: return ownCard(item.session);
        }
      })}
    </>
  );
}
