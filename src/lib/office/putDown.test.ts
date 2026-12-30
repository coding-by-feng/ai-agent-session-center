import { beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '@/lib/i18n/en';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Room, RoomOp, Session } from '@/types';
import { clearLocalStorage } from '../../__tests__/setup';
import type { Place } from './carry';
import { homeOf, putDown } from './putDown';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/ui/ToastContainer', () => toast);
const sent = vi.hoisted(() => ({ sendRoomOp: vi.fn() }));
vi.mock('@/lib/roomSync', async (original) => {
  const real = await original<typeof import('@/lib/roomSync')>();
  const { applyRoomOp } = await import('@/lib/roomOps');
  return { ...real, requestRoomChange: async (op: RoomOp, isWriter: boolean) => { if (isWriter) applyRoomOp(op); else sent.sendRoomOp(op); return { ok: true }; } };
});

const t = ((key: keyof typeof en, vars: Record<string, string> = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), en[key] as string)) as never;
const room = (id: string, sessionIds: string[]): Room => ({ id, name: id.toUpperCase(), sessionIds, collapsed: false, createdAt: 1, roomIndex: 0 });
const place = (roomId: string | null): Place => ({ roomId, name: roomId?.toUpperCase() ?? 'No room', box: { x: 0, z: 0, w: 1, d: 1 }, free: null });
const rooms = () => useRoomStore.getState().rooms;
const down = (drop: Parameters<typeof putDown>[1], working = false) => putDown('s1', drop, { isWriter: true, working, t });
const undo = async () => { toast.showToast.mock.calls.at(-1)![3].onClick(); await vi.waitFor(() => undefined); await Promise.resolve(); };
const session = (sessionId: string) => ({ sessionId, terminalId: 'term-1', status: 'idle' }) as unknown as Session;

beforeEach(() => {
  clearLocalStorage();
  vi.clearAllMocks();
  useRoomStore.setState({ rooms: [room('a', ['s1', 's2']), room('b', [])] });
  useSessionStore.setState({ sessions: new Map([['s1', session('s1')]]) });
});

describe('putting a robot down', () => {
  it('moves its session, says where, and puts it back on Undo', async () => {
    await down({ type: 'room', place: place('b') });
    expect(rooms().map((r) => r.sessionIds)).toEqual([['s2'], ['s1']]);
    expect(toast.showToast).toHaveBeenCalledWith('Moved to B.', 'success', expect.any(Number), expect.objectContaining({ label: 'Undo' }));
    await undo();
    expect(homeOf('s1')).toBe('a');
  });

  it('takes it out of its room, and says when one at work will follow', async () => {
    await down({ type: 'room', place: place(null) }, true);
    expect(homeOf('s1')).toBeNull();
    expect(toast.showToast.mock.calls[0][0]).toBe('Taken out of its room. It sits there once it has finished working.');
  });

  it('makes a room for a purpose, and Undo takes that room away again', async () => {
    await down({ type: 'new', purpose: 'testing' });
    expect(rooms().at(-1)).toMatchObject({ name: 'Testing', purpose: 'testing', sessionIds: ['s1'] });
    await undo();
    await vi.waitFor(() => expect(rooms().map((r) => r.id)).toEqual(['a', 'b']));
    expect(homeOf('s1')).toBe('a');
  });

  it('keeps the new room on Undo when something else was put in it', async () => {
    await down({ type: 'new', purpose: null });
    const made = rooms().at(-1)!;
    expect(made.name).toBe('Room 3');
    expect('purpose' in made).toBe(false);
    useRoomStore.getState().addSession(made.id, 's9');
    await undo();
    expect(homeOf('s1')).toBe('a');
    expect(rooms().find((r) => r.id === made.id)?.sessionIds).toEqual(['s9']);
  });

  it('undoes the move of a session that has taken a new id since', async () => {
    await down({ type: 'room', place: place('b') });
    useRoomStore.getState().migrateSession('s1', 's1-new');
    useSessionStore.setState({ sessions: new Map([['s1-new', session('s1-new')]]) });
    await undo();
    expect(rooms().map((r) => r.sessionIds)).toEqual([['s2', 's1-new'], []]);
  });

  it('puts it in no room when the one it came from is gone', async () => {
    await down({ type: 'room', place: place('b') });
    useRoomStore.getState().deleteRoom('a');
    await undo();
    expect(homeOf('s1')).toBeNull();
  });

  describe('on another device, which asks the Mac', () => {
    const ops = () => sent.sendRoomOp.mock.calls.map(([op]) => op);
    const ask = (drop: Parameters<typeof putDown>[1]) => putDown('s1', drop, { isWriter: false, working: false, t });

    it('sends it back to a room it no longer sees: the Mac knows whether that is there', async () => {
      await ask({ type: 'room', place: place('b') });
      useRoomStore.setState({ rooms: [room('b', ['s1'])] });
      await undo();
      expect(ops()).toEqual([{ type: 'move', sessionId: 's1', roomId: 'b' }, { type: 'move', sessionId: 's1', roomId: 'a' }]);
    });

    it('waits for the new room to show up, so Undo can take it away too', async () => {
      await ask({ type: 'new', purpose: 'testing' });
      await undo();
      expect(ops()).toHaveLength(1);
      useRoomStore.setState({ rooms: [room('a', ['s2']), room('b', []), room('new', ['s1'])] });
      await vi.waitFor(() => expect(ops()).toHaveLength(3));
      expect(ops().slice(1)).toEqual([{ type: 'move', sessionId: 's1', roomId: 'a' }, { type: 'delete', roomId: 'new', onlyIfEmpty: true }]);
    });
  });

  it('changes nothing when it is put back', async () => {
    await down({ type: 'back' });
    await down({ type: 'stay', name: 'A' });
    expect(homeOf('s1')).toBe('a');
    expect(toast.showToast).not.toHaveBeenCalled();
  });
});
