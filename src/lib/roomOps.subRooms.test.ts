import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRoomOp, readRoomOp } from './roomOps';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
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

describe('a delete only if empty (Dec 15 2026)', () => {
  const ids = () => useRoomStore.getState().rooms.map((r) => r.id);
  const seed = (sessionIds: string[]) => useRoomStore.setState({ rooms: [{ id: 'e', name: 'E', sessionIds, collapsed: false, createdAt: 0 }] });
  afterEach(() => useSessionStore.setState({ sessions: new Map() }));

  it('keeps a room a live session is in, whatever the server’s list said', () => {
    useSessionStore.setState({ sessions: new Map([['s', { sessionId: 's', status: 'idle' } as Session]]) });
    seed(['s']);
    applyRoomOp(readRoomOp({ type: 'delete', roomId: 'e', onlyIfEmpty: true })!);
    expect(ids()).toEqual(['e']);
    applyRoomOp(readRoomOp({ type: 'delete', roomId: 'e' })!);
    expect(ids()).toEqual([]);
  });

  it('deletes a room whose sessions have ended or are gone', () => {
    useSessionStore.setState({ sessions: new Map([['s', { sessionId: 's', status: 'ended' } as Session]]) });
    seed(['s', 'gone']);
    applyRoomOp(readRoomOp({ type: 'delete', roomId: 'e', onlyIfEmpty: true })!);
    expect(ids()).toEqual([]);
  });
});
