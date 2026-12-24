/**
 * RailFrames — the session list's frames: CENTRAL, PINNED, RECENT, then one per room or project, each with its cards.
 */
import { useMemo } from 'react';
import type { Room, Session } from '@/types';
import { useUiStore, type SessionSortMode } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { ancestorsOf, roomPathOf, subtreeSessionIds } from '@/lib/roomTree';
import SessionChipRow from './SessionChipRow';
import { centralsAllQuiet, splitQuiet } from '@/lib/centralChips';
import { foldGroups, groupByRoom, type FrameCardGroup } from '@/lib/builtinFrameGroups';
import { useQueueStore } from '@/stores/queueStore';
import { useSessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { RECENT_EXPANDED_LIMIT, RECENT_LIMIT, type RecentOrder } from '@/lib/recentSessions';
import BuiltinSeats from './BuiltinSeats';
import EmptySubRoomRow from './EmptySubRoomRow';
import { IS_LITE } from '@/lib/edition';
import ProjectFrameHeader from './ProjectFrameHeader';
import RecentLimitToggle from './RecentLimitToggle';
import RecentOrderToggle from './RecentOrderToggle';
import FrameRoomViewToggle from './FrameRoomViewToggle';
import RecentPutDownMenu from './RecentPutDownMenu';
import RoomAlertToggle from './RoomAlertToggle';
import RoomAlertLevelPicker from './RoomAlertLevelPicker';
import BuiltinFrame from './BuiltinFrame';
import { FrameCollapseIcon } from './SessionFrameIcons';
import { MoveRoomDownIcon, MoveRoomUpIcon, RoomDragHandleIcon, SkullIcon } from '@/components/ui/icons';
import RemoteBuiltinCards, { RemoteBuiltinCard } from './RemoteBuiltinCards';
import styles from '@/styles/modules/DetailPanel.module.css';
import SessionTabCard from './SessionTabCard';
import type { StripItem } from '@/lib/sessionStrip';
import { switchItemKey, type SwitchItem } from '@/lib/sessionSwitchItems';
import type { RailDrag } from './useRailDrag';

const RECENT_FRAME_KEY = 'builtin:recent';
/** Where a built-in frame's cards are listed again: their room, or in the Projects view their project. */
const alsoListedIn = (mode: SessionSortMode) => `Each is also listed in its own ${mode === 'project' ? 'project' : 'room'}.`;
const recentFrameTitle = (mode: SessionSortMode, expanded: boolean, order: RecentOrder = 'active') =>
  `Recent: the ${expanded ? RECENT_EXPANDED_LIMIT : RECENT_LIMIT} most recently active sessions${order === 'created' ? ', newest created first' : ''}. ${alsoListedIn(mode)}`;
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
  roomsListed: Room[];
  /** RECENT with other computers' sessions in it, or null for this computer's own. */
  mixedRecent: SwitchItem[] | null;
  recentHasMore: boolean;
  recentPutDown: Session[];
  computerFilter: string;
  searching: boolean;
  isVertical: boolean;
  drag: RailDrag;
  onSwitch: (id: string) => void;
}

