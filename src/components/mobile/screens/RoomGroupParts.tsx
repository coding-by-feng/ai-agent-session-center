/**
 * RoomGroupParts — a room group on the phone's Sessions list (AASC-55):
 *
 *   ≡  ▾ ■ MOBILE · 3                                  ⋯
 *
 *  - ≡ hold and drag to reorder rooms (the desktop strip's useRoomDragReorder,
 *    hold-first on touch); the order is the Mac's `listOrder`, shown on every device
 *  - the name folds and unfolds the room on this phone only
 *  - ⋯ opens the room's sheet: Move up / Move down (the one-handed reorder),
 *    Rename, Colour, Alert level (Dec 15 2026), Delete, and Kill all sessions (after a confirm)
 *
 * Every change goes through `requestRoomChange`: applied on the device that owns
 * the rooms, asked of the Mac anywhere else. Kill-room stops only the sessions
 * shared with this phone (lib/chat/phoneRoomKill.ts).
 *
 * A project group (By project, Nov 4 2026) wears the same header with its ＋ in
 * the ⋯'s place: ≡ ▾ ■ AGENT-MANAGER · 5  ＋. A project isn't a Mac record, so its
 * fold and order stay on this phone and nothing goes through `requestRoomChange`.
 */
import { useCallback, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { ConfirmSheet, ListRow, ListSection, Sheet } from '../kit';
import { EllipsisIcon, SuccessIcon } from '../kit/kitIcons';
import { PlusIcon } from '../phoneIcons';
import { DeleteRoomConfirm, NewSubRoomSheet, RoomEditSheet } from '../RoomSheets';
import { CentralStartButton } from './CentralStartSheet';
import { RoomAlertLevelSheet } from './info/AlertLevelSheets';
import { ALERT_LEVEL_LABEL } from '@/lib/attention';
import { showToast } from '@/components/ui/ToastContainer';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { roomsInListOrder, stepRoom } from '@/lib/roomOrder';
import { ancestorsOf, parentRoomOf, roomsInTreeOrder, subtreeRoomIds, subtreeSessionIds } from '@/lib/roomTree';
import { requestRoomChange, useIsRoomWriter } from '@/lib/roomSync';
import { reorderOpFor } from '@/lib/chat/roomsListModel';
import { killSharedRoomSessions, roomKillSummary, sharedRoomTargets } from '@/lib/chat/phoneRoomKill';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { PutDownIcon } from '@/components/session/PutDownIcon';
import type { RoomOp, Session } from '@/types';
import styles from '@/styles/modules/mobile/SessionRooms.module.css';

const FIT = ['fit'] as const;
const KILL_NAME_CAP = 8;

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={styles.chevron} data-open={open ? '' : undefined}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={styles.recentIcon}>
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
    </svg>
  );
}

/** A star: what a central's card shows (CentralBadge's ★), at header scale. */
function StarGlyph() {
  return (
    <svg viewBox="0 0 12 12" width="14" height="14" fill="currentColor" aria-hidden="true" className={styles.recentIcon}>
      <path d="M6 .8l1.55 3.3 3.6.42-2.66 2.47.7 3.56L6 8.77l-3.19 1.78.7-3.56L.85 4.52l3.6-.42Z" />
    </svg>
  );
}

/** A filled pin: what a pinned card shows (PinIcon), at header scale. */
function PinGlyph() {
  return (
    <svg viewBox="0 0 12 12" width="14" height="14" fill="currentColor" aria-hidden="true" className={styles.recentIcon}>
      <path d="M6 1.2c-1.6 0-2.8 1.2-2.8 2.7 0 1.2.8 2.2 1.8 2.6L6 10.8l1-4.3c1-.4 1.8-1.4 1.8-2.6 0-1.5-1.2-2.7-2.8-2.7Z" />
    </svg>
  );
}

/** Even lines, or lines set in under their rooms: the desktop's FrameRoomViewIcon, at header scale. */
function RowsIcon({ grouped }: { grouped: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d={grouped ? 'M4 5h16M9 12h11M9 19h11' : 'M4 6h16M4 12h16M4 18h16'} />
    </svg>
  );
}

function GripIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" />
      <circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" />
      <circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------

