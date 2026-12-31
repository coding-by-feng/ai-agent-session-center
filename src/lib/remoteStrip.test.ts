import { describe, it, expect } from 'vitest';
import {
  buildRemoteFrames, frameAge, readComputerFilter, resolveComputerFilter, showsLocal, frameSummary,
} from './remoteStrip';
import type { RemoteComputer, RemoteComputerCheck, RemoteSessionSummary } from '@/types/electron';

const computer = (id: string, name: string, status: RemoteComputer['status'] = 'active') =>
  ({ id, name, status } as RemoteComputer);
const s = (id: string, title: string, status = 'working'): RemoteSessionSummary =>
  ({ id, title, status, agent: 'claude', lastActivityAt: 1 });
const online = (sessions: RemoteSessionSummary[], needsYou = 0): RemoteComputerCheck =>
  ({ state: 'online', via: 'lan', sharedSessions: sessions.length, needsYou, sessions, message: null });
const OFFLINE: RemoteComputerCheck = { state: 'offline', via: null, sharedSessions: null, needsYou: null, sessions: null, message: 'Nothing answered' };

describe('the Computer filter', () => {
  it('reads what it stored, and anything else as All', () => {
    expect(readComputerFilter('local')).toBe('local');
    expect(readComputerFilter('computer:abc-1')).toBe('computer:abc-1');
    expect(readComputerFilter(null)).toBe('all');
    expect(readComputerFilter('computer:../x')).toBe('all');
    expect(readComputerFilter('nonsense')).toBe('all');
  });

  it('falls back to All when the computer it names is gone', () => {
    expect(resolveComputerFilter('computer:a', ['a', 'b'])).toBe('computer:a');
    expect(resolveComputerFilter('computer:gone', ['a'])).toBe('all');
    expect(resolveComputerFilter('local', [])).toBe('local');
  });

  it('shows this computer\'s own sessions for All and This computer only', () => {
    expect(showsLocal('all')).toBe(true);
    expect(showsLocal('local')).toBe(true);
    expect(showsLocal('computer:a')).toBe(false);
  });
});

describe('buildRemoteFrames', () => {
  const computers = [computer('a', 'Studio'), computer('b', 'Air'), computer('c', 'Old', 'revoked'), computer('d', 'New', 'pending'), computer('e', 'Unchecked')];
  const checks = { a: online([s('1', 'API'), s('2', 'Deploy', 'approval')], 1), b: OFFLINE, c: online([s('9', 'x')]), d: online([s('8', 'y')]) };

  it('gives one frame per allowed computer that has answered, offline ones with no rows', () => {
    const frames = buildRemoteFrames(computers, checks, 'all', '');
    expect(frames.map((f) => [f.id, f.online, f.sessions.length])).toEqual([['a', true, 2], ['b', false, 0]]);
    expect(frames[1].message).toBe('Nothing answered');
  });

  it('shows none for This computer, and only the chosen one for a computer', () => {
    expect(buildRemoteFrames(computers, checks, 'local', '')).toEqual([]);
    expect(buildRemoteFrames(computers, checks, 'computer:b', '').map((f) => f.id)).toEqual(['b']);
  });

  it('leaves out an online computer that shares nothing, unless it is the one chosen', () => {
    const quiet = { a: online([]) };
    expect(buildRemoteFrames([computer('a', 'Studio')], quiet, 'all', '')).toEqual([]);
    expect(buildRemoteFrames([computer('a', 'Studio')], quiet, 'computer:a', '')).toHaveLength(1);
  });

  it('searches remote titles with the strip\'s search, and drops frames left empty', () => {
    const frames = buildRemoteFrames(computers, checks, 'all', 'dep');
    expect(frames.map((f) => [f.id, f.sessions.map((x) => x.id)])).toEqual([['a', ['2']]]);
  });

  it('reads a check from an older main process, which has no sessions, as no rows', () => {
    const old = { a: { state: 'online', via: 'lan', sharedSessions: 3, needsYou: 0, message: null } as RemoteComputerCheck };
    expect(buildRemoteFrames([computer('a', 'Studio')], old, 'all', '')[0]).toMatchObject({ online: true, sessions: [], sharedSessions: 3 });
  });
});

describe('frameSummary', () => {
  it('says how many and how many need you, and only what is known', () => {
    expect(frameSummary({ online: true, sharedSessions: 3, needsYou: 1 })).toBe('3 · 1 needs you');
    expect(frameSummary({ online: true, sharedSessions: 3, needsYou: 0 })).toBe('3');
    expect(frameSummary({ online: true, sharedSessions: 0, needsYou: 0 })).toBe('Nothing shared');
    expect(frameSummary({ online: false, sharedSessions: null, needsYou: null })).toBe('Offline');
    expect(frameSummary({ online: false, unproved: true, sharedSessions: null, needsYou: null })).toBe('Not connected');
  });
});

describe('frameAge', () => {
  it.each([[0, 'now'], [59_000, 'now'], [4 * 60_000, '4m'], [3 * 3_600_000, '3h'], [26 * 3_600_000, '1d'], [Number.NaN, 'now']])('%d ms is %s', (ms, word) => {
    expect(frameAge(ms)).toBe(word);
  });
});
