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
import { childRoomsOf, topLevelRooms } from '@/lib/roomTree';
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

/** Top-level rooms in list order, each followed by its sub-rooms (Dec 14 2026). */
function inTreeOrder(rooms: readonly Room[]): Room[] {
  return inListOrder(topLevelRooms(rooms)).flatMap((room) => [room, ...inListOrder(childRoomsOf(rooms, room.id))]);
}

const TOP_LEVEL = '';

/** Where a room can go: top level, or inside any other top-level room. */
function parentOptions(rooms: readonly Room[], except?: string): NativeSelectOption[] {
  return [
    { value: TOP_LEVEL, label: 'Top level' },
    ...inListOrder(topLevelRooms(rooms)).filter((r) => r.id !== except).map((r) => ({ value: r.id, label: `Inside ${r.name}` })),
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
          {topLevelRooms(rooms).length > 0 && (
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
              const isSub = room.parentId !== undefined && rooms.some((r) => r.id === room.parentId);
              const rowClass = isSub ? `${styles.row} ${styles.subRow}` : styles.row;
              if (deleting === room.id) {
                return (
                  <li key={room.id} className={rowClass}>
                    <span className={styles.confirm}>
                      Delete “{room.name}”? {deleteRoomMessage(count)}
                      {subs > 0 && (subs === 1 ? ' Its sub-room becomes a room of its own.' : ` Its ${subs} sub-rooms become rooms of their own.`)}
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
                  <li key={room.id} className={rowClass}>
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
                <li key={room.id} className={rowClass}>
                  <span className={styles.name}>{room.name}</span>
                  <span className={styles.count}>{count} session{count === 1 ? '' : 's'}</span>
                  {/* Sub-rooms (Dec 14 2026): a room with sub-rooms of its own stays top-level (one level). */}
                  {subs === 0 && parentOptions(rooms, room.id).length > 1 && (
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
