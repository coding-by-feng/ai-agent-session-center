/**
 * Putting a carried robot down: its session changes rooms, or gets a new one, and a toast offers to undo it. On a device
 * that doesn't own the rooms the Mac is asked, as everywhere else (roomSync.requestRoomChange).
 */
import { showToast } from '@/components/ui/ToastContainer';
import { freeRoomName, plainRoomName, type RoomPurpose } from '@/lib/roomPurpose';
import { ROOM_RESYNC_MS, requestRoomChange } from '@/lib/roomSync';
import type { useT } from '@/stores/languageStore';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { RoomOp } from '@/types';
import type { Drop } from './carry';

/** Time enough to read the toast and change one's mind. */
const UNDO_MS = 7000;
type Words = ReturnType<typeof useT>;

export const homeOf = (sessionId: string): string | null => useRoomStore.getState().rooms.find((r) => r.sessionIds.includes(sessionId))?.id ?? null;

export const newRoomName = (purpose: RoomPurpose | null, t: Words): string => {
  const { rooms } = useRoomStore.getState();
  return purpose ? freeRoomName(t(`office.purpose.${purpose}`), rooms) : plainRoomName(t('office.room'), rooms);
};

/** The session under the id it has now: an agent can take a new id while the toast is up (Codex at its first prompt). */
function idNow(sessionId: string, terminalId: string | null | undefined): string {
  const { sessions } = useSessionStore.getState();
  if (sessions.has(sessionId) || !terminalId) return sessionId;
  return [...sessions.values()].find((s) => s.terminalId === terminalId)?.sessionId ?? sessionId;
}

/** Nothing was put in the new room since: no session but this one, and no sub-room. */
function stillNew(roomId: string, sessionId: string): boolean {
  const { rooms } = useRoomStore.getState();
  const room = rooms.find((r) => r.id === roomId);
  return room !== undefined && room.sessionIds.every((id) => id === sessionId) && rooms.every((r) => r.parentId !== roomId);
}

/** The room just made for the session. On a device that asked the Mac for it, the new list follows the answer a moment later. */
function madeRoom(id: string, before: ReadonlySet<string>, wait: boolean): Promise<string | null> {
  const look = () => { const now = homeOf(id); return now !== null && !before.has(now) ? now : null; };
  const there = look();
  if (there || !wait) return Promise.resolve(there);
  return new Promise((resolve) => {
    const done = (roomId: string | null) => { clearTimeout(timer); stop(); resolve(roomId); };
    const timer = setTimeout(() => done(null), ROOM_RESYNC_MS);
    const stop = useRoomStore.subscribe(() => { const roomId = look(); if (roomId) done(roomId); });
  });
}

/** `working`: it stays at its desk in Working until its turn is over. */
export async function putDown(sessionId: string, drop: Drop, opts: { isWriter: boolean; working: boolean; t: Words }): Promise<void> {
  if (drop.type !== 'room' && drop.type !== 'new') return;
  const { isWriter, working, t } = opts;
  const terminalId = useSessionStore.getState().sessions.get(sessionId)?.terminalId;
  const from = homeOf(sessionId);
  const before = new Set(useRoomStore.getState().rooms.map((r) => r.id));
  const ask = async (op: RoomOp): Promise<boolean> => {
    const outcome = await requestRoomChange(op, isWriter);
    if (!outcome.ok) showToast(outcome.message, 'error');
    return outcome.ok;
  };

  const undo = async (): Promise<void> => {
    const id = idNow(sessionId, terminalId);
    const now = drop.type === 'new' ? await madeRoom(id, before, !isWriter) : null;
    const made = now !== null && stillNew(now, id) ? now : null;
    // The room it came from can be gone by now: then it is in no room. Another device can't tell: a room left with only
    // sessions it doesn't see is missing from its list too, so there the Mac answers.
    const back = !isWriter || useRoomStore.getState().rooms.some((r) => r.id === from) ? from : null;
    if (!(await ask({ type: 'move', sessionId: id, roomId: back }))) return;
    if (made) await ask({ type: 'delete', roomId: made, onlyIfEmpty: true });
  };

  const name = drop.type === 'new' ? newRoomName(drop.purpose, t) : drop.place.name;
  const op: RoomOp = drop.type === 'new'
    ? { type: 'create', name, sessionId, ...(drop.purpose && { purpose: drop.purpose }) }
    : { type: 'move', sessionId, roomId: drop.place.roomId };
  if (!(await ask(op))) return;
  const said = op.type === 'move' && op.roomId === null ? t('office.carry.out') : t('office.carry.moved', { name });
  showToast(working ? `${said} ${t('office.carry.later')}` : said, 'success', UNDO_MS, { label: t('office.carry.undo'), onClick: () => { void undo(); } });
}
