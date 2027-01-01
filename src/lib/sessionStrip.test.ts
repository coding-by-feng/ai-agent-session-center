// sessionStrip.test.ts — what the strip and the phone's drawer list, and the
// order the phone's swipe walks (AASC-18).
import { describe, it, expect } from 'vitest';
import type { Session } from '@/types';
import type { Room } from '@/stores/roomStore';
import { buildStripItems, filterByRooms, filterBySearch, neighbourSession, stripSessionOrder } from './sessionStrip';

const s = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, status: 'idle', projectPath: `/w/${id}`, events: [], promptHistory: [], ...over }) as unknown as Session;

const room = (id: string, sessionIds: string[], over: Partial<Room> = {}): Room =>
  ({ id, name: id, sessionIds, collapsed: false, createdAt: 0, ...over });

const ids = (list: Session[]) => list.map((x) => x.sessionId);

describe('buildStripItems', () => {
  const all = [s('a'), s('b'), s('c'), s('d')];
  const rooms = [room('R2', ['c'], { listOrder: 1 }), room('R1', ['a', 'b'], { listOrder: 0 })];

  it('Rooms view: RECENT first, then rooms in list order, then the loose sessions', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: ['d', 'a'] });
    expect(items.map((i) => i.type)).toEqual(['recent', 'room', 'room', 'session']);
    expect(items[0].type === 'recent' && ids(items[0].sessions)).toEqual(['d', 'a']);
    expect(items[1].type === 'room' && items[1].room.id).toBe('R1');
    expect(items[2].type === 'room' && items[2].room.id).toBe('R2');
    expect(items[3].type === 'session' && items[3].session.sessionId).toBe('d');
  });

  it('keeps an empty RECENT frame while sessions are put down, so they can be put back (Nov 23 2026)', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [], keepRecent: true });
    expect(items[0]).toEqual({ type: 'recent', sessions: [] });
    expect(buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [] }).some((i) => i.type === 'recent')).toBe(false);
  });

  it('FINISHED goes under RECENT and above the rooms, in its own order, and each session stays in its room (Jan 2 2027)', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: ['d'], finishedIds: ['c', 'a'] });
    expect(items.map((i) => i.type)).toEqual(['recent', 'finished', 'room', 'room', 'session']);
    expect(items[1].type === 'finished' && ids(items[1].sessions)).toEqual(['c', 'a']);
    expect(items[2].type === 'room' && ids(items[2].sessions)).toEqual(['a', 'b']);
    expect(stripSessionOrder(items)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('FINISHED follows the filter, and draws nothing when it has nothing to list', () => {
    const only = (filtered: Session[]) => buildStripItems({ filtered, all, rooms, mode: 'room', recentIds: [], finishedIds: ['a'] });
    expect(only(all).some((i) => i.type === 'finished')).toBe(true);
    expect(only([all[1]]).some((i) => i.type === 'finished')).toBe(false);
  });

  it('FINISHED is in the Projects view too, and not in Recent activity', () => {
    const of = (mode: 'project' | 'activity') => buildStripItems({ filtered: all, all, rooms, mode, recentIds: [], finishedIds: ['a'] }).map((i) => i.type);
    expect(of('project')[0]).toBe('finished');
    expect(of('activity')).not.toContain('finished');
  });

  it('Recent activity view: one flat list, no frames', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'activity', recentIds: ['a'] });
    expect(items.every((i) => i.type === 'session')).toBe(true);
    expect(items).toHaveLength(4);
  });

  it('Projects view: one frame per project directory and no rooms, under RECENT', () => {
    const list = [s('a', { projectPath: '/w/app' }), s('b', { projectPath: '/w/app' }), s('c', { projectPath: '' })];
    const items = buildStripItems({ filtered: list, all: list, rooms, mode: 'project', recentIds: ['a'] });
    expect(items.map((i) => i.type)).toEqual(['recent', 'project', 'session']);
    expect(items[0].type === 'recent' && ids(items[0].sessions)).toEqual(['a']);
    expect(items[1].type === 'project' && ids(items[1].group.sessions)).toEqual(['a', 'b']);
  });

  it('Projects view: no RECENT when nothing is recent', () => {
    const list = [s('a', { projectPath: '/w/app' })];
    const items = buildStripItems({ filtered: list, all: list, rooms, mode: 'project', recentIds: [] });
    expect(items.map((i) => i.type)).toEqual(['project']);
  });

  it('the room filter narrows the list, RECENT included', () => {
    const filtered = filterByRooms(all, new Set(['R2']), rooms);
    expect(ids(filtered)).toEqual(['c']);
    const items = buildStripItems({ filtered, all, rooms, mode: 'room', recentIds: ['d', 'c'] });
    expect(items[0].type === 'recent' && ids(items[0].sessions)).toEqual(['c']);
  });
});

