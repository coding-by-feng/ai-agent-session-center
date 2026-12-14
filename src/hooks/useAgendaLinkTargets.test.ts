// What the agenda's Link session picker offers (Dec 8 2026): this computer's sessions, then each paired computer's
// shared sessions from the strip's cached checks, grouped by computer; what a picked option links.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENDA_LINK_REMOTE_MAX_AGE_MS, linkOptions, linkOptionValue, linkTargetFor, remoteLinkGroups, remoteLinkedSession,
  type AgendaLinkTargets,
} from './useAgendaLinkTargets';
import type { RemoteComputer, RemoteComputerCheck, RemoteSessionSummary } from '@/types/electron';

const NOW = 10_000_000;
const computer = (id: string, name: string): RemoteComputer => ({ id, name, status: 'active' }) as RemoteComputer;
const summary = (id: string, title: string): RemoteSessionSummary => ({ id, title, status: 'waiting', agent: 'claude', lastActivityAt: NOW });
const online = (sessions: RemoteSessionSummary[]): RemoteComputerCheck =>
  ({ state: 'online', via: 'lan', sharedSessions: sessions.length, needsYou: 0, sessions, message: null }) as RemoteComputerCheck;

const computers = [computer('air', 'MacBook-Air'), computer('box', 'Linux box')];
const checks = {
  air: { check: online([summary('s1', 'Exmouth Development'), summary('s2', 'Exmouth Tests')]), at: NOW - 10 * 60_000 },
  box: { check: online([summary('b1', 'Nightly build')]), at: NOW - AGENDA_LINK_REMOTE_MAX_AGE_MS - 1 },
};

describe('remoteLinkGroups', () => {
  it('groups each computer\'s shared sessions, leaves out stale checks and what is linked already', () => {
    const groups = remoteLinkGroups(computers, checks, NOW, new Set([linkOptionValue('s2', 'air')]));
    expect(groups).toEqual([{ computerId: 'air', computerName: 'MacBook-Air', sessions: [{ id: 's1', name: 'Exmouth Development' }] }]);
  });

  it('a local link with the same id does not hide the other computer\'s session', () => {
    expect(remoteLinkGroups(computers, checks, NOW, new Set([linkOptionValue('s1')]))[0].sessions.map((s) => s.id)).toEqual(['s1', 's2']);
  });
});

describe('linkOptions / linkTargetFor', () => {
  const targets: AgendaLinkTargets = {
    local: [{ id: 's1', name: 'AASC Codex', project: 'agent-manager' }],
    remote: [{ computerId: 'air', computerName: 'MacBook-Air', sessions: [{ id: 's1', name: 'Exmouth Development' }] }],
  };

  it('lists this computer\'s sessions first, then one group per other computer', () => {
    expect(linkOptions(targets)).toEqual([
      { value: 'local:s1', label: 'AASC Codex · agent-manager', group: 'This computer' },
      { value: 'remote:air:s1', label: 'Exmouth Development', group: 'MacBook-Air' },
    ]);
  });

  it('with no other computer, the list is as before: no groups', () => {
    expect(linkOptions({ ...targets, remote: [] })).toEqual([{ value: 'local:s1', label: 'AASC Codex · agent-manager' }]);
  });

  it('a picked option links that session, with its computer for another computer\'s', () => {
    expect(linkTargetFor(targets, 'local:s1')).toEqual({ sessionId: 's1', title: 'AASC Codex' });
    expect(linkTargetFor(targets, 'remote:air:s1')).toEqual({ sessionId: 's1', title: 'Exmouth Development', computerId: 'air', computer: 'MacBook-Air' });
    expect(linkTargetFor(targets, '')).toBeNull();
    expect(linkTargetFor(targets, 'remote:box:s1')).toBeNull();
  });
});

describe('remoteLinkedSession', () => {
  const remotes = (window as { electronAPI?: unknown }).electronAPI;
  beforeEach(() => { (window as { electronAPI?: unknown }).electronAPI = { remotes: {} }; });
  afterEach(() => { (window as { electronAPI?: unknown }).electronAPI = remotes; });

  it('finds a linked session the last check still lists, with its name there now', () => {
    expect(remoteLinkedSession(computers, checks, NOW, 'air', 's2')).toEqual({ title: 'Exmouth Tests', computerName: 'MacBook-Air' });
  });

  it('is null when the computer was not checked lately, no longer lists it, or this window reaches no computer', () => {
    expect(remoteLinkedSession(computers, checks, NOW, 'box', 'b1')).toBeNull();
    expect(remoteLinkedSession(computers, checks, NOW, 'air', 'gone')).toBeNull();
    (window as { electronAPI?: unknown }).electronAPI = undefined;
    expect(remoteLinkedSession(computers, checks, NOW, 'air', 's2')).toBeNull();
  });
});
