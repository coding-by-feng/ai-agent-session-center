// test/mcp/centralsGlobal.test.ts — several global centrals at once: names, ids and what brings each one back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { DatabaseSync } from 'node:sqlite';
import { centralName, centralNameKey, freeCentralName } from '../../src/lib/centralName.js';
import { createCentralBook, installCentralBook, keepCentral, keptCentral, mayBringBack, seedCentralBook, type CentralBook } from '../../server/centralBook.js';
import { prepareCentralLaunch, prepareCentralRelaunch, relaunchCentralOrPlain, centralLaunchRefusal, centralRequestSchema, type CentralLaunchContext } from '../../server/mcp/centralLaunch.js';
import { CentralNameTakenError, centrals, createCentralRegistry, renameCentralWithCard, watchCentralNames } from '../../server/mcp/centrals.js';
import { ToolError } from '../../server/mcp/types.js';
import { config } from '../../server/serverConfig.js';
import type { Session } from '../../src/types/session.js';
import { globalInput, projectInput, roomInput } from './centralFixtures.js';

const ID = '7d6c4c1e-1b0a-4c3e-9f5a-2b8e1d0c9a77';
const memory = (): CentralBook => createCentralBook(new DatabaseSync(':memory:'));
const ctx = (over: Partial<CentralLaunchContext> = {}): CentralLaunchContext => ({
  command: 'claude', permissionMode: null, workingDir: '/tmp/p', isLocal: true, roomExists: () => true, ...over,
});
const caught = (run: () => unknown): unknown => {
  try { run(); } catch (err) { return err; }
  throw new Error('expected a throw');
};

beforeEach(() => { config.mcp = { enabled: true }; });
afterEach(() => {
  for (const c of centrals.list()) centrals.revoke(c.centralId);
  installCentralBook(null);
});

describe('several global centrals', () => {
  it('each has its own id, name and token', () => {
    const reg = createCentralRegistry();
    const a = reg.mint(globalInput({ name: 'Content' }));
    const b = reg.mint(globalInput({ name: 'Research', cli: 'codex' }));
    expect([a.name, b.name]).toEqual(['Content', 'Research']);
    expect(a.centralId).not.toBe(b.centralId);
    expect(a.token).not.toBe(b.token);
    expect(reg.byToken(a.token)?.centralId).toBe(a.centralId);
  });

  it('a name is one central’s, whatever its case or spacing; a wrong one is refused; a failure changes nothing', () => {
    const reg = createCentralRegistry();
    const a = reg.mint(globalInput({ name: 'Content' }));
    for (const name of ['content', '  CONTENT ', 'Ｃontent']) {
      const err = caught(() => reg.mint(globalInput({ name })));
      expect(err).toBeInstanceOf(CentralNameTakenError);
      expect((err as CentralNameTakenError).existing).toEqual({ ...a, token: '' });
    }
    for (const name of ['', 'a"b', 'x'.repeat(41)]) expect((caught(() => reg.mint(globalInput({ name }))) as ToolError).code).toBe('INVALID');
    expect(reg.list()).toEqual([a]);
  });

  it('an unnamed one gets a free name, and a revoked one’s name is free', () => {
    const reg = createCentralRegistry();
    expect(reg.mint(globalInput()).name).toBe('Global');
    const second = reg.mint(globalInput());
    expect(second.name).toBe('Global 2');
    reg.revoke(second.centralId);
    expect(reg.mint(globalInput({ name: 'global 2' })).name).toBe('global 2');
  });

  it('a room or project central has no name, and stays one per scope', () => {
    const reg = createCentralRegistry();
    expect(reg.mint(roomInput('r', { name: 'x' })).name).toBeNull();
    expect(reg.mint(projectInput('/a', { name: 'x' })).name).toBeNull();
    expect(() => reg.mint(roomInput('r'))).toThrow(/already running/);
  });

  it('findByScope answers for a room or project only: there is no one global', () => {
    const reg = createCentralRegistry();
    reg.mint(globalInput());
    expect(reg.findByScope('global', null)).toBeNull();
  });

  it('a re-mint keeps its name whatever it is sent, and its kind', () => {
    const reg = createCentralRegistry();
    const a = reg.mint(globalInput({ name: 'Content' }));
    reg.mint(globalInput({ name: 'Research' }));
    expect(reg.mint(globalInput({ centralId: a.centralId, name: 'Research' })).name).toBe('Content');
    expect(reg.mint(globalInput({ centralId: a.centralId, name: 'Other' })).name).toBe('Content');
    const room = reg.mint(roomInput('r'));
    expect((caught(() => reg.mint(globalInput({ centralId: room.centralId }))) as ToolError).code).toBe('INVALID');
    expect(reg.byId(room.centralId)?.kind).toBe('room');
  });
});

