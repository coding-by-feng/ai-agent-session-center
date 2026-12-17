// sessionArchive.test.ts — Archive (Dec 17 2026): the room an archive keeps, how HISTORY groups archived
// rows by it, and how a resumed card goes back into it.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { DbSessionRow, Room, Session } from '@/types';

const roomSync = vi.hoisted(() => ({
  isRoomWriter: vi.fn(() => true),
  requestRoomChange: vi.fn(async () => ({ ok: true as const })),
}));
vi.mock('@/lib/roomSync', () => roomSync);

import { archiveRoomOf, archiveRoomOfRow, groupArchivedByRoom, leaveRoomForArchive, refileResumed } from './sessionArchive';

const room = (id: string, name: string, sessionIds: string[] = [], parentId?: string): Room =>
  ({ id, name, sessionIds, collapsed: false, createdAt: 1, ...(parentId ? { parentId } : {}) }) as Room;

const row = (id: string, archive_room: string | null): DbSessionRow =>
  ({ id, title: id, project_name: 'p', archived: 1, archived_at: 1, archive_room }) as DbSessionRow;

beforeEach(() => {
  roomSync.requestRoomChange.mockClear();
  useRoomStore.setState({
    rooms: [room('top', 'Exmouth'), room('sub', 'Backend', ['s1'], 'top'), room('other', 'AASC', ['s2'])],
  });
});

describe('archiveRoomOf', () => {
  it('keeps the room id, its name and its whole path', () => {
    expect(archiveRoomOf('s1')).toEqual({ id: 'sub', name: 'Backend', path: 'Exmouth › Backend' });
    expect(archiveRoomOf('s2')).toEqual({ id: 'other', name: 'AASC', path: 'AASC' });
  });
  it('is null for a session in no room', () => {
    expect(archiveRoomOf('loose')).toBeNull();
  });
});

describe('leaveRoomForArchive', () => {
  it('takes the archived card out of its room, and does nothing for one in no room', () => {
    leaveRoomForArchive('s1', { id: 'sub', name: 'Backend', path: '' });
    expect(roomSync.requestRoomChange).toHaveBeenCalledWith({ type: 'move', sessionId: 's1', roomId: null }, true);
    roomSync.requestRoomChange.mockClear();
    leaveRoomForArchive('loose', null);
    expect(roomSync.requestRoomChange).not.toHaveBeenCalled();
  });
});

describe('archiveRoomOfRow', () => {
  it('reads the stored room and refuses anything malformed', () => {
    expect(archiveRoomOfRow({ archive_room: '{"id":"sub","name":"Backend","path":"Exmouth › Backend"}' }))
      .toEqual({ id: 'sub', name: 'Backend', path: 'Exmouth › Backend' });
    expect(archiveRoomOfRow({ archive_room: null })).toBeNull();
    expect(archiveRoomOfRow({ archive_room: 'not json' })).toBeNull();
    expect(archiveRoomOfRow({ archive_room: '{"name":"no id"}' })).toBeNull();
  });
});

describe('groupArchivedByRoom', () => {
  it('groups by room, marks deleted rooms, and puts "No room" last', () => {
    const rows = [
      row('a', null),
      row('b', '{"id":"sub","name":"Backend","path":"Exmouth › Backend"}'),
      row('c', '{"id":"gone","name":"Old","path":"Old"}'),
      row('d', '{"id":"sub","name":"Backend","path":"Exmouth › Backend"}'),
    ];
    const groups = groupArchivedByRoom(rows, new Set(['top', 'sub', 'other']));
    expect(groups.map((g) => [g.label, g.gone, g.rows.map((r) => r.id)])).toEqual([
      ['Exmouth › Backend', false, ['b', 'd']],
      ['Old', true, ['c']],
      ['No room', false, ['a']],
    ]);
  });
});

describe('refileResumed', () => {
  it('moves the new card into the saved room', async () => {
    await expect(refileResumed('term-1', { id: 'sub', name: 'Backend', path: '' })).resolves.toBe('refiled');
    expect(roomSync.requestRoomChange).toHaveBeenCalledWith({ type: 'move', sessionId: 'term-1', roomId: 'sub' }, true);
  });
  it('moves it by the id it has now when its first hook already re-keyed it', async () => {
    useSessionStore.setState({ sessions: new Map([['conv-1', { sessionId: 'conv-1', terminalId: 'term-1' } as Session]]) });
    await refileResumed('term-1', { id: 'sub', name: 'Backend', path: '' });
    expect(roomSync.requestRoomChange).toHaveBeenCalledWith({ type: 'move', sessionId: 'conv-1', roomId: 'sub' }, true);
    useSessionStore.setState({ sessions: new Map() });
  });
  it('leaves it in no room when the room was deleted', async () => {
    await expect(refileResumed('term-1', { id: 'gone', name: 'Old', path: '' })).resolves.toBe('room-gone');
    expect(roomSync.requestRoomChange).not.toHaveBeenCalled();
  });
  it('says so when the Mac refuses the move', async () => {
    roomSync.requestRoomChange.mockResolvedValueOnce({ ok: false, message: 'no' } as never);
    await expect(refileResumed('term-1', { id: 'sub', name: 'Backend', path: '' })).resolves.toBe('refused');
  });
});
