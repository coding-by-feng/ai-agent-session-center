// BrowserTab.test.tsx — the session BROWSER tab (Dec 8 2026). jsdom has no Electron <webview>: the iframe path runs
// as is, and the webview path runs with canUseWebview forced on and the element's methods stubbed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import BrowserTab from './BrowserTab';
import * as browserUrl from '@/lib/browserUrl';

vi.mock('@/lib/browserUrl', async (orig) => ({
  ...(await orig<typeof import('@/lib/browserUrl')>()),
  canUseWebview: vi.fn(() => false),
}));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(browserUrl.canUseWebview).mockReturnValue(false);
});

const type = (text: string) => {
  const input = screen.getByRole('textbox', { name: 'Address' });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest('form')!);
};

describe('BrowserTab in a browser dashboard (iframe)', () => {
  it('starts empty, then shows a typed address and remembers it for the session', () => {
    render(<BrowserTab sessionId="s1" />);
    expect(screen.getByText('Open a page to see it here.')).toBeTruthy();
    type('localhost:5173');
    expect(screen.getByTitle('Browser page').getAttribute('src')).toBe('http://localhost:5173/');
    expect(localStorage.getItem('browser-url:s1')).toBe('http://localhost:5173/');
    // A cross-origin frame's history is closed: no ‹ ›.
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('refuses what is no web address, and AASC itself', () => {
    render(<BrowserTab sessionId="s1" />);
    type('javascript:alert(1)');
    expect(screen.getByRole('alert').textContent).toBe('Type a web address, like localhost:5173.');
    type(window.location.origin);
    expect(screen.getByRole('alert').textContent).toBe('That is this AASC itself.');
    expect(screen.queryByTitle('Browser page')).toBeNull();
  });

  it('opens on the session’s last page, and offers recent pages when there is none', () => {
    localStorage.setItem('browser-recent', JSON.stringify(['http://localhost:3001/']));
    const { unmount } = render(<BrowserTab sessionId="s2" />);
    fireEvent.click(screen.getByRole('button', { name: 'localhost:3001' }));
    expect(screen.getByTitle('Browser page').getAttribute('src')).toBe('http://localhost:3001/');
    unmount();
    render(<BrowserTab sessionId="s2" />);
    expect(screen.getByTitle('Browser page').getAttribute('src')).toBe('http://localhost:3001/');
  });

  it('a terminal link for this session navigates; one for another session does not', () => {
    render(<BrowserTab sessionId="s1" />);
    act(() => { document.dispatchEvent(new CustomEvent(browserUrl.BROWSER_NAVIGATE_EVENT, { detail: { sessionId: 's9', url: 'http://localhost:1/' } })); });
    expect(screen.queryByTitle('Browser page')).toBeNull();
    act(() => { document.dispatchEvent(new CustomEvent(browserUrl.BROWSER_NAVIGATE_EVENT, { detail: { sessionId: 's1', url: 'http://localhost:4000/' } })); });
    expect(screen.getByTitle('Browser page').getAttribute('src')).toBe('http://localhost:4000/');
  });

  it('↗ opens the page in a real browser', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<BrowserTab sessionId="s1" />);
    type('localhost:5173');
    fireEvent.click(screen.getByRole('button', { name: 'Open in your browser' }));
    expect(open).toHaveBeenCalledWith('http://localhost:5173/', '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });
});

describe('BrowserTab in the desktop app (<webview>)', () => {
  function stubWebview(el: Element) {
    const view = el as HTMLElement & Record<string, unknown>;
    let at = 'http://localhost:5173/';
    view.loadURL = vi.fn(async (u: string) => { at = u; });
    view.reload = vi.fn();
    view.goBack = vi.fn();
    view.goForward = vi.fn();
    view.canGoBack = () => true;
    view.canGoForward = () => false;
    view.getURL = () => at;
    return view;
  }
  const fire = (el: Element, type: string, fields: Record<string, unknown>) =>
    act(() => { el.dispatchEvent(Object.assign(new Event(type), fields)); });

  it('follows the page: address, history and failures; an aborted load is no failure', () => {
    vi.mocked(browserUrl.canUseWebview).mockReturnValue(true);
    localStorage.setItem('browser-url:s1', 'http://localhost:5173/');
    const { container } = render(<BrowserTab sessionId="s1" />);
    const el = container.querySelector('webview')!;
    expect(el.getAttribute('src')).toBe('http://localhost:5173/');
    expect(el.getAttribute('allowpopups')).toBe('true');
    stubWebview(el);

    fire(el, 'did-navigate', { url: 'http://localhost:5173/about' });
    expect((screen.getByRole('textbox', { name: 'Address' }) as HTMLInputElement).value).toBe('http://localhost:5173/about');
    expect(localStorage.getItem('browser-url:s1')).toBe('http://localhost:5173/about');
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false);

    fire(el, 'did-fail-load', { errorCode: -3, isMainFrame: true, validatedURL: 'http://localhost:5173/' });
    expect(screen.queryByRole('alert')).toBeNull();
    fire(el, 'did-fail-load', { errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', isMainFrame: true, validatedURL: 'http://localhost:5173/' });
    expect(screen.getByRole('alert').textContent).toContain('localhost:5173 didn’t load (ERR_CONNECTION_REFUSED).');
  });

  it('a page changing its own URL never overwrites what is being typed', () => {
    vi.mocked(browserUrl.canUseWebview).mockReturnValue(true);
    localStorage.setItem('browser-url:s1', 'http://localhost:5173/');
    const { container } = render(<BrowserTab sessionId="s1" />);
    const el = container.querySelector('webview')!;
    stubWebview(el);
    const input = screen.getByRole('textbox', { name: 'Address' }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: 'localhost:80' } });
    fire(el, 'did-navigate-in-page', { url: 'http://localhost:5173/#/page2', isMainFrame: true });
    expect(input.value).toBe('localhost:80');
    expect(localStorage.getItem('browser-url:s1')).toBe('http://localhost:5173/#/page2');
  });

  it('a typed address goes through loadURL, not a remount', () => {
    vi.mocked(browserUrl.canUseWebview).mockReturnValue(true);
    localStorage.setItem('browser-url:s1', 'http://localhost:5173/');
    const { container } = render(<BrowserTab sessionId="s1" />);
    const view = stubWebview(container.querySelector('webview')!);
    type('localhost:3001');
    expect(view.loadURL).toHaveBeenCalledWith('http://localhost:3001/');
    expect(container.querySelector('webview')).toBe(view);
  });
});
