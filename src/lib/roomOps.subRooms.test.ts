import { beforeEach, describe, expect, it } from 'vitest';
import { applyRoomOp, readRoomOp } from './roomOps';
import { useRoomStore } from '@/stores/roomStore';
import { clearLocalStorage } from '../__tests__/setup';

describe('room ops: sub-rooms (Dec 14 2026)', () => {
  beforeEach(() => {
    clearLocalStorage();
    useRoomStore.setState({ rooms: [] });
  });

  it('reads a create with a parent and a nest; refuses malformed ones', () => {
    expect(readRoomOp({ type: 'create', name: 'C', parentId: 'p' })).toEqual({ type: 'create', name: 'C', parentId: 'p' });
    expect(readRoomOp({ type: 'create', name: 'C' })).toEqual({ type: 'create', name: 'C' });
    expect(readRoomOp({ type: 'create', name: 'C', parentId: 3 })).toBeNull();
    expect(readRoomOp({ type: 'nest', roomId: 'r', parentId: null })).toEqual({ type: 'nest', roomId: 'r', parentId: null });
    expect(readRoomOp({ type: 'nest', roomId: 'r', parentId: 'p' })).toEqual({ type: 'nest', roomId: 'r', parentId: 'p' });
    expect(readRoomOp({ type: 'nest', roomId: 'r' })).toBeNull();
  });

  it('applies a create under a parent and a nest', () => {
    const p = useRoomStore.getState().createRoom('P');
    applyRoomOp({ type: 'create', name: 'Child', parentId: p });
    const child = useRoomStore.getState().rooms.find((r) => r.name === 'Child')!;
    expect(child.parentId).toBe(p);
    applyRoomOp({ type: 'nest', roomId: child.id, parentId: null });
    expect(useRoomStore.getState().rooms.find((r) => r.id === child.id)!.parentId).toBeUndefined();
    // A nest the list no longer allows is skipped, not thrown.
    applyRoomOp({ type: 'nest', roomId: p, parentId: p });
    expect(useRoomStore.getState().rooms.find((r) => r.id === p)!.parentId).toBeUndefined();
  });
});
