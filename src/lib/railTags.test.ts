// railTags.test.ts — the rail's tag cloud (Dec 24 2026): room and project chips with counts, their order, the
// two-line fold and when the cloud hides.
import { describe, it, expect } from 'vitest';
import {
  filterByProjects,
  foldChips,
  projectTagChips,
  railFilterNames,
  railTagLines,
  roomTagChips,
  showsRailTagCloud,
} from './railTags';
import type { Room } from '@/types/room';
import type { Session } from '@/types/session';

const session = (sessionId: string, projectPath = `/w/${sessionId}`, over: Partial<Session> = {}): Session =>
  ({ sessionId, status: 'idle', projectPath, ...over }) as Session;

const room = (id: string, name: string, sessionIds: string[], over: Partial<Room> = {}): Room =>
  ({ id, name, sessionIds, collapsed: false, createdAt: 0, ...over }) as Room;

describe('roomTagChips', () => {
  it('lists rooms in list order (listOrder, then roomIndex), never by roomIndex alone', () => {
    const rooms = [
      room('a', 'Alpha', ['s1'], { roomIndex: 0, listOrder: 2 }),
      room('b', 'Beta', ['s2'], { roomIndex: 1, listOrder: 0 }),
      room('c', 'Gamma', ['s3'], { roomIndex: 2, listOrder: 1 }),
    ];
    const chips = roomTagChips(rooms, [session('s1'), session('s2'), session('s3')], new Set());
    expect(chips.map((c) => c.label)).toEqual(['Beta', 'Gamma', 'Alpha']);
  });

  it('puts each sub-room right after its parent, and a parent counts its sub-rooms (as the room filter shows them)', () => {
    const rooms = [
      room('p', 'Exmouth', ['s1'], { listOrder: 0 }),
      room('q', 'Other', ['s3'], { listOrder: 1 }),
      room('c', 'Payments', ['s2'], { listOrder: 5, parentId: 'p' }),
    ];
    const chips = roomTagChips(rooms, [session('s1'), session('s2'), session('s3')], new Set());
    expect(chips.map((c) => [c.label, c.count])).toEqual([['Exmouth', 2], ['Payments', 1], ['Other', 1]]);
    expect(chips[1].title).toBe('Exmouth › Payments');
  });

  it('counts only the sessions passed in (the computers shown), so a room with none of them has no chip', () => {
    const rooms = [room('a', 'Alpha', ['s1', 'gone']), room('b', 'Beta', ['elsewhere'])];
    const chips = roomTagChips(rooms, [session('s1')], new Set());
    expect(chips.map((c) => [c.id, c.count])).toEqual([['a', 1]]);
  });

  it('keeps a chosen room with no session, so it can be turned off again', () => {
    const rooms = [room('a', 'Alpha', ['s1']), room('b', 'Beta', [])];
    const chips = roomTagChips(rooms, [session('s1')], new Set(['b']));
    expect(chips.map((c) => [c.id, c.count, c.selected])).toEqual([['a', 1, false], ['b', 0, true]]);
  });

  it('gives a sub-room with no colour of its own its parent’s colour', () => {
    const rooms = [room('p', 'P', ['s1'], { roomIndex: 0, color: '#ff00aa' }), room('c', 'C', ['s2'], { parentId: 'p' })];
    const [parent, child] = roomTagChips(rooms, [session('s1'), session('s2')], new Set());
    expect(child.color).toBe(parent.color);
  });
});