describe('across a restart', () => {
  it('two come back under their own ids and names, in either order, whatever the snapshot lost', () => {
    const book = memory();
    installCentralBook(book);
    const before = createCentralRegistry();
    const a = before.mint(globalInput({ name: 'Content' }));
    const b = before.mint(globalInput({ name: 'Research' }));
    const after = createCentralRegistry();
    expect(after.mint(globalInput({ centralId: b.centralId })).name).toBe('Research');
    expect(after.mint(globalInput({ centralId: a.centralId, name: 'Research' })).name).toBe('Content');
    expect(after.list().map((c) => c.centralId)).toEqual([b.centralId, a.centralId]);
  });

  it('a clash keeps the id and adds a number, and that is its name from then on', () => {
    const book = memory();
    installCentralBook(book);
    book.save(ID, { kind: 'global', name: 'Content' });
    const reg = createCentralRegistry();
    reg.mint(globalInput({ name: 'content' }));
    expect(reg.mint(globalInput({ centralId: ID }))).toMatchObject({ centralId: ID, name: 'Content 2' });
    expect(keptCentral(ID)?.name).toBe('Content 2');
  });

  it('one from before names takes its card’s title', () => {
    const marker = { centralId: ID, kind: 'global' as const, scopeRef: null };
    const card = { sessionId: 's1', title: 'Global Central Control', central: marker, permissionMode: null } as unknown as Session;
    const plan = prepareCentralRelaunch(card, { command: 'claude', workingDir: '/tmp/p', remoteHost: false }, { isLocal: true, roomExists: () => true, isTerminalLive: () => false });
    expect(plan.central).toEqual({ ...marker, name: 'Global Central Control' });
  });

  it('a request never promotes a kept central', () => {
    const book = memory();
    installCentralBook(book);
    book.save(ID, { kind: 'project', name: null });
    const plan = relaunchCentralOrPlain({ kind: 'global', centralId: ID }, ctx(), 's1', { own: null, isLive: () => false });
    expect(plan.central).toBeUndefined();
    expect(centrals.byId(ID)).toBeNull();
  });

  it('only an id this server ran may be brought back, once the book is older than this run', () => {
    const db = new DatabaseSync(':memory:');
    const first = createCentralBook(db);
    installCentralBook(first);
    expect(mayBringBack(ID)).toBe(true);
    first.save(ID, { kind: 'global', name: 'A' });
    installCentralBook(createCentralBook(db));
    expect(mayBringBack(ID)).toBe(true);
    expect(mayBringBack('00000000-0000-4000-8000-000000000000')).toBe(false);
  });

  it('a new book takes in the centrals of the saved workspace, so a run that restores nothing loses none', () => {
    const db = new DatabaseSync(':memory:');
    const other = '11111111-2222-4333-8444-555555555555';
    installCentralBook(createCentralBook(db));
    seedCentralBook(() => ({ sessions: [{ central: { centralId: ID, kind: 'global', scopeRef: null } }, {}, { central: { centralId: other, kind: 'king' } }] }));
    keepCentral(ID, { kind: 'global', name: 'Kept' });
    seedCentralBook(() => ({ sessions: [{ central: { centralId: ID, kind: 'global' } }] }));
    // The next run, and one after a later workspace file.
    installCentralBook(createCentralBook(db));
    seedCentralBook(() => ({ sessions: [{ central: { centralId: other, kind: 'global' } }] }));
    expect(mayBringBack(ID)).toBe(true);
    expect(keptCentral(ID)).toEqual({ kind: 'global', name: 'Kept' });
    expect(mayBringBack(other)).toBe(false);
  });

  it.each([[() => { throw new Error('no file'); }], [() => null], [() => ({ sessions: 'x' })]])('a workspace it cannot read seeds nothing (%#)', (read) => {
    installCentralBook(memory());
    expect(() => seedCentralBook(read)).not.toThrow();
  });

  it('one brought back while central sessions are off is known once they are on', () => {
    const db = new DatabaseSync(':memory:');
    installCentralBook(createCentralBook(db));
    config.mcp = { enabled: false };
    prepareCentralLaunch({ kind: 'global', centralId: ID, name: 'A' }, ctx());
    installCentralBook(createCentralBook(db));
    expect(mayBringBack(ID)).toBe(true);
    expect(keptCentral(ID)).toEqual({ kind: 'global', name: 'A' });
  });

  it.each([[true], [false]])('a new one that takes an ended one’s name keeps it, whichever comes back first (%s)', (oldFirst) => {
    installCentralBook(memory());
    const old = createCentralRegistry().mint(globalInput({ name: 'Research' })).centralId;
    const fresh = createCentralRegistry().mint(globalInput({ name: 'research' })).centralId;
    const reg = createCentralRegistry();
    for (const centralId of oldFirst ? [old, fresh] : [fresh, old]) reg.mint(globalInput({ centralId }));
    expect([reg.byId(old)?.name, reg.byId(fresh)?.name]).toEqual(['Research 2', 'research']);
  });

  it.each(['Global\uFE0F', 'Glo\u034Fbal', '\u3164', 'a\u115F', 'a\uFFA0'])('an invisible character is no part of a name (%#)', (name) => {
    expect(centralName(name)).toBeNull();
  });

  it('a name cut for its number stays whole text', () => {
    const long = `a${'\u{10400}'.repeat(19)}b`;
    const next = freeCentralName(long, new Set([centralNameKey(long)]));
    expect(centralName(next)).toBe(next);
    expect(next.endsWith(' 2')).toBe(true);
  });

  it('a book that cannot be read stops nothing', () => {
    const broken = { fresh: false, named: () => { throw new Error('disk'); }, get: () => { throw new Error('disk'); }, save: () => { throw new Error('disk'); } };
    installCentralBook(broken);
    expect(mayBringBack(ID)).toBe(true);
    expect(createCentralRegistry().mint(globalInput({ centralId: ID, name: 'A' })).name).toBe('A');
  });

  it('switched off, the card keeps its name', () => {
    config.mcp = { enabled: false };
    expect(prepareCentralLaunch({ kind: 'global', centralId: ID, name: 'A' }, ctx())).toEqual({ centralId: ID, kind: 'global', scopeRef: null, name: 'A' });
  });
});

