// test/sessionFamilyStore.test.ts — the session_family table (Dec 23 2026, server/sessionFamily.ts): one link per child,
// the first creator wins, both ends follow a re-key, and a remote device sees a link only when it can see the parent.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  createSessionFamilyStore, installSessionFamily, recordFamilyLink, familyLinkOf, moveFamily, removeFamily, familyWouldLoop,
  type SessionFamilyStore,
} from '../server/sessionFamily.js';
import { withRemoteFamily } from '../server/sessionVisibility.js';

let db: Database.Database;
let store: SessionFamilyStore;
beforeEach(() => {
  db = new Database(':memory:');
  store = createSessionFamilyStore(db);
  installSessionFamily(store);
});
afterEach(() => {
  installSessionFamily(null);
  db.close();
});

const link = (parent: string, via: 'fork' | 'worker' = 'fork') => ({ sessionId: parent, centralId: null, at: 5, via });

describe('session_family', () => {
  it('keeps the first link for a child and never a self-link', () => {
    recordFamilyLink('B', link('A'));
    recordFamilyLink('B', link('Z', 'worker'));
    recordFamilyLink('C', link('C'));
    expect(familyLinkOf(['B'])).toEqual({ sessionId: 'A', centralId: null, at: 5, via: 'fork' });
    expect(familyLinkOf(['C'])).toBeNull();
  });

  it('reads by the first id that has a link (the card’s own, then its conversation’s)', () => {
    recordFamilyLink('old-conv', link('A'));
    expect(familyLinkOf(['term-1', null, 'old-conv'])?.sessionId).toBe('A');
  });

  it('a re-key moves the child row and repoints every child that names it (A → B → C)', () => {
    recordFamilyLink('term-b', link('term-a'));
    recordFamilyLink('term-c', link('term-b'));
    moveFamily('term-b', 'real-b');
    expect(familyLinkOf(['real-b'])?.sessionId).toBe('term-a');
    expect(familyLinkOf(['term-b'])).toBeNull();
    expect(familyLinkOf(['term-c'])?.sessionId).toBe('real-b');
    moveFamily('term-a', 'real-a');
    expect(familyLinkOf(['real-b'])?.sessionId).toBe('real-a');
  });

  it('a re-key onto the parent’s own id drops the link instead of naming itself', () => {
    recordFamilyLink('term-b', link('real-a'));
    moveFamily('term-b', 'real-a');
    expect(familyLinkOf(['real-a'])).toBeNull();
  });

  it('a delete removes only that child’s row', () => {
    recordFamilyLink('B', link('A'));
    recordFamilyLink('C', link('B'));
    removeFamily('B');
    expect(familyLinkOf(['B'])).toBeNull();
    expect(familyLinkOf(['C'])?.sessionId).toBe('B');
  });

  it('survives a restart: a second store over the same database reads it back', () => {
    recordFamilyLink('B', link('A'));
    expect(createSessionFamilyStore(db).get('B')?.sessionId).toBe('A');
  });

  it('is a quiet no-op with no database', () => {
    installSessionFamily(null);
    expect(() => recordFamilyLink('B', link('A'))).not.toThrow();
    expect(familyLinkOf(['B'])).toBeNull();
  });
});

describe('withRemoteFamily', () => {
  const card = { sessionId: 'B', remoteVisible: true, openedBy: link('A') } as const;
  it('keeps the link when the remote device can see the parent, strips it otherwise', () => {
    expect(withRemoteFamily(card, () => true).openedBy).toEqual(link('A'));
    expect('openedBy' in withRemoteFamily(card, () => false)).toBe(false);
  });

  it('a fork or popup also loses its origin, which names the same parent', () => {
    const fork = { ...card, originSessionId: 'A' };
    const out = withRemoteFamily(fork, () => false);
    expect('originSessionId' in out).toBe(false);
    expect(withRemoteFamily(fork, () => true).originSessionId).toBe('A');
  });
});

describe('familyWouldLoop', () => {
  const parents: Record<string, string> = { B: 'A', C: 'B' };
  it('refuses a link whose parent already descends from the child', () => {
    expect(familyWouldLoop('A', 'C', (id) => parents[id])).toBe(true);
    expect(familyWouldLoop('D', 'C', (id) => parents[id])).toBe(false);
    expect(familyWouldLoop('A', null, (id) => parents[id])).toBe(false);
  });
});
