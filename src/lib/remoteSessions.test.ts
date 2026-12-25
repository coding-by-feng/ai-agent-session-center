import { describe, it, expect } from 'vitest';
import { matchesRemoteSearch, remoteRooms, remoteSession, remoteTags } from './remoteSessions';
import { displayStatus, limitLabel, PROCEED, ASLEEP, LIMIT, COMPACTING, BACKGROUND } from './sessionStatusStyle';
import { pickActiveNow } from './activeNow';
import type { ComputerSessionRow } from './computersApi';
import type { RemoteSessionSummary } from '@/types/electron';

const NOW = 1_800_000_000_000;
const summary: RemoteSessionSummary = { id: 's1', title: 'Build', status: 'waiting', agent: 'opencode', lastActivityAt: NOW - 5_000 };
const row = (over: Partial<ComputerSessionRow> = {}): ComputerSessionRow => ({
  id: 's1', title: 'Build', status: 'waiting', cli: null, needsYou: false, queueCount: 0, lastActivityAt: NOW - 1_000, pinned: false,
  proceed: false, remark: null, roomPath: null, roomId: null, project: null, request: null, asleep: false, busy: null, usageLimit: null, ...over,
});
const mark = (over: Partial<ComputerSessionRow>) => {
  const now = Date.now();
  return displayStatus(remoteSession(summary, row({ lastActivityAt: now, ...over }), now));
};

describe('remoteSession', () => {
  it('draws from the check alone when that computer’s rows can’t be read', () => {
    expect(remoteSession(summary, null, NOW)).toMatchObject({ sessionId: 's1', title: 'Build', cliSource: 'opencode', pinned: false, lastActivityAt: NOW - 5_000 });
  });

  it('takes the fresher row, and the folder’s name on either system', () => {
    expect(remoteSession(summary, row({ title: 'Renamed', status: 'working', project: '/w/site/' }), NOW)).toMatchObject({ title: 'Renamed', status: 'working', projectName: 'site' });
    expect(remoteSession(summary, row({ project: 'C:\\work\\app' }), NOW).projectName).toBe('app');
  });

  it('shows every mark the local card shows', () => {
    expect(mark({ proceed: true })).toBe(PROCEED);
    expect(mark({ asleep: true })).toBe(ASLEEP);
    expect(mark({ busy: 'compacting' })).toBe(COMPACTING);
    expect(mark({ busy: 'background' })).toBe(BACKGROUND);
    expect(mark({ usageLimit: 'Limit reached · resets 1:30pm' })).toBe(LIMIT);
    expect(limitLabel(remoteSession(summary, row({ usageLimit: 'Limit reached · resets 1:30pm' }), NOW).interruption)).toContain('1:30pm');
  });

  it('is ranked by when it last worked', () => {
    const at = (id: string, lastActivityAt: number) => remoteSession({ ...summary, id }, row({ id, status: 'approval', lastActivityAt }), NOW);
    const quiet = remoteSession(summary, row(), NOW);
    expect(pickActiveNow([at('a', NOW), quiet, at('b', NOW - 9)], NOW).map((s) => s.sessionId).sort()).toEqual(['a', 'b']);
  });
});

describe('remoteRooms', () => {
  it('keeps that computer’s order, nesting and colours, and files each session in its room', () => {
    const rooms = remoteRooms({ s1: row({ roomId: 'it' }) }, [
      { id: 'z', name: 'Zed', parentId: null, color: '#4a9eff' }, { id: 'it', name: 'IT', parentId: 'z', color: null },
    ]);
    expect(rooms.map((r) => [r.name, r.listOrder, r.parentId, r.color, r.sessionIds])).toEqual([
      ['Zed', 0, undefined, '#4a9eff', []], ['IT', 1, 'z', undefined, ['s1']],
    ]);
  });

  it('an older computer: one room per id its rows name, by whole path, A to Z', () => {
    const rooms = remoteRooms({
      a: row({ id: 'a', roomId: 'r2', roomPath: 'Post' }), b: row({ id: 'b', roomId: 'r1', roomPath: 'Lessons › IT' }), c: row({ id: 'c' }),
    }, undefined);
    expect(rooms.map((r) => [r.name, r.sessionIds])).toEqual([['Lessons › IT', ['b']], ['Post', ['a']]]);
  });
});

describe('what another computer sends is checked', () => {
  it('takes only a room colour, and undoes a loop of parents', () => {
    const rooms = remoteRooms({}, [
      { id: 'a', name: 'A', parentId: 'b', color: 'url(https://evil.example/x.png)' }, { id: 'b', name: 'B', parentId: 'a', color: '#4a9eff' },
    ]);
    expect(rooms.map((r) => r.color)).toEqual([undefined, '#4a9eff']);
    expect(rooms.some((r) => !r.parentId)).toBe(true);
  });
});

describe('remoteTags', () => {
  const control = (rows: ComputerSessionRow[]) => ({ rows: Object.fromEntries(rows.map((r) => [r.id, r])), rooms: [{ id: 'it', name: 'IT', parentId: null, color: null }] });
  const chosen = { rooms: new Set(['it']), projects: new Set<string>() };
  const both = [summary, { ...summary, id: 's2' }];
  const ids = (t: ReturnType<typeof remoteTags>) => t.shown.map((s) => s.id);

  it('leaves the chosen room’s sessions', () => {
    expect(ids(remoteTags(both, control([row({ roomId: 'it' }), row({ id: 's2' })]), chosen, [], NOW))).toEqual(['s1']);
  });
  it('a chosen room that is gone, or rows that can’t be read, filter nothing: no chip is left to clear', () => {
    expect(ids(remoteTags(both, { ...control([row(), row({ id: 's2' })]), rooms: [] }, chosen, [], NOW))).toEqual(['s1', 's2']);
    expect(ids(remoteTags(both, undefined, { ...chosen, projects: new Set(['x']) }, [], NOW))).toEqual(['s1', 's2']);
  });
});

describe('matchesRemoteSearch', () => {
  it('needs every word, in the name, folder or remark', () => {
    const r = row({ project: '/w/Site', remark: 'ship friday' });
    expect(matchesRemoteSearch(summary, r, 'build site')).toBe(true);
    expect(matchesRemoteSearch(summary, r, 'friday')).toBe(true);
    expect(matchesRemoteSearch(summary, r, 'build monday')).toBe(false);
    expect(matchesRemoteSearch(summary, null, 'site')).toBe(false);
  });
});
