// Dec 14 2026: the tab namer wired to a (fake) desktop browser: a page change becomes an `ai` name for that page only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserControl, BrowserPageEvent, BrowserTabView } from '../server/browserControl.js';
import { startTabNaming } from '../server/browserNaming.js';
import { NAME_DEBOUNCE_MS } from '../server/browserTabNames.js';

afterEach(() => vi.useRealTimers());

function fake(tab: BrowserTabView) {
  let listener: ((e: BrowserPageEvent) => void) | null = null;
  const control = {
    tabs: vi.fn(() => [tab]),
    rename: vi.fn(() => tab),
    setNaming: vi.fn(),
    onPageChanged: vi.fn((l: (e: BrowserPageEvent) => void) => { listener = l; return () => { listener = null; }; }),
  } as unknown as BrowserControl;
  return { control, emit: (e: BrowserPageEvent) => listener?.(e), listening: () => listener !== null };
}

const view: BrowserTabView = { id: 't1', url: 'https://shop.test/cart?sid=1', title: 'Cart', name: null, nameBy: null, aiNaming: true, active: true, loading: false, naming: false };

describe('startTabNaming', () => {
  it('names a changed page with the small model, as `ai`, for the address it saw, with the session title in the prompt', async () => {
    vi.useFakeTimers();
    const { control, emit } = fake(view);
    const run = vi.fn(async () => 'Shop cart');
    startTabNaming(control, { getSession: () => ({ title: 'Checkout bug', projectName: 'shop' }) as never, run });
    emit({ key: 's1', tabId: 't1', url: view.url, title: 'Cart', nameBy: null, aiNaming: true });
    await vi.advanceTimersByTimeAsync(NAME_DEBOUNCE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toContain('Checkout bug');
    expect(run.mock.calls[0][0]).not.toContain('sid=1');
    expect(control.rename).toHaveBeenCalledWith('s1', 't1', 'Shop cart', 'ai', view.url);
    expect(control.setNaming).toHaveBeenCalledWith('s1', 't1', true);
  });

  it('a closed tab is forgotten, and stopping unsubscribes', async () => {
    vi.useFakeTimers();
    const { control, emit, listening } = fake(view);
    const run = vi.fn(async () => 'x');
    const stop = startTabNaming(control, { getSession: () => null, run });
    emit({ key: 's1', tabId: 't1', url: view.url, title: 'Cart', nameBy: null, aiNaming: true });
    emit({ key: 's1', tabId: 't1', url: view.url, title: 'Cart', nameBy: null, aiNaming: true, closed: true });
    await vi.advanceTimersByTimeAsync(NAME_DEBOUNCE_MS * 2);
    expect(run).not.toHaveBeenCalled();
    stop();
    expect(listening()).toBe(false);
  });
});