describe('watchCentralNames', () => {
  it('writes a name on the card that lacks it, once, and stops', () => {
    const reg = createCentralRegistry();
    let central: Session['central'] = { centralId: ID, kind: 'global', scopeRef: null };
    const cards = () => [{ sessionId: 's1', status: 'idle', lastActivityAt: 1, central } as unknown as Session];
    const set = vi.fn((_id: string, name: string) => { central = { ...central!, name }; });
    const stop = watchCentralNames(reg, cards, set);
    reg.mint(globalInput({ centralId: ID, title: 'Global Central Control' }));
    expect(set.mock.calls).toEqual([['s1', 'Global Central Control']]);
    reg.rotate(ID);
    expect(set).toHaveBeenCalledTimes(1);
    stop();
    central = { centralId: ID, kind: 'global', scopeRef: null };
    reg.rotate(ID);
    expect(set).toHaveBeenCalledTimes(1);
  });
});

describe('the route’s words', () => {
  it('409 for a name that is taken, with no token', () => {
    const a = centrals.mint(globalInput({ name: 'Content' }));
    const refusal = centralLaunchRefusal(caught(() => prepareCentralLaunch({ kind: 'global', name: 'content' }, ctx())), []);
    expect(refusal).toMatchObject({ status: 409, body: { error: 'A global central named "Content" is already running. Pick another name.' } });
    expect(JSON.stringify(refusal)).not.toContain(a.token);
  });

  it('400 for one that is no name', () => {
    expect(centralLaunchRefusal(caught(() => prepareCentralLaunch({ kind: 'global', name: '"' }, ctx())), [])?.status).toBe(400);
  });

  it('the request carries a name', () => {
    expect(centralRequestSchema.parse({ kind: 'global', name: 'A' })).toEqual({ kind: 'global', name: 'A' });
    expect(centralRequestSchema.safeParse({ kind: 'global', name: 'x'.repeat(201) }).success).toBe(false);
  });
});

