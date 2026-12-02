// test/sessionLaunch.test.ts — what AASC keeps of how a session ran, for a resume of its history row: on node:sqlite,
// never the real database.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSessionLaunchStore, installSessionLaunch, noteSessionLaunch, sessionLaunchOf, type SessionLaunchStore } from '../server/sessionLaunch.js';
import { stableIdOf } from '../server/stableIds.js';
import { makeSession } from './mcp/toolHarness.js';

let db: DatabaseSync;
let store: SessionLaunchStore;
/** A claim after a restart: the run before is what it restores. */
const claim = (id: string, terminalId: string): string | null => {
  store = createSessionLaunchStore(db as never);
  return store.claimRestored(id, terminalId);
};
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  store = createSessionLaunchStore(db as never);
});
afterEach(() => {
  installSessionLaunch(null);
  db.close();
});

describe('the launch record', () => {
  it('is null for a session that has none, and again after it is removed', () => {
    expect(store.get('s1')).toBeNull();
    store.save(makeSession('s1'));
    expect(store.get('s1')).toMatchObject({ kind: 'session', handsOff: false, permissionMode: null });
    store.remove('s1');
    expect(store.get('s1')).toBeNull();
  });

  it.each([
    ['central', { central: { centralId: 'c', kind: 'global', scopeRef: null } }],
    ['popup', { isFloating: true }],
    ['subagent', { isSubagent: true }],
    ['ssh', { sshHost: 'box.example' }],
    ['session', { sshHost: 'localhost', source: 'ssh' }],
    ['session', { isFork: true }],
  ])('%s: its kind is read from the card, not from its source', (kind, over) => {
    store.save(makeSession('s1', over as never));
    expect(store.get('s1')?.kind).toBe(kind);
  });

  it('a central, a popup or an SSH session stays one, whatever a later card of it says', () => {
    store.save(makeSession('s1', { central: { centralId: 'c', kind: 'global', scopeRef: null } } as never));
    store.save(makeSession('s1'));
    expect(store.get('s1')?.kind).toBe('central');
  });

  it('hands-off and the mode follow the card', () => {
    store.save(makeSession('s1', { handsOff: true, permissionMode: 'plan' }));
    expect(store.get('s1')).toMatchObject({ kind: 'session', handsOff: true, permissionMode: 'plan' });
    store.save(makeSession('s1', { permissionMode: 'auto' }));
    // A card that never knew of the mark (an external one, a twin, an old restore) does not lift it: only the person does.
    expect(store.get('s1')).toMatchObject({ kind: 'session', handsOff: true, permissionMode: 'auto' });
    store.setHandsOff(makeSession('s1'), false);
    expect(store.get('s1')?.handsOff).toBe(false);
    // A card that does not say keeps the mode it last ran in.
    store.save(makeSession('s1'));
    expect(store.get('s1')?.permissionMode).toBe('auto');
  });

  it('moves with a re-keyed session, the stricter of two records kept', () => {
    store.save(makeSession('term-1', { handsOff: true }));
    store.move('term-1', 'real');
    expect([store.get('term-1'), store.get('real')]).toEqual([null, expect.objectContaining({ kind: 'session', handsOff: true, permissionMode: null })]);
    store.save(makeSession('term-2', { isFloating: true, handsOff: true }));
    store.save(makeSession('real2', { permissionMode: 'plan' }));
    store.move('term-2', 'real2');
    expect(store.get('real2')).toMatchObject({ kind: 'popup', handsOff: true, permissionMode: 'plan' });
    store.move('nothing', 'real2');
    expect(store.get('real2')?.kind).toBe('popup');
  });

  it('a restored card still under its terminal’s id writes to its conversation’s record too, both ways', () => {
    const card = makeSession('term-9', { launchResumeId: 'real9', handsOff: true });
    store.setHandsOff(card, true);
    expect(store.get('real9')?.handsOff).toBe(true);
    store.setHandsOff(makeSession('term-9', { launchResumeId: 'real9' }), false);
    expect([store.get('term-9')?.handsOff, store.get('real9')?.handsOff]).toEqual([false, false]);
    store.save(makeSession('term-9', { launchResumeId: 'real9', isFloating: true }));
    expect(store.get('real9')?.kind).toBe('popup');
    // A card that has its own id only resumed the other one: a fork, say. That one's record is not its to write.
    store.save(makeSession('own', { launchResumeId: 'other', handsOff: true }));
    expect(store.get('other')).toBeNull();
  });

  it('is kept through a new run on the same file', () => {
    store.save(makeSession('s1', { handsOff: true }));
    expect(createSessionLaunchStore(db as never).get('s1')?.handsOff).toBe(true);
  });
});

