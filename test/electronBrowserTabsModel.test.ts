import { describe, expect, it } from 'vitest';
import {
  MAX_TABS,
  closeTab,
  createInstance,
  openTab,
  parseStore,
  partitionFor,
  pageChanged,
  rekeyInstances,
  renameTab,
  serializeStore,
  setAiNaming,
  switchTab,
  tabLabel,
  type BrowserInstanceRecord,
} from '../electron/browserTabsModel.js';

const open = (inst: BrowserInstanceRecord, url: string, activate = true): BrowserInstanceRecord => {
  const r = openTab(inst, url, { activate });
  if (!r.ok) throw new Error(r.reason);
  return r.instance;
};

describe('browser tab sets (browserTabsModel)', () => {
  it('gives each session its own partition, never the shared BROWSER one, from a safe name', () => {
    const a = partitionFor('term-1');
    const b = partitionFor('8f2c1e0a-1111-2222-3333-444455556666');
    expect(a).toMatch(/^persist:aasc-browser-[0-9a-f]{16}$/);
    expect(b).not.toBe(a);
    expect(partitionFor('term-1')).toBe(a);
    expect(partitionFor('../../x')).toMatch(/^persist:aasc-browser-[0-9a-f]{16}$/);
  });

  it('opens tabs, activates the new one, and refuses past MAX_TABS or a non-web address', () => {
    let inst = createInstance('s1');
    inst = open(inst, 'http://localhost:5173/');
    inst = open(inst, 'https://example.com/a');
    expect(inst.tabs.map((t) => t.url)).toEqual(['http://localhost:5173/', 'https://example.com/a']);
    expect(inst.activeId).toBe(inst.tabs[1].id);
    expect(new Set(inst.tabs.map((t) => t.id)).size).toBe(2);

    const bg = open(inst, 'https://example.com/b', false);
    expect(bg.activeId).toBe(inst.tabs[1].id);

    expect(openTab(inst, 'file:///etc/passwd', { activate: true })).toEqual({ ok: false, reason: 'not-web' });
    expect(openTab(inst, 'javascript:alert(1)', { activate: true })).toEqual({ ok: false, reason: 'not-web' });
    let full = createInstance('s2');
    for (let i = 0; i < MAX_TABS; i += 1) full = open(full, `https://example.com/${i}`);
    expect(openTab(full, 'https://example.com/x', { activate: true })).toEqual({ ok: false, reason: 'limit' });
  });

  it('never changes the instance it was given', () => {
    const inst = open(createInstance('s1'), 'https://example.com/');
    const copy = JSON.parse(JSON.stringify(inst));
    open(inst, 'https://example.org/');
    closeTab(inst, inst.tabs[0].id);
    renameTab(inst, inst.tabs[0].id, 'Docs', 'person');
    expect(inst).toEqual(copy);
  });

  it('closing the active tab activates its right neighbour, else its left, else none', () => {
    let inst = createInstance('s1');
    for (const u of ['https://a.test/', 'https://b.test/', 'https://c.test/']) inst = open(inst, u);
    const [a, b, c] = inst.tabs;
    inst = switchTab(inst, b.id);
    inst = closeTab(inst, b.id);
    expect(inst.activeId).toBe(c.id);
    inst = closeTab(inst, c.id);
    expect(inst.activeId).toBe(a.id);
    inst = closeTab(inst, a.id);
    expect(inst.activeId).toBeNull();
    expect(inst.tabs).toEqual([]);
  });

  it('closing a background tab keeps the active one; an unknown id changes nothing', () => {
    let inst = createInstance('s1');
    inst = open(inst, 'https://a.test/');
    inst = open(inst, 'https://b.test/');
    const before = inst;
    expect(closeTab(inst, 'nope')).toBe(before);
    expect(switchTab(inst, 'nope')).toBe(before);
    inst = closeTab(inst, inst.tabs[0].id);
    expect(inst.activeId).toBe(before.tabs[1].id);
  });

  it('a person’s name sticks: an agent or AI never overwrites it; an AI name never overwrites an agent’s', () => {
    let inst = open(createInstance('s1'), 'https://example.com/');
    const id = inst.tabs[0].id;
    inst = renameTab(inst, id, 'Example', 'ai');
    expect(inst.tabs[0]).toMatchObject({ name: 'Example', nameBy: 'ai' });
    inst = renameTab(inst, id, 'Checkout', 'agent');
    expect(inst.tabs[0]).toMatchObject({ name: 'Checkout', nameBy: 'agent' });
    expect(renameTab(inst, id, 'Shop', 'ai').tabs[0]).toMatchObject({ name: 'Checkout', nameBy: 'agent' });
    inst = renameTab(inst, id, 'Mine', 'person');
    expect(renameTab(inst, id, 'Theirs', 'agent').tabs[0]).toMatchObject({ name: 'Mine', nameBy: 'person' });
    expect(renameTab(inst, id, 'AI', 'ai').tabs[0]).toMatchObject({ name: 'Mine', nameBy: 'person' });
    // The person clears their name: the tab can be named again.
    inst = renameTab(inst, id, null, 'person');
    expect(inst.tabs[0]).toMatchObject({ name: null, nameBy: null });
  });

  it('cuts a name to one line of 24 characters and treats a blank one as a clear', () => {
    let inst = open(createInstance('s1'), 'https://example.com/');
    const id = inst.tabs[0].id;
    inst = renameTab(inst, id, '  A very long tab name that goes on\nand on  ', 'person');
    expect(inst.tabs[0].name).toBe('A very long tab name tha');
    inst = renameTab(inst, id, '   ', 'person');
    expect(inst.tabs[0]).toMatchObject({ name: null, nameBy: null });
  });

  it('a new page in a tab keeps a person’s or agent’s name but drops an AI one', () => {
    let inst = open(createInstance('s1'), 'https://example.com/');
    const id = inst.tabs[0].id;
    inst = renameTab(inst, id, 'Home', 'ai');
    inst = pageChanged(inst, id, { url: 'https://example.com/b', title: 'B' });
    expect(inst.tabs[0]).toMatchObject({ url: 'https://example.com/b', title: 'B', name: 'Home', nameBy: 'ai' });
    inst = pageChanged(inst, id, { url: 'https://other.test/', title: 'Other' });
    expect(inst.tabs[0]).toMatchObject({ name: null, nameBy: null });
    inst = renameTab(inst, id, 'Pinned', 'person');
    inst = pageChanged(inst, id, { url: 'https://third.test/', title: 'T' });
    expect(inst.tabs[0]).toMatchObject({ name: 'Pinned', nameBy: 'person' });
  });

  it('turns AI naming off per tab, which also drops an AI name', () => {
    let inst = open(createInstance('s1'), 'https://example.com/');
    const id = inst.tabs[0].id;
    inst = renameTab(inst, id, 'Example', 'ai');
    inst = setAiNaming(inst, id, false);
    expect(inst.tabs[0]).toMatchObject({ aiNaming: false, name: null, nameBy: null });
    expect(renameTab(inst, id, 'Again', 'ai').tabs[0].name).toBeNull();
    expect(renameTab(inst, id, 'Agent', 'agent').tabs[0].name).toBe('Agent');
  });

  it('labels a tab by its name, else its title, else its host', () => {
    const tab = { id: 't1', url: 'https://example.com/a?q=1', title: '', name: null, nameBy: null, aiNaming: true } as const;
    expect(tabLabel(tab)).toBe('example.com');
    expect(tabLabel({ ...tab, title: 'Example Domain' })).toBe('Example Domain');
    expect(tabLabel({ ...tab, title: 'Example', name: 'Ex', nameBy: 'person' })).toBe('Ex');
  });

  it('follows a session re-key, keeping its partition (cookies) and tabs', () => {
    const inst = open(createInstance('term-1'), 'https://example.com/');
    const map = new Map([['term-1', inst]]);
    const next = rekeyInstances(map, 'term-1', 'uuid-1');
    expect(next.has('term-1')).toBe(false);
    expect(next.get('uuid-1')).toMatchObject({ key: 'uuid-1', partition: inst.partition, tabs: inst.tabs });
    expect(rekeyInstances(map, 'missing', 'x')).toBe(map);
    // The new id already has a browser: it is kept, the old one goes.
    const both = new Map([['a', createInstance('a')], ['b', createInstance('b')]]);
    expect(rekeyInstances(both, 'a', 'b').get('b')?.partition).toBe(partitionFor('b'));
  });

  it('round-trips the store and drops anything malformed or not on the web', () => {
    let inst = open(createInstance('s1'), 'https://example.com/');
    inst = renameTab(inst, inst.tabs[0].id, 'Ex', 'person');
    const text = serializeStore(new Map([['s1', inst]]));
    expect(parseStore(text).get('s1')).toEqual(inst);

    const bad = JSON.stringify({
      version: 1,
      instances: [
        { key: 's2', partition: 'persist:aasc-browser', tabs: [], activeId: null, nextSeq: 1 },
        { key: 's3', partition: partitionFor('s3'), tabs: [{ id: 't1', url: 'file:///x', title: '', name: null, nameBy: null, aiNaming: true }], activeId: 't1', nextSeq: 2 },
        'nonsense',
      ],
    });
    const parsed = parseStore(bad);
    expect(parsed.has('s2')).toBe(false); // the shared partition is never handed to a session
    expect(parsed.get('s3')).toMatchObject({ tabs: [], activeId: null });
    expect(parseStore('not json').size).toBe(0);
    expect(parseStore(JSON.stringify({ version: 99, instances: [] })).size).toBe(0);
  });
});
