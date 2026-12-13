// Dec 14 2026: the desktop BROWSER tab over a session's own browser. The main process is a mocked bridge; the native
// page is never real here, only the attach / bounds / detach calls that place it.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserTabInfo, BrowserTabsApi, BrowserTabsState } from '@/types/electron';
import BrowserTabNative from './BrowserTabNative';
import BrowserTab from './BrowserTab';

const tab = (over: Partial<BrowserTabInfo> = {}): BrowserTabInfo => ({
  id: 't1', url: 'http://localhost:5173/', title: 'Vite App', name: null, nameBy: null, aiNaming: true,
  active: true, loading: false, naming: false, back: false, forward: false, ...over,
});

function fakeApi(initial: BrowserTabsState) {
  let changed: ((s: BrowserTabsState) => void) | null = null;
  let command: ((c: { key: string; command: 'new-tab' }) => void) | null = null;
  const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
  const api = {
    state: vi.fn(() => ok(initial)),
    attach: vi.fn(() => ok(initial)),
    bounds: vi.fn(() => ok(true)),
    detach: vi.fn(() => ok(true)),
    open: vi.fn(() => ok(initial)),
    switchTo: vi.fn(() => ok(initial)),
    close: vi.fn(() => ok(initial)),
    navigate: vi.fn(() => ok(initial)),
    go: vi.fn(() => ok({ back: false, forward: false })),
    rename: vi.fn(() => ok(initial)),
    setAiNaming: vi.fn(() => ok(initial)),
    copyUrl: vi.fn(() => ok('http://localhost:5173/')),
    onChanged: vi.fn((cb: (s: BrowserTabsState) => void) => { changed = cb; return () => { changed = null; }; }),
    onCommand: vi.fn((cb: (c: { key: string; command: 'new-tab' }) => void) => { command = cb; return () => { command = null; }; }),
  } satisfies BrowserTabsApi;
  return { api, push: (s: BrowserTabsState) => act(() => changed?.(s)), command: (c: { key: string; command: 'new-tab' }) => act(() => command?.(c)) };
}

const TWO: BrowserTabsState = {
  key: 's1',
  activeId: 't1',
  max: 12,
  tabs: [tab(), tab({ id: 't2', active: false, url: 'https://docs.test/auth', title: 'Auth docs', name: 'API auth', nameBy: 'ai' })],
};
const NONE: BrowserTabsState = { key: 's1', activeId: null, max: 12, tabs: [] };