export default function RailFrames({
  items, sessions, currentId, indexOf, attentionIds, roomsListed, mixedRecent, recentHasMore, recentPutDown,
  computerFilter, searching, isVertical, drag, onSwitch,
}: Props) {
  const allRooms = useRoomStore((s) => s.rooms);
  const cardDisplayMode = useUiStore((s) => s.cardDisplayMode);
  const isCompact = cardDisplayMode !== 'detailed';
  const sessionSortMode = useUiStore((s) => s.sessionSortMode);
  const recentRoomCollapsed = useUiStore((s) => s.recentRoomCollapsed);
  const toggleRecentRoomCollapsed = useUiStore((s) => s.toggleRecentRoomCollapsed);
  const recentRoomExpanded = useUiStore((s) => s.recentRoomExpanded);
  const recentRoomOrder = useUiStore((s) => s.recentRoomOrder);
  // Dec 22 2026: each frame's header icon can show its cards as one flat list instead (no room rows).
  const recentRoomFlat = useUiStore((s) => s.recentRoomFlat);
  const pinnedRoomCollapsed = useUiStore((s) => s.pinnedRoomCollapsed);
  const togglePinnedRoomCollapsed = useUiStore((s) => s.togglePinnedRoomCollapsed);
  const centralRoomCollapsed = useUiStore((s) => s.centralRoomCollapsed);
  const toggleCentralRoomCollapsed = useUiStore((s) => s.toggleCentralRoomCollapsed);
  const frameGroupFolds = useUiStore((s) => s.frameGroupFolds);
  const toggleFrameGroupFold = useUiStore((s) => s.toggleFrameGroupFold);
  // A card dragged onto a room's frame or an empty sub-room's row moves there (Dec 15 2026).
  const sessionDrop = useSessionRoomDrop();
  // Chips mode (Dec 23 2026), left rail only: a frame's quiet sessions sit after its cards as one row of chips.
  const queues = useQueueStore((s) => s.queues);
  const queuedIds = useMemo(
    () => new Set([...queues].flatMap(([id, items]) => (items.length > 0 ? [id] : []))),
    [queues],
  );
  const chipsOn = isVertical && cardDisplayMode === 'chips';
  const withChips = (list: Session[], cards: (list: Session[]) => React.ReactNode, testId = 'session-chip-row') => {
    if (!chipsOn) return cards(list);
    const split = splitQuiet(list, { currentId, attentionIds, queuedIds });
    return (
      <>
        {split.cards.length > 0 && cards(split.cards)}
        {split.chips.length > 0 && <SessionChipRow sessions={split.chips} onSwitch={onSwitch} actions testId={testId} />}
      </>
    );
  };

  // The built-in frames (CENTRAL, PINNED, RECENT) list second copies of cards that are
  // also in their own rooms (see BuiltinFrame).
  // RECENT's copies also carry Put down (Nov 23 2026, recentPutDown.ts): out of RECENT for the rest of today.
  // Dec 16 2026: a built-in frame's copy (RECENT, PINNED) says which room, and parent room, the session sits in.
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
        isCompact={isCompact}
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

  /** A built-in frame's cards under their room rows (Dec 19 2026, left rail only). */
  // Each room / sub-room row folds (Dec 19 2026), per frame, apart from the room's own frame. A search opens them all.
  const roomGroupRows = (frame: string, groups: FrameCardGroup<Session, Room>[], cards: (list: Session[]) => React.ReactNode) =>
    foldGroups(groups, (key) => !searching && frameGroupFolds.has(`${frame.toLowerCase()}:${key}`)).map((g) => (
      <div
        key={g.key}
        className={styles.frameRoomGroup}
        style={{ '--room-depth': g.depth, ...(g.color ? { '--room-color': g.color } : {}) } as React.CSSProperties}
        role="group"
        aria-label={`${frame}: ${g.label}`}
      >
        <button
          type="button"
          className={styles.frameRoomLabel}
          title={g.folded ? `Show ${g.label}` : `Fold ${g.label}`}
          aria-expanded={!g.folded}
          onClick={() => toggleFrameGroupFold(`${frame.toLowerCase()}:${g.key}`)}
        >
          <FrameCollapseIcon collapsed={g.folded} />
          <span className={g.room ? styles.sessionTabRoomDot : styles.frameRoomDotHollow} aria-hidden="true" />
          <span className={styles.frameRoomName}>{g.label}</span>
          {g.folded && <span className={styles.frameRoomCount}>{g.total}</span>}
        </button>
        {!g.folded && cards(g.sessions)}
      </div>
    ));

  /** A session's card in its own room or project. */
  const ownCard = (s: Session) => (
    <SessionTabCard
      key={s.sessionId}
      session={s}
      isCurrent={s.sessionId === currentId}
      onSwitch={onSwitch}
      isCompact={isCompact}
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
      headerControl={isVertical ? <FrameRoomViewToggle frame="pinned" /> : undefined}
    >
      {drag.pinned.groups
        ? roomGroupRows('Pinned', drag.pinned.groups, (list) => withChips(list, pinnedCards))
        : withChips(item.sessions, pinnedCards)}
      {computerFilter === 'all' && <RemoteBuiltinCards kind="pinned" vertical={isVertical} />}
    </BuiltinFrame>
  );

  const recentFrame = (item: ItemOf<'recent'>) => {
    const mixed = mixedRecent?.slice(0, recentRoomExpanded ? RECENT_EXPANDED_LIMIT : RECENT_LIMIT);
    const count = mixed?.length ?? item.sessions.length;
    // Only the rail's local-only list is grouped by room; a list mixed with other computers is flat already.
    const canGroupRecent = isVertical && !mixed && item.sessions.length > 0;
    return (
      <BuiltinFrame
        key={RECENT_FRAME_KEY}
        label="Recent"
        title={recentFrameTitle(sessionSortMode, recentRoomExpanded && recentHasMore, recentRoomOrder)}
        className={styles.recentRoomGroup}
        collapsed={recentRoomCollapsed}
        onToggleCollapse={toggleRecentRoomCollapsed}
        count={count}
        headerControl={(count > 1 || recentHasMore || recentPutDown.length > 0 || canGroupRecent) ? (
          <>
            {canGroupRecent && <FrameRoomViewToggle frame="recent" />}
            {/* Order only means something with two cards or more (Dec 18 2026). */}
            {count > 1 && <RecentOrderToggle />}
            {recentHasMore && <RecentLimitToggle />}
            <RecentPutDownMenu sessions={recentPutDown} />
          </>
        ) : undefined}
      >
        {mixed ? mixed.map((entry) => entry.kind === 'local'
          ? copyCards([entry.session], { putDown: true })[0]
          : <RemoteBuiltinCard key={switchItemKey(entry)} kind="recent" vertical={isVertical}
              card={{ computerId: entry.computerId, computerName: entry.computerName, sessionId: entry.session.id,
                title: entry.session.title, status: entry.session.status }} />)
          : canGroupRecent && !recentRoomFlat
            ? roomGroupRows('Recent', groupByRoom(item.sessions, roomsListed, 'first'),
                (list) => withChips(list, (l) => copyCards(l, { putDown: true, showPath: false })))
            : withChips(item.sessions, (l) => copyCards(l, { putDown: true }))}
        {computerFilter === 'all' && recentRoomOrder === 'created' && <RemoteBuiltinCards kind="recent" vertical={isVertical} />}
      </BuiltinFrame>
    );
  };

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
        cards={withChips(item.sessions, (list) => list.map(ownCard))}
      />
    );
  };

  return (
    <>
      {items.map((item) => {
        switch (item.type) {
          case 'central': return centralFrame(item);
          case 'pinned': return pinnedFrame(item);
          case 'recent': return recentFrame(item);
          case 'room': return roomFrame(item);
          case 'project': return (
            <ProjectFrame
              key={item.group.key}
              item={item}
              drag={drag.projects}
              searching={searching}
              isVertical={isVertical}
              cards={withChips(item.group.sessions, (list) => list.map(ownCard))}
            />
          );
          default: return ownCard(item.session);
        }
      })}
    </>
  );
}