export interface RoomGroupHeaderProps {
  room: Room;
  title: string;
  count: number;
  color?: string;
  collapsed: boolean;
  /** Left out during a search (nothing folds then). */
  onToggle?: (roomId: string) => void;
  onMenu: (roomId: string) => void;
  /** Starts the room's reorder drag (useRoomDragReorder's onPointerDown). Left out for a sub-room (Dec 14 2026),
   *  which follows its parent: no ≡, its place kept so the chevrons line up. */
  onGripDown?: (e: PointerEvent, roomId: string) => void;
}

/** ≡ ▾ ■ NAME · N, then the header's one action: what a room and a project share. */
function DraggableGroupHeader({ gripTestId, title, count, color, collapsed, onToggle, onGripDown, children }: {
  gripTestId: string;
  title: string;
  count: number;
  color?: string;
  collapsed: boolean;
  /** Left out during a search, which opens every group: the name alone, with nothing to fold. */
  onToggle?: () => void;
  onGripDown?: (e: PointerEvent) => void;
  children?: ReactNode;
}) {
  const label = (
    <>
      {onToggle && <ChevronIcon open={!collapsed} />}
      {color && <span className={styles.swatch} style={{ '--swatch': color } as CSSProperties} aria-hidden="true" />}
      <span className={styles.titleText}>{title} · {count}</span>
    </>
  );
  return (
    <div className={styles.header}>
      {/* Not a button: the drag hook ignores presses on buttons. A room's keyboard
          and one-handed path is Move up / Move down in its ⋯ sheet. */}
      {onGripDown === undefined ? <span className={styles.roomGrip} aria-hidden="true" /> : <span
        className={styles.roomGrip}
        aria-hidden="true"
        data-testid={gripTestId}
        onPointerDown={onGripDown}
        // The list's pull-to-refresh listens to touch events: a group carried down
        // from the top must not also pull the list (and shift every measured box).
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <GripIcon />
      </span>}
      <h2 className={styles.title}>
        {onToggle ? (
          <button
            type="button"
            className={styles.toggle}
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={`${title}, ${count} ${count === 1 ? 'session' : 'sessions'}, ${collapsed ? 'folded' : 'open'}`}
          >
            {label}
          </button>
        ) : <span className={styles.toggle}>{label}</span>}
      </h2>
      {children}
    </div>
  );
}

export function RoomGroupHeader({ room, title, count, color, collapsed, onToggle, onMenu, onGripDown }: RoomGroupHeaderProps) {
  return (
    <DraggableGroupHeader
      gripTestId={`room-grip-${room.id}`}
      title={title}
      count={count}
      color={color}
      collapsed={collapsed}
      onToggle={onToggle && (() => onToggle(room.id))}
      onGripDown={onGripDown ? (e) => onGripDown(e, room.id) : undefined}
    >
      <button
        type="button"
        className={styles.menuButton}
        onClick={() => onMenu(room.id)}
        aria-label={`Actions for the room ${title}`}
        aria-haspopup="dialog"
      >
        <EllipsisIcon />
      </button>
    </DraggableGroupHeader>
  );
}

export interface ProjectGroupHeaderProps {
  projectKey: string;
  title: string;
  count: number;
  color?: string;
  collapsed: boolean;
  /** Left out during a search (nothing folds then). */
  onToggle?: (projectKey: string) => void;
  /** Starts the project's reorder drag (useRoomDragReorder's onPointerDown). */
  onGripDown: (e: PointerEvent, projectKey: string) => void;
  /** A new session in this folder; left out for a project on another machine. */
  onNew?: () => void;
}

export function ProjectGroupHeader({ projectKey, title, count, color, collapsed, onToggle, onGripDown, onNew }: ProjectGroupHeaderProps) {
  return (
    <DraggableGroupHeader
      gripTestId={`project-grip-${projectKey}`}
      title={title}
      count={count}
      color={color}
      collapsed={collapsed}
      onToggle={onToggle && (() => onToggle(projectKey))}
      onGripDown={(e) => onGripDown(e, projectKey)}
    >
      {onNew && (
        <button type="button" className={styles.menuButton} onClick={onNew} aria-label={`New session in ${title}`} aria-haspopup="dialog">
          <PlusIcon />
        </button>
      )}
    </DraggableGroupHeader>
  );
}

