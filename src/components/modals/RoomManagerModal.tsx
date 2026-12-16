/**
 * RoomManagerModal — create, rename and delete rooms from anywhere (Nov 17 2026).
 *
 * Before this the desktop could only do these in the LIVE page's bottom-right panel (SceneOverlay), which
 * meant minimizing the open session first. Opened from the ＋ New menu ("Manage rooms…"). Deleting a room
 * never ends a session: its sessions just leave the room, and the row says so before the second press.
 * Sub-rooms (Dec 14 2026): the new-room form and each row pick where the room sits (top level, or inside a top-level
 * room); sub-rooms are listed under their parent, set in.
 */
import { useMemo, useState } from 'react';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import { ancestorsOf, childRoomsOf, depthOf, roomsInTreeOrder, subtreeRoomIds } from '@/lib/roomTree';
import { deleteRoomMessage } from '@/lib/roomDeleteMessage';
import { ROOM_MANAGER_MODAL_ID } from '@/lib/quickCreate';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import styles from '@/styles/modules/RoomManager.module.css';

const ROOM_NAME_MAX = 60;

/** Rooms in the order the lists show them (`listOrder`, then creation order). */
function inListOrder(rooms: readonly Room[]): Room[] {
  return rooms
    .map((room, index) => ({ room, index }))
    .sort((a, b) => (a.room.listOrder ?? Infinity) - (b.room.listOrder ?? Infinity) || a.index - b.index)
    .map((entry) => entry.room);
}

/** Rooms in list order, each followed by the rooms below it, depth first (Dec 14 2026; any depth, Dec 17). */
function inTreeOrder(rooms: readonly Room[]): Room[] {
  return roomsInTreeOrder(inListOrder(rooms));
}

/** "Inside Lessons › IT": a room's whole path, for a parent choice. */
const pathOf = (rooms: readonly Room[], room: Room): string => [...ancestorsOf(rooms, room).reverse(), room].map((r) => r.name).join(' › ');

const TOP_LEVEL = '';

/** Where a room can go: top level, or inside any room that is not the room itself or below it (any depth). */
function parentOptions(rooms: readonly Room[], except?: string): NativeSelectOption[] {
  const below = new Set(except === undefined ? [] : subtreeRoomIds(rooms, except));
  return [
    { value: TOP_LEVEL, label: 'Top level' },
    ...inTreeOrder(rooms).filter((r) => !below.has(r.id)).map((r) => ({ value: r.id, label: `Inside ${pathOf(rooms, r)}` })),
  ];
}

export default function RoomManagerModal() {
  const rooms = useRoomStore((s) => s.rooms);
  const sessions = useSessionStore((s) => s.sessions);
  const [newName, setNewName] = useState('');
  const [newParent, setNewParent] = useState(TOP_LEVEL);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const ordered = useMemo(() => inTreeOrder(rooms), [rooms]);
  const liveCount = (room: Room) => room.sessionIds.filter((id) => {
    const s = sessions.get(id);
    return s && s.status !== 'ended';
  }).length;

  const create = () => {
    const name = newName.trim().slice(0, ROOM_NAME_MAX);
    if (!name) return;
    useRoomStore.getState().createRoom(name, newParent === TOP_LEVEL ? undefined : newParent);
    setNewName('');
  };

  const commitRename = () => {
    if (!editing) return;
    const name = editing.name.trim().slice(0, ROOM_NAME_MAX);
    if (name) useRoomStore.getState().renameRoom(editing.id, name);
    setEditing(null);
  };

  return (
    <Modal modalId={ROOM_MANAGER_MODAL_ID} title="Rooms" panelClassName={styles.panel}>
      <div className={styles.body}>
        <form className={styles.create} onSubmit={(e) => { e.preventDefault(); create(); }}>
          <input
            className={styles.input}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={ROOM_NAME_MAX}
            placeholder="New room name"
            aria-label="New room name"
          />
          {rooms.length > 0 && (
            <NativeSelect
              aria-label="Where the new room goes"
              value={rooms.some((r) => r.id === newParent) ? newParent : TOP_LEVEL}
              onChange={setNewParent}
              options={parentOptions(rooms)}
            />
          )}
          <Button variant="primary" size="sm" type="submit" disabled={!newName.trim()}>Add room</Button>
        </form>

        {ordered.length === 0 ? (
          <p className={styles.empty}>No rooms yet.</p>
        ) : (
          <ul className={styles.list}>
            {ordered.map((room) => {
              const count = liveCount(room);
              const subs = childRoomsOf(rooms, room.id).length;
              const depth = depthOf(rooms, room);
              const isSub = depth > 0;
              const rowClass = isSub ? `${styles.row} ${styles.subRow}` : styles.row;
              const rowStyle = isSub ? ({ '--room-depth': Math.min(depth, 3) } as React.CSSProperties) : undefined;
              if (deleting === room.id) {
                return (
                  <li key={room.id} className={rowClass} style={rowStyle}>
                    <span className={styles.confirm}>
                      Delete “{room.name}”? {deleteRoomMessage(count)}
                      {subs > 0 && (isSub
                        ? (subs === 1 ? ' Its sub-room moves up one level.' : ` Its ${subs} sub-rooms move up one level.`)
                        : (subs === 1 ? ' Its sub-room becomes a room of its own.' : ` Its ${subs} sub-rooms become rooms of their own.`))}
                    </span>
                    <span className={styles.actions}>
                      <Button variant="danger" size="sm" onClick={() => { useRoomStore.getState().deleteRoom(room.id); setDeleting(null); }}>
                        Delete
                      </Button>
                      <Button size="sm" onClick={() => setDeleting(null)}>Keep</Button>
                    </span>
                  </li>
                );
              }
              if (editing?.id === room.id) {
                return (
                  <li key={room.id} className={rowClass} style={rowStyle}>
                    <form className={styles.rename} onSubmit={(e) => { e.preventDefault(); commitRename(); }}>
                      <input
                        className={styles.input}
                        value={editing.name}
                        onChange={(e) => setEditing({ id: room.id, name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }}
                        maxLength={ROOM_NAME_MAX}
                        aria-label={`Room name for ${room.name}`}
                        autoFocus
                      />
                      <Button variant="primary" size="sm" type="submit" disabled={!editing.name.trim()}>Save</Button>
                      <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                    </form>
                  </li>
                );
              }
              return (
                <li key={room.id} className={rowClass} style={rowStyle}>
                  <span className={styles.name}>{room.name}</span>
                  <span className={styles.count}>{count} session{count === 1 ? '' : 's'}</span>
                  {/* Sub-rooms (Dec 14 2026; any depth Dec 17): its own sub-rooms go with it. */}
                  {parentOptions(rooms, room.id).length > 1 && (
                    <NativeSelect
                      aria-label={`Where room ${room.name} sits`}
                      value={isSub ? room.parentId! : TOP_LEVEL}
                      onChange={(v) => { useRoomStore.getState().setRoomParent(room.id, v === TOP_LEVEL ? null : v); }}
                      options={parentOptions(rooms, room.id)}
                    />
                  )}
                  <span className={styles.actions}>
                    <Button size="sm" aria-label={`Rename room ${room.name}`} onClick={() => { setDeleting(null); setEditing({ id: room.id, name: room.name }); }}>
                      Rename
                    </Button>
                    <Button size="sm" aria-label={`Delete room ${room.name}`} onClick={() => { setEditing(null); setDeleting(room.id); }}>
                      Delete
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
