import { describe, it, expect } from 'vitest';
import type { Room } from '@/types';
import { roomSelectOptions } from './roomOptions';

const room = (id: string, name: string, listOrder: number, parentId: string | null = null): Room =>
  ({ id, name, sessionIds: [], collapsed: false, createdAt: 0, roomIndex: listOrder, listOrder, parentId }) as Room;

describe('roomSelectOptions', () => {
  it('lists No room, then each room with its sub-rooms under it, in the list order', () => {
    const rooms = [room('seo', 'Website & SEO', 3, 'aasc'), room('aasc', 'AASC', 2), room('deep', 'Rankings', 4, 'seo'), room('xc', 'XClaude', 1)];
    expect(roomSelectOptions(rooms).map((o) => [o.value, o.label, o.depth, o.parentLabel])).toEqual([
      ['', 'No room', 0, undefined],
      ['xc', 'XClaude', 0, undefined],
      ['aasc', 'AASC', 0, undefined],
      ['seo', 'Website & SEO', 1, 'AASC'],
      ['deep', 'Rankings', 2, 'AASC / Website & SEO'],
    ]);
  });

  it('keeps two rooms of one name apart by id', () => {
    const rooms = [room('a', 'A', 1), room('a1', 'Docs', 2, 'a'), room('b', 'B', 3), room('b1', 'Docs', 4, 'b')];
    expect(roomSelectOptions(rooms).filter((o) => o.label === 'Docs').map((o) => [o.value, o.parentLabel])).toEqual([['a1', 'A'], ['b1', 'B']]);
  });
});