// Dec 26 2026: a rename of the card is a rename of its central; a numbered name gives way to the card's title.
describe('a renamed card renames its global central', () => {
  const cardOf = (centralId: string, name: string, kind: 'global' | 'room' = 'global'): Session =>
    ({ sessionId: 's1', title: name, central: { centralId, kind, scopeRef: null, name } }) as unknown as Session;

  it('takes the new name at once, tells listeners, and comes back under it', () => {
    installCentralBook(memory());
    const reg = createCentralRegistry();
    const a = reg.mint(globalInput({ name: 'Global 2' }));
    const told = vi.fn();
    reg.onChange(told);
    expect(renameCentralWithCard(reg, cardOf(a.centralId, 'Global 2'), 'AASC Global')).toBe('AASC Global');
    expect(reg.byId(a.centralId)?.name).toBe('AASC Global');
    expect(reg.byId(a.centralId)?.token).toBe(a.token);
    expect(told).toHaveBeenCalledTimes(1);
    const later = createCentralRegistry();
    expect(later.mint(globalInput({ centralId: a.centralId, name: 'Global 2', title: 'AASC Global' })).name).toBe('AASC Global');
  });

  it('numbers a name another one has, drops what a name cannot hold, and keeps the old one when nothing is left', () => {
    installCentralBook(memory());
    const reg = createCentralRegistry();
    reg.mint(globalInput({ name: 'Content' }));
    const b = reg.mint(globalInput({ name: 'Global 2' }));
    expect(reg.rename(b.centralId, 'content')).toBe('content 2');
    expect(reg.rename(b.centralId, '🚀 "Ship" it')).toBe('Ship it');
    expect(reg.rename(b.centralId, '🚀')).toBe('Ship it');
  });

  it('an ended one is renamed in the book; a room central and a plain card are left alone', () => {
    installCentralBook(memory());
    keepCentral(ID, { kind: 'global', name: 'Global 3' });
    const reg = createCentralRegistry();
    expect(renameCentralWithCard(reg, cardOf(ID, 'Global 3'), 'Research')).toBe('Research');
    expect(keptCentral(ID)?.name).toBe('Research');
    expect(renameCentralWithCard(reg, cardOf(ID, 'x', 'room'), 'Y')).toBeNull();
    expect(renameCentralWithCard(reg, { sessionId: 'p' } as unknown as Session, 'Y')).toBeNull();
    expect(renameCentralWithCard(reg, null, 'Y')).toBeNull();
  });

  it('one renamed before this worked takes its title on its next start; a name a person gave stays', () => {
    installCentralBook(memory());
    keepCentral(ID, { kind: 'global', name: 'Global 2' });
    const reg = createCentralRegistry();
    expect(reg.mint(globalInput({ centralId: ID, title: 'AASC Global' })).name).toBe('AASC Global');
    const other = '1b6c4c1e-1b0a-4c3e-9f5a-2b8e1d0c9a77';
    keepCentral(other, { kind: 'global', name: 'Global Central Control' });
    expect(reg.mint(globalInput({ centralId: other, title: 'Global Central' })).name).toBe('Global Central Control');
  });

  it.each(['localhost:/Users/me/proj', 'devbox:~/proj', 'localhost:C:\\work', 'proj #3 — Fix the uploader', 'proj — Session #4', 'Global', 'Global 7'])(
    'an untouched "Global 2" keeps its name: %j is no name a person gave it', (title) => {
      installCentralBook(memory());
      keepCentral(ID, { kind: 'global', name: 'Global 2' });
      expect(createCentralRegistry().mint(globalInput({ centralId: ID, title })).name).toBe('Global 2');
    });

  it('two with the card title "Global" keep their own names whichever comes back first', () => {
    installCentralBook(memory());
    const other = '1b6c4c1e-1b0a-4c3e-9f5a-2b8e1d0c9a77';
    keepCentral(ID, { kind: 'global', name: 'Global' });
    keepCentral(other, { kind: 'global', name: 'Global 2' });
    for (const order of [[other, ID], [ID, other]]) {
      const reg = createCentralRegistry();
      for (const centralId of order) reg.mint(globalInput({ centralId, title: 'Global' }));
      expect([reg.byId(ID)?.name, reg.byId(other)?.name]).toEqual(['Global', 'Global 2']);
    }
  });

  it('an ended one that takes another ended one’s name leaves no two alike in the book', () => {
    installCentralBook(memory());
    const other = '1b6c4c1e-1b0a-4c3e-9f5a-2b8e1d0c9a77';
    keepCentral(ID, { kind: 'global', name: 'Content' });
    keepCentral(other, { kind: 'global', name: 'Other' });
    expect(renameCentralWithCard(createCentralRegistry(), cardOf(other, 'Other'), 'Content')).toBe('Content');
    expect(keptCentral(ID)?.name).toBe('Content 2');
  });
});
