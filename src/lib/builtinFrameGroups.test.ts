import { describe, expect, it } from 'vitest';
import { groupByRoom, groupIdsOf, groupedOrder, mergeGroupOrder } from './builtinFrameGroups';

const s = (id: string) => ({ sessionId: id });
// List order: content (0), kason (1), pet under kason, english under kason, deep under pet.
const rooms = [
  { id: 'content', name: '02 Content Pipeline', sessionIds: ['c1'], roomIndex: 0 },
  { id: 'kason', name: '03 Kason Tools', sessionIds: ['k1'], roomIndex: 1 },
  { id: 'pet', name: '04 Pet', parentId: 'kason', sessionIds: ['p1', 'p2'] },
  { id: 'english', name: '03 English', parentId: 'kason', sessionIds: ['e1'] },
  { id: 'deep', name: 'Deep', parentId: 'pet', sessionIds: ['d1'] },
];
const rows = (g: ReturnType<typeof groupByRoom>) => g.map((x) => `${'  '.repeat(x.depth)}${x.label}: ${x.sessions.map((y) => (y as { sessionId: string }).sessionId).join(',')}`);

describe('groupByRoom', () => {
  it('PINNED: groups in room list order, sub-rooms nested, Ungrouped last', () => {
    const g = groupByRoom([s('p1'), s('x'), s('e1'), s('c1'), s('k1')], rooms, 'rooms');
    expect(rows(g)).toEqual([
      '02 Content Pipeline: c1',
      '03 Kason Tools: k1',
      '  04 Pet: p1',
      '  03 English: e1',
      'Ungrouped: x',
    ]);
  });

  it('RECENT: groups by their first card, cards keep the frame order', () => {
    const g = groupByRoom([s('e1'), s('c1'), s('p2'), s('p1')], rooms, 'first');
    expect(rows(g)).toEqual(['03 Kason Tools: ', '  03 English: e1', '  04 Pet: p2,p1', '02 Content Pipeline: c1']);
  });

  it('puts a deeper sub-room into its level-1 ancestor', () => {
    expect(rows(groupByRoom([s('d1')], rooms, 'rooms'))).toEqual(['03 Kason Tools: ', '  04 Pet: d1']);
  });

  it('gives a sub-room its parent colour unless it has its own', () => {
    const g = groupByRoom([s('p1')], rooms, 'rooms');
    expect(g[1].color).toBe(g[0].color);
  });

  it('has no rows for no sessions, and only Ungrouped with no rooms', () => {
    expect(groupByRoom([], rooms, 'rooms')).toEqual([]);
    expect(rows(groupByRoom([s('a')], [], 'first'))).toEqual(['Ungrouped: a']);
  });
});

describe('group order helpers', () => {
  it('reads the drawn order and one card group', () => {
    const g = groupByRoom([s('p1'), s('c1'), s('p2')], rooms, 'rooms');
    expect(groupedOrder(g)).toEqual(['c1', 'p1', 'p2']);
    expect(groupIdsOf(g, 'p2')).toEqual(['p1', 'p2']);
  });

  it('puts a reordered group back without moving other cards', () => {
    expect(mergeGroupOrder(['c1', 'p1', 'x', 'p2'], ['p1', 'p2'], ['p2', 'p1'])).toEqual(['c1', 'p2', 'x', 'p1']);
  });
});
