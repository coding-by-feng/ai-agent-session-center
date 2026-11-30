import { describe, it, expect } from 'vitest';
import { remoteSwitchItems, REMOTE_SWITCH_MAX_AGE_MS } from './sessionSwitchItems';
import type { RemoteComputer, RemoteComputerCheck, RemoteSessionSummary } from '@/types/electron';

const NOW = 1_000_000;

function computer(id: string, name: string, status: RemoteComputer['status'] = 'active'): RemoteComputer {
  return { id, name, status } as RemoteComputer;
}

function summary(id: string, title: string): RemoteSessionSummary {
  return { id, title, status: 'waiting', agent: 'claude', lastActivityAt: NOW - 60_000 };
}

function online(sessions: RemoteSessionSummary[]): RemoteComputerCheck {
  return { state: 'online', via: 'tailnet', sharedSessions: sessions.length, needsYou: 0, sessions, message: null } as RemoteComputerCheck;
}

const offline: RemoteComputerCheck = {
  state: 'offline', via: null, sharedSessions: null, needsYou: null, sessions: null, message: 'no route',
} as RemoteComputerCheck;

describe('remoteSwitchItems', () => {
  it('lists each online computer’s shared sessions in computer order, keeping each check’s order', () => {
    const items = remoteSwitchItems(
      [computer('a', 'Linux box'), computer('b', 'Mac mini')],
      {
        a: { check: online([summary('a1', 'Nightly build'), summary('a2', 'Scraper fix')]), at: NOW },
        b: { check: online([summary('b1', 'Docs')]), at: NOW },
      },
      NOW,
    );
    expect(items.map((i) => [i.computerName, i.session.id])).toEqual([
      ['Linux box', 'a1'], ['Linux box', 'a2'], ['Mac mini', 'b1'],
    ]);
    expect(items.every((i) => i.kind === 'remote')).toBe(true);
  });

  it('leaves out offline, unchecked, not-allowed and stale computers', () => {
    const items = remoteSwitchItems(
      [computer('off', 'Off'), computer('none', 'Never checked'), computer('pend', 'Pending', 'pending'), computer('old', 'Old'), computer('ok', 'Ok')],
      {
        off: { check: offline, at: NOW },
        pend: { check: online([summary('p1', 'P')]), at: NOW },
        old: { check: online([summary('o1', 'O')]), at: NOW - REMOTE_SWITCH_MAX_AGE_MS - 1 },
        ok: { check: online([summary('k1', 'K')]), at: NOW - REMOTE_SWITCH_MAX_AGE_MS },
      },
      NOW,
    );
    expect(items.map((i) => i.session.id)).toEqual(['k1']);
  });

  it('is empty with no computers', () => {
    expect(remoteSwitchItems([], {}, NOW)).toEqual([]);
  });
});
