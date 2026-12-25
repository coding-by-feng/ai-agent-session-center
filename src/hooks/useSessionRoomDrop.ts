/**
 * useSessionRoomDrop — dragging a session card into a room's frame in the strip (Dec 15 2026). A card carries its
 * session id under its own data type, so a dropped file or text is never read as one, and a frame that is not a room
 * (PINNED, RECENT, a project) is no target. On the Mac's window a move is a room-store change; elsewhere it is an op
 * the Mac applies (`requestRoomChange`).
 */
import { useCallback, useState, type DragEvent, type HTMLAttributes } from 'react';
import { useRoomStore } from '@/stores/roomStore';
import { requestRoomChange, useIsRoomWriter } from '@/lib/roomSync';
import { showToast } from '@/components/ui/ToastContainer';

const SESSION_DRAG_TYPE = 'application/x-aasc-session';

/** A card's `onDragStart`: puts its session id on the drag. */
export function startSessionDrag(e: DragEvent, sessionId: string): void {
  e.dataTransfer.setData(SESSION_DRAG_TYPE, sessionId);
  e.dataTransfer.effectAllowed = 'move';
}

/** Another computer's card (Dec 25 2026) carries a type of its own per computer, so only that computer's rooms take it. */
const remoteDragType = (computerId: string): string => `${SESSION_DRAG_TYPE}-${computerId.toLowerCase()}`;

export function startRemoteSessionDrag(e: DragEvent, computerId: string, sessionId: string): void {
  e.dataTransfer.setData(remoteDragType(computerId), sessionId);
  e.dataTransfer.effectAllowed = 'move';
}

type DropProps = Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> & { 'data-drop-over'?: 'true' };

export interface SessionRoomDrop {
  /** Files a session in a room, taking it out of the one it is in. */
  moveTo: (sessionId: string, roomId: string) => void;
  /** Spread on a room's frame: lights up while a card is over it, and takes the drop. */
  dropProps: (roomId: string) => DropProps;
}

export function useSessionRoomDrop(): SessionRoomDrop {
  const isWriter = useIsRoomWriter();

  const moveTo = useCallback((sessionId: string, roomId: string) => {
    const room = useRoomStore.getState().rooms.find((r) => r.id === roomId);
    if (!room || room.sessionIds.includes(sessionId)) return;
    void requestRoomChange({ type: 'move', sessionId, roomId }, isWriter).then((outcome) => {
      if (outcome.ok) showToast(`Moved to ${room.name}`, 'info');
      else showToast(outcome.message, 'error');
    });
  }, [isWriter]);
  return useRoomDrop(SESSION_DRAG_TYPE, moveTo);
}

/** The same drop on another computer's room frames: `move` asks that computer. */
export function useRemoteSessionRoomDrop(computerId: string, move: (sessionId: string, roomId: string) => void): SessionRoomDrop {
  return useRoomDrop(remoteDragType(computerId), move);
}

function useRoomDrop(dragType: string, moveTo: (sessionId: string, roomId: string) => void): SessionRoomDrop {
  const [overRoomId, setOverRoomId] = useState<string | null>(null);
  const carriesSession = useCallback((e: DragEvent) => Array.from(e.dataTransfer.types).includes(dragType), [dragType]);

  const dropProps = useCallback((roomId: string): DropProps => ({
    onDragOver: (e) => {
      if (!carriesSession(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOverRoomId(roomId);
    },
    onDragLeave: (e) => {
      // Moving onto a card inside the frame is not leaving it.
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setOverRoomId((id) => (id === roomId ? null : id));
    },
    onDrop: (e) => {
      if (!carriesSession(e)) return;
      e.preventDefault();
      setOverRoomId(null);
      moveTo(e.dataTransfer.getData(dragType), roomId);
    },
    ...(overRoomId === roomId ? { 'data-drop-over': 'true' as const } : {}),
  }), [moveTo, overRoomId, dragType, carriesSession]);

  return { moveTo, dropProps };
}