describe('buildStripItems — the PINNED frame', () => {
  const all = [s('a', { pinned: true }), s('b'), s('c', { pinned: true }), s('d')];
  const rooms = [room('R1', ['a', 'b']), room('R2', ['c'])];

  it('goes first, above RECENT, and lists the pinned sessions in strip order', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: ['d'], showPinned: true });
    expect(items.map((i) => i.type)).toEqual(['pinned', 'recent', 'room', 'room', 'session']);
    expect(items[0].type === 'pinned' && ids(items[0].sessions)).toEqual(['a', 'c']);
  });

  it('leaves each pinned session in its own room too', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [], showPinned: true });
    expect(items[1].type === 'room' && ids(items[1].sessions)).toEqual(['a', 'b']);
  });

  it('is absent unless asked for: the phone never asks', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [] });
    expect(items.some((i) => i.type === 'pinned')).toBe(false);
  });

  it('is absent when nothing is pinned', () => {
    const none = [s('b'), s('d')];
    const items = buildStripItems({ filtered: none, all: none, rooms, mode: 'room', recentIds: [], showPinned: true });
    expect(items.some((i) => i.type === 'pinned')).toBe(false);
  });

  it('is absent in the activity view', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'activity', recentIds: [], showPinned: true });
    expect(items.some((i) => i.type === 'pinned')).toBe(false);
  });

  describe('in the Projects view', () => {
    const paths = [s('a', { pinned: true, projectPath: '/w/app' }), s('b', { projectPath: '/w/app' }), s('c', { pinned: true, projectPath: '/w/site' }), s('d', { projectPath: '' })];

    it('goes above RECENT and the project frames, pinned sessions from every project in strip order', () => {
      const items = buildStripItems({ filtered: paths, all: paths, rooms, mode: 'project', recentIds: ['d'], showPinned: true });
      expect(items.map((i) => i.type)).toEqual(['pinned', 'recent', 'project', 'project', 'session']);
      expect(items[0].type === 'pinned' && ids(items[0].sessions)).toEqual(['a', 'c']);
    });

    it('leaves each pinned session in its project frame too', () => {
      const items = buildStripItems({ filtered: paths, all: paths, rooms, mode: 'project', recentIds: [], showPinned: true });
      expect(items[1].type === 'project' && ids(items[1].group.sessions)).toEqual(['a', 'b']);
    });

    it('obeys the Pinned room toggle', () => {
      const items = buildStripItems({ filtered: paths, all: paths, rooms, mode: 'project', recentIds: [], showPinned: false });
      expect(items.some((i) => i.type === 'pinned')).toBe(false);
    });

    it('follows the room filter', () => {
      const filtered = filterByRooms(paths, new Set(['R2']), rooms);
      const items = buildStripItems({ filtered, all: paths, rooms, mode: 'project', recentIds: [], showPinned: true });
      expect(items[0].type === 'pinned' && ids(items[0].sessions)).toEqual(['c']);
    });

    it('is skipped by the swipe order, as RECENT is: their sessions stay in their project frames', () => {
      const items = buildStripItems({ filtered: paths, all: paths, rooms, mode: 'project', recentIds: ['b'], showPinned: true });
      expect(stripSessionOrder(items)).toEqual(['a', 'b', 'c', 'd']);
    });
  });

  it('follows the room filter', () => {
    const filtered = filterByRooms(all, new Set(['R2']), rooms);
    const items = buildStripItems({ filtered, all, rooms, mode: 'room', recentIds: [], showPinned: true });
    expect(items[0].type === 'pinned' && ids(items[0].sessions)).toEqual(['c']);
  });
});

