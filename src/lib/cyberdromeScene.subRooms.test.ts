import { describe, expect, it } from 'vitest';
import { computeRoomConfigs } from './cyberdromeScene';
import type { Room } from '@/types';

const room = (id: string, over: Partial<Room> = {}): Room => ({ id, name: id, sessionIds: [], collapsed: false, createdAt: 0, ...over });

describe('computeRoomConfigs: sub-rooms (Dec 14 2026)', () => {
  it('builds no 3D room for a sub-room, even one that kept its old slot', () => {
    const configs = computeRoomConfigs([
      room('p', { roomIndex: 0 }),
      room('c', { roomIndex: 1, parentId: 'p' }),
      room('orphan', { roomIndex: 2, parentId: 'gone' }),
    ]);
    expect(configs.map((c) => c.roomId)).toEqual(['p', 'orphan']);
  });
});
