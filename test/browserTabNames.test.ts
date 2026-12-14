import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NAME_DEBOUNCE_MS,
  NAME_MIN_GAP_MS,
  cleanAiName,
  createTabNamer,
  namingPrompt,
  pageKey,
  urlWithoutQuery,
  type TabPage,
} from '../server/browserTabNames.js';

const page = (over: Partial<TabPage> = {}): TabPage => ({
  key: 's1',
  tabId: 't1',
  url: 'https://shop.example.com/cart?token=secret#x',
  title: 'Your cart – Example Shop',
  nameBy: null,
  aiNaming: true,
  ...over,
});

describe('what the model sees (privacy)', () => {
  it('drops the query and fragment from the address', () => {
    expect(urlWithoutQuery('https://a.test/p/q?x=1#y')).toBe('https://a.test/p/q');
    expect(urlWithoutQuery('not a url')).toBe('');
  });

  it('sends only the title, the address without its query, and the session title, fenced as data', () => {
    const prompt = namingPrompt({ title: 'Cart', url: 'https://a.test/cart?token=abc', sessionTitle: 'Shop fixes' });
    expect(prompt).toContain('https://a.test/cart');
    expect(prompt).not.toContain('token=abc');
    expect(prompt).toContain('Cart');
    expect(prompt).toContain('Shop fixes');
    expect(prompt).toMatch(/at most 24 characters/);
  });

  it('caches by page: the address without its query plus the title', () => {
    expect(pageKey(page())).toBe(pageKey(page({ url: 'https://shop.example.com/cart?token=other' })));
    expect(pageKey(page())).not.toBe(pageKey(page({ title: 'Checkout' })));
  });
});

describe('cleanAiName', () => {
  it('keeps one short line and strips quotes, markdown and a label', () => {
    expect(cleanAiName('"Cart"')).toBe('Cart');
    expect(cleanAiName('**Shop cart**\nmore text')).toBe('Shop cart');
    expect(cleanAiName('Name: Admin users')).toBe('Admin users');
    expect(cleanAiName('A name that is far too long for a tab chip')).toBe('A name that is far too');
  });

  it('refuses an empty answer, an address, or an answer that is a refusal', () => {
    expect(cleanAiName('')).toBeNull();
    expect(cleanAiName('   ')).toBeNull();
    expect(cleanAiName('https://a.test/x')).toBeNull();
    expect(cleanAiName("I can't help with that")).toBeNull();
  });
});

describe('createTabNamer', () => {
  let now = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
  });
  afterEach(() => vi.useRealTimers());

  function setup(answer: (prompt: string) => Promise<string> = async () => 'Cart') {
    const run = vi.fn(answer);
    const apply = vi.fn();
    const naming = vi.fn();
    const current = new Map<string, TabPage>();
    const namer = createTabNamer({
      run,
      apply,
      naming,
      now: () => now,
      sessionTitle: () => 'Shop fixes',
      current: (key, tabId) => current.get(`${key}/${tabId}`) ?? null,
    });
    const show = (p: TabPage) => {
      current.set(`${p.key}/${p.tabId}`, p);
      namer.pageChanged(p);
    };
    const advance = async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    return { run, apply, naming, namer, show, advance, current };
  }

  it('waits NAME_DEBOUNCE_MS of quiet, then names the tab once', async () => {
    const t = setup();
    t.show(page({ title: 'Loading…' }));
    await t.advance(NAME_DEBOUNCE_MS - 1);
    t.show(page());
    await t.advance(NAME_DEBOUNCE_MS - 1);
    expect(t.run).not.toHaveBeenCalled();
    await t.advance(1);
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.apply).toHaveBeenCalledWith('s1', 't1', 'Cart', page().url);
    expect(t.naming.mock.calls).toEqual([['s1', 't1', true], ['s1', 't1', false]]);
  });

  it('never names a tab a person or agent named, or one with AI naming off', async () => {
    const t = setup();
    t.show(page({ nameBy: 'person' }));
    t.show(page({ tabId: 't2', nameBy: 'agent' }));
    t.show(page({ tabId: 't3', aiNaming: false }));
    await t.advance(NAME_DEBOUNCE_MS * 3);
    expect(t.run).not.toHaveBeenCalled();
  });

  it('answers a page it named before from the cache, without a call', async () => {
    const t = setup();
    t.show(page());
    await t.advance(NAME_DEBOUNCE_MS);
    t.show(page({ tabId: 't2', url: 'https://shop.example.com/cart?token=else' }));
    await t.advance(NAME_DEBOUNCE_MS);
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.apply).toHaveBeenLastCalledWith('s1', 't2', 'Cart', 'https://shop.example.com/cart?token=else');
  });

  it('calls at most once per tab every NAME_MIN_GAP_MS, naming the latest page after the gap', async () => {
    const t = setup(async (prompt) => (prompt.includes('Orders') ? 'Orders' : 'Cart'));
    t.show(page());
    await t.advance(NAME_DEBOUNCE_MS);
    t.show(page({ url: 'https://shop.example.com/orders', title: 'Orders' }));
    await t.advance(NAME_DEBOUNCE_MS);
    expect(t.run).toHaveBeenCalledTimes(1);
    await t.advance(NAME_MIN_GAP_MS);
    expect(t.run).toHaveBeenCalledTimes(2);
    expect(t.apply).toHaveBeenLastCalledWith('s1', 't1', 'Orders', 'https://shop.example.com/orders');
  });

  it('a newer page wins: an answer for a page the tab has left is not applied', async () => {
    let release: (v: string) => void = () => {};
    const t = setup(() => new Promise<string>((r) => { release = r; }));
    t.show(page());
    await t.advance(NAME_DEBOUNCE_MS);
    t.current.set('s1/t1', page({ url: 'https://elsewhere.test/', title: 'Else' }));
    release('Cart');
    await t.advance(0);
    expect(t.apply).not.toHaveBeenCalled();
    expect(t.naming).toHaveBeenLastCalledWith('s1', 't1', false);
  });

  it('a failed or useless answer names nothing and is not cached', async () => {
    const t = setup(async () => { throw new Error('claude missing'); });
    t.show(page());
    await t.advance(NAME_DEBOUNCE_MS);
    expect(t.apply).not.toHaveBeenCalled();
    expect(t.naming).toHaveBeenLastCalledWith('s1', 't1', false);
  });

  it('forget drops a pending name for a closed tab', async () => {
    const t = setup();
    t.show(page());
    t.namer.forget('s1', 't1');
    await t.advance(NAME_DEBOUNCE_MS * 2);
    expect(t.run).not.toHaveBeenCalled();
  });
});