describe('buildStripItems — the CENTRAL frame', () => {
  const G = { centralId: 'c1', kind: 'global', scopeRef: null } as const;
  const all = [s('a', { pinned: true }), s('b', { central: { ...G } }), s('c', { central: { ...G, centralId: 'c2' } }), s('d')];
  const rooms = [room('R1', ['a', 'b']), room('R2', ['c'])];

  it('goes first, above PINNED and RECENT, and lists the central sessions in strip order', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: ['d'], showPinned: true, showCentral: true });
    expect(items.map((i) => i.type)).toEqual(['central', 'pinned', 'recent', 'room', 'room', 'session']);
    expect(items[0].type === 'central' && ids(items[0].sessions)).toEqual(['b', 'c']);
  });

  it('leaves each central in its own room too', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [], showCentral: true });
    expect(items[1].type === 'room' && ids(items[1].sessions)).toEqual(['a', 'b']);
  });

  it('is absent unless asked for: the phone never asks', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [] });
    expect(items.some((i) => i.type === 'central')).toBe(false);
  });

  it('is absent when no session is a central', () => {
    const none = [s('a'), s('d')];
    const items = buildStripItems({ filtered: none, all: none, rooms, mode: 'room', recentIds: [], showCentral: true });
    expect(items.some((i) => i.type === 'central')).toBe(false);
  });

  it.each(['activity', 'project'] as const)('is absent in the %s view', (mode) => {
    const items = buildStripItems({ filtered: all, all, rooms, mode, recentIds: [], showCentral: true });
    expect(items.some((i) => i.type === 'central')).toBe(false);
  });

  it('follows the room filter', () => {
    const filtered = filterByRooms(all, new Set(['R2']), rooms);
    const items = buildStripItems({ filtered, all, rooms, mode: 'room', recentIds: [], showCentral: true });
    expect(items[0].type === 'central' && ids(items[0].sessions)).toEqual(['c']);
  });

  it('is skipped by the swipe order: its sessions stay in their rooms', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [], showCentral: true });
    expect(stripSessionOrder(items)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('stripSessionOrder — the swipe order', () => {
  it('walks the frames as drawn, skips RECENT (its sessions stay in their rooms), and lists each session once', () => {
    const all = [s('a'), s('b'), s('c'), s('d')];
    const rooms = [room('R1', ['b', 'c'])];
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: ['d', 'b'] });
    expect(stripSessionOrder(items)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('skips PINNED too: its sessions stay in their rooms', () => {
    const all = [s('a', { pinned: true }), s('b'), s('c', { pinned: true })];
    const rooms = [room('R1', ['b', 'c'])];
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [], showPinned: true });
    expect(stripSessionOrder(items)).toEqual(['b', 'c', 'a']);
  });

  it('counts a folded room: folding hides cards, not sessions', () => {
    const all = [s('a'), s('b')];
    const items = buildStripItems({ filtered: all, all, rooms: [room('R1', ['b'], { collapsed: true })], mode: 'room', recentIds: [] });
    expect(stripSessionOrder(items)).toEqual(['b', 'a']);
  });
});

describe('neighbourSession', () => {
  const order = ['a', 'b', 'c'];
  it('steps forward and back', () => {
    expect(neighbourSession(order, 'b', 1)).toBe('c');
    expect(neighbourSession(order, 'b', -1)).toBe('a');
  });
  it('stops at either end rather than wrapping', () => {
    expect(neighbourSession(order, 'c', 1)).toBeNull();
    expect(neighbourSession(order, 'a', -1)).toBeNull();
  });
  it('a session not in the list steps onto the first or last', () => {
    expect(neighbourSession(order, 'x', 1)).toBe('a');
    expect(neighbourSession(order, 'x', -1)).toBe('c');
    expect(neighbourSession([], 'x', 1)).toBeNull();
  });
});

