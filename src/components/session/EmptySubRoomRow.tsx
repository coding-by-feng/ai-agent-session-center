/**
 * EmptySubRoomRow — a sub-room with no session, as a thin dashed row under its parent's frame in the strip
 * (Dec 15 2026): drop a session card on it, or press + to file the open session there. Its colour and drop props come
 * from SessionSwitcher, like a room frame's.
 */
import type { CSSProperties } from 'react';
import type { Room } from '@/types';
import type { SessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { NewSessionIcon } from '@/components/ui/icons';
import styles from '@/styles/modules/DetailPanel.module.css';

interface EmptySubRoomRowProps {
  /** How deep it sits (1 = a sub-room); its set-in stops growing at 3 (Dec 17 2026). */
  depth?: number;
  room: Room;
  color: string;
  /** Files the open session here. */
  onAdd: () => void;
  dropProps: ReturnType<SessionRoomDrop['dropProps']>;
}

export default function EmptySubRoomRow({ room, color, depth = 1, onAdd, dropProps }: EmptySubRoomRowProps) {
  return (
    <div
      className={styles.emptySubRoom}
      style={{ '--room-color': color, '--room-depth': Math.min(depth, 3) } as CSSProperties}
      role="group"
      aria-label={`Sub-room ${room.name}, empty`}
      title={`${room.name} is empty — drop a session here`}
      {...dropProps}
    >
      <span className={styles.emptySubRoomName}>{room.name}</span>
      <button
        type="button"
        className={styles.emptySubRoomAdd}
        onClick={onAdd}
        title={`Move this session to ${room.name}`}
        aria-label={`Move this session to ${room.name}`}
      >
        <NewSessionIcon />
      </button>
    </div>
  );
}