/**
 * The built-in Active now group's header (By room, Oct 20 2026): the desktop rail's
 * ACTIVE NOW frame. It folds like a room but is not one, so no ≡ and no ⋯; its clock
 * sits where ≡ sits, so its chevron lines up with the rooms' chevrons.
 *
 * Put back (Nov 24 2026, the desktop's ACTIVE NOW put-down on the phone): while any
 * session is put down today, an eye-off + N chip opens a sheet that puts each back,
 * or all. The put-down list is this device's own (recentPutDownStore).
 */
export function RecentGroupHeader({ count, collapsed, onToggle, order, putDown = [] }: {
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  /** Dec 19 2026 (plan D7): Active (last work first) or Created (newest first), the desktop's ACTIVE NOW switch. */
  order?: { value: 'active' | 'created'; onToggle: () => void };
  /** The sessions put down from Active now today, newest put down last. */
  putDown?: readonly Session[];
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const putBack = useRecentPutDownStore((st) => st.putBackSession);
  const putBackAll = useRecentPutDownStore((st) => st.putBackAll);
  const downCount = putDown.length;
  const chipName = `${downCount} put down from Active now today`;
  // Closes on the last put-back, so the sheet never stays open over nothing.
  const back = (id: string) => {
    putBack(id);
    if (downCount <= 1) setSheetOpen(false);
  };
  return (
    <>
      <BuiltinGroupHeader
        title="Active now"
        icon={<ClockIcon />}
        count={count}
        collapsed={collapsed}
        onToggle={onToggle}
        describe="working or waiting for you"
      >
        {downCount > 0 && (
          <button
            type="button"
            className={styles.putDownChip}
            onClick={() => setSheetOpen(true)}
            aria-label={chipName}
            aria-haspopup="dialog"
          >
            <PutDownIcon size={16} />
            <span>{downCount}</span>
          </button>
        )}
        {order && !collapsed && (
          <button
            type="button"
            className={styles.orderChip}
            onClick={order.onToggle}
            aria-label={order.value === 'created' ? 'Active now: newest created first. Sort by last work' : 'Active now: last work first. Sort by newest created'}
          >
            {order.value === 'created' ? 'Created' : 'Active'}
          </button>
        )}
      </BuiltinGroupHeader>
      <Sheet open={sheetOpen && downCount > 0} onClose={() => setSheetOpen(false)} title="Put back in Active now" detents={FIT} testId="recent-put-back-sheet">
        <ListSection label="Put down today" footer="Put-down sessions stay in their rooms and come back at midnight.">
          {putDown.map((s) => (
            <ListRow key={s.sessionId} title={sessionDisplayTitle(s)} value="Put back" ariaLabel={`Put ${sessionDisplayTitle(s)} back in Active now`} onClick={() => back(s.sessionId)} />
          ))}
        </ListSection>
        {downCount > 1 && (
          <ListSection label="All">
            <ListRow title="Put all back" onClick={() => { putBackAll(); setSheetOpen(false); }} />
          </ListSection>
        )}
      </Sheet>
    </>
  );
}

/** The built-in Pinned group's header (By room, Oct 22 2026): the desktop rail's PINNED frame, the same way, with its
 *  switch between one list and rooms (Dec 29 2026). */
export function PinnedGroupHeader({ count, collapsed, onToggle, flat, onToggleFlat }: {
  count: number; collapsed: boolean; onToggle: () => void; flat: boolean; onToggleFlat: () => void;
}) {
  return (
    <BuiltinGroupHeader title="Pinned" icon={<PinGlyph />} count={count} collapsed={collapsed} onToggle={onToggle} describe="pinned">
      {!collapsed && (
        <button type="button" className={styles.menuButton} onClick={onToggleFlat} aria-label="Pinned: group by room" aria-pressed={!flat}>
          <RowsIcon grouped={!flat} />
        </button>
      )}
    </BuiltinGroupHeader>
  );
}

/** The built-in Finished group's header (By room, Jan 2 2027): the desktop rail's FINISHED frame, the same way. */
export function FinishedGroupHeader({ count, collapsed, onToggle }: { count: number; collapsed: boolean; onToggle: () => void }) {
  return (
    <BuiltinGroupHeader title="Finished" icon={<SuccessIcon />} count={count} collapsed={collapsed} onToggle={onToggle} describe="finished and not opened since" />
  );
}

/** The built-in Central group's header (By room, Oct 27 2026): the desktop rail's CENTRAL frame, the same way. */
export function CentralGroupHeader({ count, collapsed, onToggle }: { count: number; collapsed: boolean; onToggle: () => void }) {
  return (
    <BuiltinGroupHeader title="Central" icon={<StarGlyph />} count={count} collapsed={collapsed} onToggle={onToggle} describe="central">
      <CentralStartButton />
    </BuiltinGroupHeader>
  );
}

/** The sessions in no room (By project: no project; Dec 29 2026): it folds as a room does, with nothing to change. */
export function LooseGroupHeader({ title, count, collapsed, onToggle }: { title: string; count: number; collapsed: boolean; onToggle?: () => void }) {
  return <DraggableGroupHeader gripTestId="" title={title} count={count} collapsed={collapsed} onToggle={onToggle} />;
}

/** One room's row inside Pinned grouped by room: it folds that room there only. */
export function PinnedRoomRow({ label, color, count, depth, folded, onToggle }: {
  label: string; color: string | null; count: number; depth: number; folded: boolean; onToggle: () => void;
}) {
  return (
    <li className={styles.pinnedRoom} style={{ '--room-depth': depth } as CSSProperties}>
      <button type="button" className={styles.toggle} onClick={onToggle} aria-expanded={!folded} aria-label={`${label} in Pinned, ${count} ${count === 1 ? 'session' : 'sessions'}, ${folded ? 'folded' : 'open'}`}>
        <ChevronIcon open={!folded} />
        {color && <span className={styles.swatch} style={{ '--swatch': color } as CSSProperties} aria-hidden="true" />}
        <span className={styles.titleText}>{label}{folded ? ` · ${count}` : ''}</span>
      </button>
    </li>
  );
}

function BuiltinGroupHeader({ title, icon, count, collapsed, onToggle, describe, children }: {
  title: string;
  icon: ReactNode;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  /** What its sessions have in common, for the spoken name ("pinned"). */
  describe: string;
  /** A control at the header's right end (Active now's order). */
  children?: ReactNode;
}) {
  return (
    <div className={styles.header}>
      {/* The group's icon sits where a room's ≡ sits (Nov 28 2026; that column was empty and the header looked indented),
          inside the toggle, so the whole row folds. */}
      <h2 className={styles.title}>
        <button
          type="button"
          className={`${styles.toggle} ${styles.builtinToggle}`}
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={`${title}, ${count} ${count === 1 ? 'session' : 'sessions'} ${describe}, also in their rooms, ${collapsed ? 'folded' : 'open'}`}
        >
          <span className={styles.builtinIcon}>{icon}</span>
          <ChevronIcon open={!collapsed} />
          <span className={styles.titleText}>{title} · {count}</span>
        </button>
      </h2>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The room's sheets
// ---------------------------------------------------------------------------

export interface RoomGroupSheetsProps {
  /** The room whose ⋯ was tapped; null = closed. */
  menuRoomId: string | null;
  onCloseMenu: () => void;
  /** The room groups on screen, in order: what Move up / Move down step through. */
  visibleRoomIds: readonly string[];
  /** A remote device (not the Mac itself): kill-room stops only shared sessions, and says so. */
  remote: boolean;
}

/** The room and its sub-rooms' sessions, as one room-shaped value (Dec 14 2026). */
const subtreeOf = (rooms: readonly Room[], roomId: string): Pick<Room, 'sessionIds'> => ({ sessionIds: [...subtreeSessionIds(rooms, roomId)] });

/** Ask for a room change and toast the outcome. */
async function changeRooms(op: RoomOp, isWriter: boolean, done: string): Promise<boolean> {
  const outcome = await requestRoomChange(op, isWriter);
  showToast(outcome.ok ? done : outcome.message, outcome.ok ? 'info' : 'error');
  return outcome.ok;
}

export function RoomGroupSheets({ menuRoomId, onCloseMenu, visibleRoomIds, remote }: RoomGroupSheetsProps) {
  const rooms = useRoomStore((s) => s.rooms);
  const sessions = useSessionStore((s) => s.sessions);
  const isWriter = useIsRoomWriter();
  // Rooms by id, read from the store when used: membership can change (rooms
  // sync from the Mac) between the menu, the confirm and the kill.
  const menuRoom = rooms.find((r) => r.id === menuRoomId) ?? null;
  const [killId, setKillId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; mode: 'rename' | 'color' } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Sub-rooms (Dec 14 2026): the room a new sub-room goes in, and the room being put inside another.
  const [subParentId, setSubParentId] = useState<string | null>(null);
  const [nestingId, setNestingId] = useState<string | null>(null);
  // The room's alert level (Dec 15 2026): the desktop room frame's RoomAlertLevelPicker.
  const [levelId, setLevelId] = useState<string | null>(null);
  const endLevel = useCallback(() => setLevelId(null), []);
  const subParent = rooms.find((r) => r.id === subParentId) ?? null;
  const nesting = rooms.find((r) => r.id === nestingId) ?? null;
  const endSubRoom = useCallback(() => setSubParentId(null), []);
  const endNesting = useCallback(() => setNestingId(null), []);
  const killRoom = rooms.find((r) => r.id === killId) ?? null;
  const deleting = rooms.find((r) => r.id === deletingId) ?? null;
  const [killing, setKilling] = useState(false);
  const killingRef = useRef(false);

  const cancelKill = useCallback(() => { if (!killingRef.current) setKillId(null); }, []);
  const closeEdit = useCallback(() => setEditing(null), []);
  const endDelete = useCallback(() => setDeletingId(null), []);

  const step = async (room: Room, dir: -1 | 1) => {
    onCloseMenu();
    const next = stepRoom(visibleRoomIds, room.id, dir);
    const op = next ? reorderOpFor(useRoomStore.getState().rooms, next) : null;
    if (op) await changeRooms(op, isWriter, `Moved “${room.name}” ${dir < 0 ? 'up' : 'down'}`);
  };

  const runKill = async () => {
    const room = useRoomStore.getState().rooms.find((r) => r.id === killId);
    if (killingRef.current) return;
    const targets = room ? sharedRoomTargets(subtreeOf(useRoomStore.getState().rooms, room.id), useSessionStore.getState().sessions, remote) : [];
    if (!room || targets.length === 0) {
      setKillId(null);
      return;
    }
    killingRef.current = true;
    setKilling(true);
    try {
      const result = await killSharedRoomSessions(targets);
      showToast(roomKillSummary(room.name, result, remote), result.failed > 0 ? 'error' : 'success');
    } finally {
      killingRef.current = false;
      setKilling(false);
      setKillId(null);
    }
  };

  const at = menuRoom ? visibleRoomIds.indexOf(menuRoom.id) : -1;
  // A parent's kill reaches its sub-rooms' sessions too (Dec 14 2026).
  const menuTargets = menuRoom ? sharedRoomTargets(subtreeOf(rooms, menuRoom.id), sessions, remote) : [];
  const killTargets = killRoom ? sharedRoomTargets(subtreeOf(rooms, killRoom.id), sessions, remote) : [];
  const menuParent = menuRoom ? parentRoomOf(rooms, menuRoom) : undefined;
  // Any depth (Dec 17 2026): any room but the room itself, the rooms below it and the one it is already in; named by
  // its whole path. "Move out" takes it up one level, into its parent's parent.
  const menuGrandParent = menuParent ? parentRoomOf(rooms, menuParent) : undefined;
  const nestBlocked = nesting ? new Set([...subtreeRoomIds(rooms, nesting.id), ...(nesting.parentId ? [nesting.parentId] : [])]) : new Set<string>();
  const nestChoices = nesting ? roomsInTreeOrder(roomsInListOrder(rooms)).filter((r) => !nestBlocked.has(r.id)) : [];
  const menuCanNest = menuRoom ? rooms.some((r) => !subtreeRoomIds(rooms, menuRoom.id).includes(r.id) && r.id !== menuRoom.parentId) : false;
  const pathName = (r: Room): string => [...ancestorsOf(rooms, r).reverse(), r].map((x) => x.name).join(' › ');
  const nest = async (room: Room, parentId: string | null, done: string) => {
    setNestingId(null);
    onCloseMenu();
    await changeRooms({ type: 'nest', roomId: room.id, parentId }, isWriter, done);
  };
  const killNames = killTargets.slice(0, KILL_NAME_CAP).map(sessionDisplayTitle);
  const sharedWord = remote ? ' shared with this phone' : '';

  return (
    <>
      <Sheet open={menuRoom !== null} onClose={onCloseMenu} title={menuRoom ? `Room “${menuRoom.name}”` : 'Room'} detents={FIT} testId="room-menu-sheet">
        {menuRoom && (
          <>
            {!menuParent && (
            <ListSection label="Order" footer="Or hold ≡ beside a room’s name and drag it. Your Mac shows the same order.">
              <ListRow title="Move up" disabledReason={at <= 0 ? 'It is first already.' : undefined} onClick={() => void step(menuRoom, -1)} />
              <ListRow title="Move down" disabledReason={at === -1 || at >= visibleRoomIds.length - 1 ? 'It is last already.' : undefined} onClick={() => void step(menuRoom, 1)} />
            </ListSection>
            )}
            <ListSection label="Sub-rooms">
              <ListRow title="New sub-room…" onClick={() => { setSubParentId(menuRoom.id); onCloseMenu(); }} />
              <ListRow
                title="Put inside a room…"
                disabledReason={menuCanNest ? undefined : 'There is no other room.'}
                onClick={() => { setNestingId(menuRoom.id); onCloseMenu(); }}
              />
              {menuParent && (
                <ListRow
                  title={`Move out of “${menuParent.name}”`}
                  onClick={() => void nest(
                    menuRoom,
                    menuGrandParent?.id ?? null,
                    menuGrandParent ? `“${menuRoom.name}” is now inside “${menuGrandParent.name}”` : `“${menuRoom.name}” is a room of its own`,
                  )}
                />
              )}
            </ListSection>
            <ListSection label="Room">
              <ListRow title="Rename…" onClick={() => { setEditing({ id: menuRoom.id, mode: 'rename' }); onCloseMenu(); }} />
              <ListRow title="Colour…" onClick={() => { setEditing({ id: menuRoom.id, mode: 'color' }); onCloseMenu(); }} />
              <ListRow
                title="Alert level…"
                value={menuRoom.alertLevel ? ALERT_LEVEL_LABEL[menuRoom.alertLevel] : 'Default'}
                onClick={() => { setLevelId(menuRoom.id); onCloseMenu(); }}
              />
              <ListRow title="Delete room…" destructive onClick={() => { setDeletingId(menuRoom.id); onCloseMenu(); }} />
            </ListSection>
            <ListSection label="Sessions">
              <ListRow
                title={`Kill all sessions in “${menuRoom.name}”…`}
                destructive
                disabledReason={menuTargets.length === 0 ? `No live sessions${sharedWord} in this room.` : undefined}
                onClick={() => {
                  setKillId(menuRoom.id);
                  onCloseMenu();
                }}
              />
            </ListSection>
          </>
        )}
      </Sheet>
      <ConfirmSheet
        open={killRoom !== null}
        title={killRoom ? `Kill all sessions in “${killRoom.name}”?` : 'Kill all sessions?'}
        message={(
          <>
            <span className={styles.killList}>
              {killNames.join(', ')}
              {killTargets.length > KILL_NAME_CAP && ` +${killTargets.length - KILL_NAME_CAP} more`}
            </span>
            {` This ends ${killTargets.length} live ${killTargets.length === 1 ? 'session' : 'sessions'}${sharedWord}. Ended sessions are skipped.`}
            {remote && ' Sessions not shared with this phone are never touched; they keep running on your Mac.'}
          </>
        )}
        confirmLabel={`Kill ${killTargets.length}`}
        danger
        busy={killing}
        onConfirm={() => void runKill()}
        onCancel={cancelKill}
      />
      <Sheet open={nesting !== null} onClose={endNesting} title={nesting ? `Put “${nesting.name}” inside…` : 'Put inside…'} detents={FIT} testId="room-nest-sheet">
        {nesting && (
          <ListSection label="Rooms" footer="A sub-room is listed under its room, and its robots stand in that room in 3D.">
            {nestChoices.map((r) => (
              <ListRow key={r.id} title={pathName(r)} onClick={() => void nest(nesting, r.id, `“${nesting.name}” is now inside “${r.name}”`)} />
            ))}
          </ListSection>
        )}
      </Sheet>
      <NewSubRoomSheet parent={subParent} onClose={endSubRoom} />
      <RoomEditSheet roomId={editing?.id ?? null} mode={editing?.mode ?? 'rename'} onClose={closeEdit} />
      <DeleteRoomConfirm room={deleting} onDone={endDelete} />
      <RoomAlertLevelSheet roomId={levelId} onClose={endLevel} />
    </>
  );
}