describe('filterBySearch (the strip search box)', () => {
  const list = [
    s('a', { title: 'AASC Enhancement', projectName: 'agent-manager', projectPath: '/w/agent-manager' }),
    s('b', { title: 'Exmouth 3D', projectName: 'exmouth', remark: 'waiting on review' }),
    s('c', { title: 'Playroom 1', projectName: 'playroom' }),
    s('d', { title: '', projectName: 'kason-monitor', projectPath: '/w/kason-monitor' }),
  ];
  const numbers = new Map([['a', 1], ['b', 3], ['c', 12], ['d', 4]]);
  const labels: Record<string, string> = { c: 'urgent' };
  const find = (q: string) =>
    ids(filterBySearch(list, q, { numberOf: (id) => numbers.get(id), labelOf: (id) => labels[id] }));

  it('an empty or all-space query lists everything, in order', () => {
    expect(find('')).toEqual(['a', 'b', 'c', 'd']);
    expect(find('   ')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('matches the title, project, path, remark and label, ignoring case', () => {
    expect(find('enhance')).toEqual(['a']);
    expect(find('EXMOUTH')).toEqual(['b']);
    expect(find('kason-monitor')).toEqual(['d']);
    expect(find('review')).toEqual(['b']);
    expect(find('urgent')).toEqual(['c']);
  });

  it('every word must match somewhere in the same session', () => {
    expect(find('aasc agent')).toEqual(['a']);
    expect(find('aasc exmouth')).toEqual([]);
  });

  it('#N is the card number, exactly', () => {
    expect(find('#1')).toEqual(['a']);
    expect(find('#12')).toEqual(['c']);
    expect(find('#5')).toEqual([]);
  });

  it('a bare number matches the card number or the text', () => {
    // #1 is a; "Playroom 1" holds a 1; #12 is c anyway.
    expect(find('1')).toEqual(['a', 'c']);
    expect(find('3')).toEqual(['b']);
    expect(find('4')).toEqual(['d']);
  });

  it('returns the same array when nothing is typed', () => {
    expect(filterBySearch(list, '', { numberOf: () => undefined, labelOf: () => undefined })).toBe(list);
  });
});

describe('sub-rooms in the strip (Dec 14 2026)', () => {
  const all = [s('a'), s('b'), s('c'), s('d')];
  const rooms = [
    room('P', ['a'], { listOrder: 0, roomIndex: 0 }),
    room('Q', ['d'], { listOrder: 1, roomIndex: 1 }),
    room('P2', ['c'], { listOrder: 1, parentId: 'P' }),
    room('P1', ['b'], { listOrder: 0, parentId: 'P', color: '#123456' }),
  ];

  it('draws sub-rooms right after their parent, in list order, with the parent counting its subtree', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [] });
    const rows = items.filter((i) => i.type === 'room').map((i) => i.type === 'room' && [i.room.id, !!i.sub, i.subtreeCount]);
    expect(rows).toEqual([['P', false, 3], ['P1', true, 1], ['P2', true, 1], ['Q', false, 1]]);
    const p1 = items.find((i) => i.type === 'room' && i.room.id === 'P1');
    const p2 = items.find((i) => i.type === 'room' && i.room.id === 'P2');
    const p = items.find((i) => i.type === 'room' && i.room.id === 'P');
    expect(p1?.type === 'room' && p1.color).toBe('#123456');
    expect(p2?.type === 'room' && p?.type === 'room' && p2.color === p.color).toBe(true);
  });

  it('lists an empty sub-room only where the caller asks for it, under a parent that shows (Dec 15 2026)', () => {
    const withEmpty = [...rooms, room('P0', [], { listOrder: 2, parentId: 'P' }), room('E', [], { listOrder: 9 }), room('E1', [], { parentId: 'E' })];
    const ids = (showEmptySubRoom?: (r: { id: string }) => boolean) =>
      buildStripItems({ filtered: all, all, rooms: withEmpty, mode: 'room', recentIds: [], showEmptySubRoom })
        .flatMap((i) => (i.type === 'room' ? [i.room.id] : []));
    expect(ids()).toEqual(['P', 'P1', 'P2', 'Q']);
    expect(ids(() => true)).toEqual(['P', 'P1', 'P2', 'P0', 'Q']);
    expect(ids((r) => r.id !== 'P0')).toEqual(['P', 'P1', 'P2', 'Q']);
  });

  // Dec 17 2026: any depth.
  it('draws every level depth first, each with its depth and subtree count, and shows the chain down to a session', () => {
    const deep = [
      room('T', [], { listOrder: 0, roomIndex: 0 }),
      room('T1', [], { listOrder: 0, parentId: 'T' }),
      room('T11', ['a'], { listOrder: 0, parentId: 'T1' }),
      room('T111', ['b'], { listOrder: 0, parentId: 'T11' }),
      room('T2', ['c'], { listOrder: 1, parentId: 'T' }),
    ];
    const rows = buildStripItems({ filtered: all, all, rooms: deep, mode: 'room', recentIds: [] })
      .flatMap((i) => (i.type === 'room' ? [[i.room.id, i.depth ?? 0, i.subtreeCount]] : []));
    expect(rows).toEqual([['T', 0, 3], ['T1', 1, 2], ['T11', 2, 2], ['T111', 3, 1], ['T2', 1, 1]]);
  });

  it('shows a parent with no sessions of its own when a sub-room has one', () => {
    const items = buildStripItems({ filtered: [s('b')], all, rooms, mode: 'room', recentIds: [] });
    expect(items.filter((i) => i.type === 'room').map((i) => i.type === 'room' && i.room.id)).toEqual(['P', 'P1']);
  });

  it('the room filter on a parent lets its sub-rooms’ sessions through', () => {
    expect(ids(filterByRooms(all, new Set(['P']), rooms))).toEqual(['a', 'b', 'c']);
    expect(ids(filterByRooms(all, new Set(['P1']), rooms))).toEqual(['b']);
  });

  it('stripSessionOrder walks the parent, then its sub-rooms', () => {
    const items = buildStripItems({ filtered: all, all, rooms, mode: 'room', recentIds: [] });
    expect(stripSessionOrder(items)).toEqual(['a', 'b', 'c', 'd']);
  });
});