const rect = { left: 10, top: 80, width: 400, height: 300, right: 410, bottom: 380, x: 10, y: 80, toJSON: () => ({}) };

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  }
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('BrowserTabNative', () => {
  it('shows the session’s tabs, AI names marked ✦, and switches on a click', async () => {
    const { api } = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={api} />);
    expect(await screen.findByRole('tab', { name: /Vite App/ }, { timeout: 3000 })).toHaveAttribute('aria-selected', 'true');
    const ai = screen.getByRole('tab', { name: /API auth/ });
    expect(ai).toHaveTextContent('✦');
    fireEvent.click(ai);
    expect(api.switchTo).toHaveBeenCalledWith('s1', 't2');
    // The detach ⧉ reads the active page from the saved URL.
    await waitFor(() => expect(localStorage.getItem('browser-url:s1')).toBe('http://localhost:5173/'));
  });

  it('lays the page over the stage, and takes it away while a dialog is open and on unmount', async () => {
    const { api } = fakeApi(TWO);
    const { unmount } = render(<BrowserTabNative sessionId="s1" api={api} />);
    await waitFor(() => expect(api.attach).toHaveBeenCalledWith('s1', { x: 10, y: 80, width: 400, height: 300 }));
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    await act(async () => { document.body.append(dialog); });
    await waitFor(() => expect(api.detach).toHaveBeenCalledWith('s1'));
    const attaches = api.attach.mock.calls.length;
    await act(async () => { dialog.remove(); });
    await waitFor(() => expect(api.attach.mock.calls.length).toBe(attaches + 1));
    unmount();
    expect(api.detach).toHaveBeenLastCalledWith('s1');
  });

  it('with no tab, a typed address opens one; with one, it loads in the active tab', async () => {
    const empty = fakeApi(NONE);
    const { unmount } = render(<BrowserTabNative sessionId="s1" api={empty.api} />);
    await waitFor(() => expect(empty.api.state).toHaveBeenCalled());
    expect(empty.api.attach).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'localhost:5180' } });
    fireEvent.submit(screen.getByLabelText('Address').closest('form') as HTMLFormElement);
    expect(empty.api.open).toHaveBeenCalledWith('s1', 'http://localhost:5180/');
    unmount();

    const two = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={two.api} />);
    await screen.findByRole('tab', { name: /Vite App/ });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'example.com' } });
    fireEvent.submit(screen.getByLabelText('Address').closest('form') as HTMLFormElement);
    expect(two.api.navigate).toHaveBeenCalledWith('s1', 't1', 'https://example.com/');
  });

  it('⌘T (here or from inside the page) types into a new tab; ⌘W closes the active one; ⌘⇧C copies its address', async () => {
    const { api, command } = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={api} />);
    const address = await screen.findByLabelText('Address');
    await screen.findByRole('tab', { name: /Vite App/ });
    fireEvent.keyDown(address, { key: 't', metaKey: true });
    fireEvent.change(address, { target: { value: 'localhost:4000' } });
    fireEvent.submit(address.closest('form') as HTMLFormElement);
    expect(api.open).toHaveBeenCalledWith('s1', 'http://localhost:4000/');

    command({ key: 's1', command: 'new-tab' });
    expect(address).toHaveAttribute('placeholder', expect.stringMatching(/new tab/));

    fireEvent.keyDown(address, { key: 'w', metaKey: true });
    expect(api.close).toHaveBeenCalledWith('s1', 't1');
    fireEvent.keyDown(address, { key: 'C', metaKey: true, shiftKey: true });
    expect(api.copyUrl).toHaveBeenCalledWith('s1', 't1');
  });

  it('double-click names a tab; a blank name clears it; Escape keeps the old one', async () => {
    const { api } = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={api} />);
    fireEvent.doubleClick(await screen.findByRole('tab', { name: /Vite App/ }));
    const input = screen.getByLabelText('Tab name');
    fireEvent.change(input, { target: { value: 'Admin' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.rename).toHaveBeenCalledWith('s1', 't1', 'Admin');

    fireEvent.doubleClick(screen.getByRole('tab', { name: /Vite App/ }));
    fireEvent.change(screen.getByLabelText('Tab name'), { target: { value: '   ' } });
    fireEvent.keyDown(screen.getByLabelText('Tab name'), { key: 'Enter' });
    expect(api.rename).toHaveBeenLastCalledWith('s1', 't1', null);

    fireEvent.doubleClick(screen.getByRole('tab', { name: /Vite App/ }));
    fireEvent.keyDown(screen.getByLabelText('Tab name'), { key: 'Escape' });
    expect(api.rename).toHaveBeenCalledTimes(2);
  });

  it('follows changes the agent makes, and turns AI naming off for the active tab', async () => {
    const { api, push } = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={api} />);
    await screen.findByRole('tab', { name: /Vite App/ });
    push({ ...TWO, tabs: [...TWO.tabs, tab({ id: 't3', active: false, title: 'Checkout', name: 'Checkout test', nameBy: 'agent' })] });
    expect(screen.getByRole('tab', { name: /Checkout test/ })).not.toHaveTextContent('✦');
    push({ ...TWO, key: 'other', tabs: [] }); // another session's browser: ignored
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'AI tab names' }));
    expect(api.setAiNaming).toHaveBeenCalledWith('s1', 't1', false);
  });

  it('a terminal localhost link opens in a new tab', async () => {
    const { api } = fakeApi(TWO);
    render(<BrowserTabNative sessionId="s1" api={api} />);
    await screen.findByRole('tab', { name: /Vite App/ });
    act(() => {
      document.dispatchEvent(new CustomEvent('browserTab:navigate', { detail: { sessionId: 's1', url: 'http://localhost:8080/' } }));
    });
    expect(api.open).toHaveBeenCalledWith('s1', 'http://localhost:8080/');
  });
});

describe('BrowserTab picks its view', () => {
  it('uses the session’s own browser when the desktop app offers it', async () => {
    const { api } = fakeApi(TWO);
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserTabs: api };
    try {
      render(<BrowserTab sessionId="s1" />);
      expect(await screen.findByRole('tablist', { name: 'Browser tabs' })).toBeInTheDocument();
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });
});
