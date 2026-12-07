// Which paired computer's session the panel shows, and when opening one of this computer's leaves it (Dec 3 2026).
import { describe, it, expect, beforeEach } from 'vitest';
import { leavesRemoteView, useRemoteViewStore } from './remoteViewStore';
import { useSessionStore } from './sessionStore';

const VIEW = { computerId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', computerName: 'Studio', sessionId: 's1' };

describe('leavesRemoteView', () => {
  const sessions = new Map();
  const base = { selectedSessionId: 'a', recentSelectedIds: ['a'], sessions };

  it('opening any of this computer\'s sessions leaves it, the one already open included', () => {
    expect(leavesRemoteView({ ...base, recentSelectedIds: ['a'] }, base)).toBe(true);
    expect(leavesRemoteView({ ...base, selectedSessionId: 'b', recentSelectedIds: ['b', 'a'] }, base)).toBe(true);
  });

  it('closing the panel (deselect) leaves it; a removal or re-key (new sessions map) does not', () => {
    expect(leavesRemoteView({ ...base, selectedSessionId: null }, base)).toBe(true);
    expect(leavesRemoteView({ ...base, selectedSessionId: null }, { ...base, selectedSessionId: null })).toBe(false);
    expect(leavesRemoteView({ ...base, recentSelectedIds: [], sessions: new Map() }, base)).toBe(false);
    expect(leavesRemoteView({ ...base }, base)).toBe(false);
  });
});

describe('useRemoteViewStore', () => {
  beforeEach(() => {
    useRemoteViewStore.setState({ shown: null });
    useSessionStore.setState({ selectedSessionId: null, recentSelectedIds: [] });
  });

  it('selectSession clears a shown remote session, even for the session already open', () => {
    useSessionStore.getState().selectSession('a');
    useRemoteViewStore.getState().show(VIEW);
    expect(useRemoteViewStore.getState().shown).toEqual(VIEW);
    useSessionStore.getState().selectSession('a');
    expect(useRemoteViewStore.getState().shown).toBeNull();
  });

  it('deselectSession clears it; other session-store writes leave it', () => {
    useSessionStore.getState().selectSession('a');
    useRemoteViewStore.getState().show(VIEW);
    useSessionStore.setState({ sessions: new Map() });
    expect(useRemoteViewStore.getState().shown).toEqual(VIEW);
    useSessionStore.getState().deselectSession();
    expect(useRemoteViewStore.getState().shown).toBeNull();
  });
});
