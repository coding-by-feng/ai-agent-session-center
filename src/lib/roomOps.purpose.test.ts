import { beforeEach, describe, expect, it } from 'vitest';
import { applyRoomOp, readRoomOp } from './roomOps';
import { useRoomStore } from '@/stores/roomStore';
import { clearLocalStorage } from '../__tests__/setup';

const rooms = () => useRoomStore.getState().rooms;

describe('room ops: what a room is for (Dec 30 2026)', () => {
  beforeEach(() => {
    clearLocalStorage();
    useRoomStore.setState({ rooms: [] });
  });

  it('reads a purpose and refuses one it does not know', () => {
    expect(readRoomOp({ type: 'create', name: 'Lab', purpose: 'testing' })).toEqual({ type: 'create', name: 'Lab', purpose: 'testing' });
    expect(readRoomOp({ type: 'create', name: 'Lab', purpose: 'disco' })).toBeNull();
    expect(readRoomOp({ type: 'purpose', roomId: 'r', purpose: null })).toEqual({ type: 'purpose', roomId: 'r', purpose: null });
    expect(readRoomOp({ type: 'purpose', roomId: 'r', purpose: 'disco' })).toBeNull();
    expect(readRoomOp({ type: 'purpose', purpose: 'review' })).toBeNull();
  });

  it('makes a room for something, with the session in it, and changes or drops its purpose later', () => {
    applyRoomOp({ type: 'create', name: 'Lab', purpose: 'testing', sessionId: 's1' });
    const [lab] = rooms();
    expect(lab).toMatchObject({ name: 'Lab', purpose: 'testing', sessionIds: ['s1'], roomIndex: 0 });
    applyRoomOp({ type: 'purpose', roomId: lab.id, purpose: 'review' });
    expect(rooms()[0].purpose).toBe('review');
    expect(JSON.parse(localStorage.getItem('session-rooms')!)[0].purpose).toBe('review');
    applyRoomOp({ type: 'purpose', roomId: lab.id, purpose: null });
    expect('purpose' in rooms()[0]).toBe(false);
    expect(rooms()[0]).toMatchObject({ roomIndex: 0, sessionIds: ['s1'] });
  });
});