describe('the installed store', () => {
  it('does nothing without one, and a store that fails never stops the caller', () => {
    noteSessionLaunch(makeSession('s1'));
    // No store is not "no record".
    expect(() => sessionLaunchOf('s1')).toThrow();
    installSessionLaunch(store);
    noteSessionLaunch(makeSession('s1'));
    expect(sessionLaunchOf('s1')?.kind).toBe('session');
    const boom = (): never => { throw new Error('x'); };
    installSessionLaunch({ save: boom, get: boom, setHandsOff: boom, move: boom, opened: boom, byStableId: boom, stableIdOf: boom, claimRestored: boom, disown: boom, closed: boom, remove: boom });
    expect(() => noteSessionLaunch(makeSession('s1'))).not.toThrow();
    // Not "no record": what cannot be read must not pass for a session nobody marked.
    expect(() => sessionLaunchOf('s1')).toThrow();
  });
});

describe('a central’s worker: its stable id and owner', () => {
  const worker = (id: string, terminalId: string, over = {}) => makeSession(id, { terminalId, ...over });
  const opened = (): string => {
    store.save(worker('term-1', 'term-1'));
    return store.opened('term-1', 'c1');
  };

  it('gets a stable id that follows its card to the conversation’s id and back', () => {
    const ref = opened();
    expect(ref).toMatch(/^W-[0-9a-z]{8}$/);
    store.move('term-1', 'conv');
    store.save(worker('conv', 'term-1'));
    expect(store.byStableId(ref)).toBe('conv');
    expect(store.stableIdOf(worker('term-2', 'term-2', { launchResumeId: 'conv' }))).toBe(ref);
    expect(store.stableIdOf(worker('other', 'term-2', { launchResumeId: 'conv' }))).toBeNull();
    expect(store.opened('conv', 'c1')).toBe(ref);
  });

  it('a restore of its conversation gives its central back', () => {
    opened();
    store.move('term-1', 'conv');
    expect(claim('conv', 'term-2')).toBe('c1');
    store.save(worker('term-2', 'term-2', { launchResumeId: 'conv' }));
    store.move('term-2', 'conv');
    store.save(worker('conv', 'term-2'));
    // And again after the next restart.
    expect(claim('conv', 'term-3')).toBe('c1');
  });

  it.each<[string, () => void]>([
    ['adopted, hands-off or closed', () => store.disown('term-1')],
    ['hands-off', () => store.setHandsOff(worker('conv', 'term-1'), true)],
    ['a central', () => store.save(worker('conv', 'term-1', { central: { centralId: 'c', kind: 'global', scopeRef: null } }))],
    ['a popup', () => store.save(worker('conv', 'term-1', { isFloating: true }))],
    ['opened again in another terminal since (a resume, a reconnect, a restart)', () => store.save(worker('conv', 'term-9'))],
  ])('not once it is %s', (_n, then) => {
    opened();
    store.move('term-1', 'conv');
    then();
    expect(claim('conv', 'term-2')).toBeNull();
    expect(claim('conv', 'term-3')).toBeNull();
  });

  it('never a session no central opened', () => {
    store.save(worker('conv', 'term-1'));
    expect(claim('conv', 'term-2')).toBeNull();
    expect(claim('none', 'term-2')).toBeNull();
    expect(store.stableIdOf(worker('conv', 'term-1'))).toBeNull();
  });

  it('a card with no terminal for now keeps its owner', () => {
    opened();
    store.save(worker('term-1', null as never));
    expect(claim('term-1', 'term-2')).toBe('c1');
  });

  it('keeps why it was closed until it runs again', () => {
    opened();
    store.closed('term-1', { by: 'idle clean-up', centralId: 'c1', why: 'idle 30 min', at: 5 });
    store.save(worker('term-1', 'term-1', { status: 'ended' }));
    expect(store.get('term-1')?.closed).toEqual({ by: 'idle clean-up', centralId: 'c1', why: 'idle 30 min', at: 5 });
    store.save(worker('term-1', 'term-2'));
    expect(store.get('term-1')?.closed).toBeNull();
  });

  it('a database that cannot be read shows no stable id, and no call fails', () => {
    expect(stableIdOf(worker('x', 't'))).toBeNull();
  });

  it('a table from before has the columns added', () => {
    const old = new DatabaseSync(':memory:');
    old.exec('CREATE TABLE session_launch (session_id TEXT PRIMARY KEY, kind TEXT NOT NULL, hands_off INTEGER NOT NULL DEFAULT 0, permission_mode TEXT)');
    old.exec("INSERT INTO session_launch VALUES ('a','session',1,'plan')");
    const s = createSessionLaunchStore(old as never);
    expect(s.get('a')).toMatchObject({ handsOff: true, stableId: null, openedBy: null });
    expect(s.opened('a', 'c1')).toMatch(/^W-/);
  });
});