describe('projectTagChips', () => {
  it('one chip per project (host|path), labelled with the directory name, alphabetical, with counts', () => {
    const chips = projectTagChips([
      session('1', '/Users/me/zeta'), session('2', '/Users/me/agent-manager'), session('3', '/Users/me/agent-manager/'),
      session('4', '/srv/zeta', { sshHost: 'box' }), session('5', ''),
    ], new Set());
    expect(chips.map((c) => [c.id, c.label, c.count])).toEqual([
      ['localhost|/Users/me/agent-manager', 'agent-manager', 2],
      ['localhost|/Users/me/zeta', 'zeta', 1],
      ['box|/srv/zeta', 'zeta@box', 1],
    ]);
    expect(chips[0].title).toBe('/Users/me/agent-manager');
  });

  it('follows the order the project frames were moved to', () => {
    const chips = projectTagChips([session('1', '/w/a'), session('2', '/w/b')], new Set(), ['localhost|/w/b']);
    expect(chips.map((c) => c.label)).toEqual(['b', 'a']);
  });

  it('keeps a chosen project with no session at the end, named after its folder', () => {
    const chips = projectTagChips([session('1', '/w/a')], new Set(['localhost|/w/old-one']));
    expect(chips.map((c) => [c.label, c.count, c.selected])).toEqual([['a', 1, false], ['old-one', 0, true]]);
  });
});

describe('filterByProjects', () => {
  const list = [session('1', '/w/a'), session('2', '/w/b'), session('3', '/w/a/'), session('4', '')];
  it('passes everything with no project chosen (the same array)', () => {
    expect(filterByProjects(list, new Set())).toBe(list);
  });
  it('several projects = any of them', () => {
    expect(filterByProjects(list, new Set(['localhost|/w/a', 'localhost|/w/b'])).map((s) => s.sessionId)).toEqual(['1', '2', '3']);
  });
});

describe('showsRailTagCloud', () => {
  const chip = (id: string, selected = false) => ({ id, label: id, title: id, count: 1, selected });
  it('hides with no rooms and only one project', () => {
    expect(showsRailTagCloud([], [chip('p')])).toBe(false);
    expect(showsRailTagCloud([], [])).toBe(false);
  });
  it('shows with any room, or two projects', () => {
    expect(showsRailTagCloud([chip('r')], [chip('p')])).toBe(true);
    expect(showsRailTagCloud([], [chip('p'), chip('q')])).toBe(true);
  });
  it('stays while a chip is on, so the filter can always be cleared', () => {
    expect(showsRailTagCloud([], [chip('p', true)])).toBe(true);
  });
});

describe('railTagLines and foldChips (each row at most two lines)', () => {
  it('counts wrapped lines with the gap between chips', () => {
    expect(railTagLines([50, 50, 50], 104, 4)).toBe(2); // 50+4+50 = 104 fits, the third wraps
    expect(railTagLines([50, 50, 50], 103, 4)).toBe(3);
    expect(railTagLines([], 100, 4)).toBe(0);
  });

  it('a chip wider than the row takes one line of its own (it ellipsises)', () => {
    expect(railTagLines([400, 20], 100, 4)).toBe(2);
  });

  it('shows everything when it fits in two lines', () => {
    expect(foldChips([60, 60, 60, 60], 130, 4, 40)).toBe(4);
  });

  it('folds the rest into "+N", keeping room for it on the second line', () => {
    // 2 per line at 130px: 6 chips need 3 lines. Line 2 must hold one chip and the 40px "+N" (60+4+40 = 104).
    expect(foldChips([60, 60, 60, 60, 60, 60], 130, 4, 40)).toBe(3);
    // A wider "+N" that cannot share line 2 with a chip leaves line 2 to "+N" alone.
    expect(foldChips([60, 60, 60, 60, 60, 60], 130, 4, 80)).toBe(2);
  });

  it('shows everything while the width is unknown (not laid out yet)', () => {
    expect(foldChips([60, 60, 60], 0, 4, 40)).toBe(3);
  });
});

describe('railFilterNames', () => {
  it('names the chosen rooms, then the chosen projects', () => {
    const r = [{ id: 'r1', label: 'XCLAUDE', title: '', count: 1, selected: true }, { id: 'r2', label: 'Other', title: '', count: 1, selected: false }];
    const p = [{ id: 'p1', label: 'agent-manager', title: '', count: 2, selected: true }];
    expect(railFilterNames(r, p)).toEqual(['XCLAUDE', 'agent-manager']);
  });
});
