// browserUrl.test.ts — the session BROWSER tab's URL rules and memory (Dec 8 2026).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  normalizeBrowserUrl, isLocalDevUrl, loadBrowserUrl, saveBrowserUrl, recentBrowserUrls, rememberRecentUrl,
  setBrowserTabOpener, openInBrowserTab, isOwnAppUrl, BROWSER_RECENT_MAX,
} from './browserUrl';

beforeEach(() => {
  localStorage.clear();
  setBrowserTabOpener(null);
});

describe('normalizeBrowserUrl', () => {
  it('adds http:// to a local address and https:// to anything else', () => {
    expect(normalizeBrowserUrl('localhost:5173')).toBe('http://localhost:5173/');
    expect(normalizeBrowserUrl(' 127.0.0.1:3000/app ')).toBe('http://127.0.0.1:3000/app');
    expect(normalizeBrowserUrl('dev.test')).toBe('http://dev.test/');
    expect(normalizeBrowserUrl('192.168.4.10:8080')).toBe('http://192.168.4.10:8080/');
    expect(normalizeBrowserUrl('example.com/docs')).toBe('https://example.com/docs');
    expect(normalizeBrowserUrl('http://localhost:5173/#x')).toBe('http://localhost:5173/#x');
  });

  it('refuses every scheme but http and https, and text that is no address', () => {
    for (const bad of ['', '   ', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'chrome://settings', 'about:blank', 'two words', 'ftp://x.com']) {
      expect(normalizeBrowserUrl(bad), bad).toBeNull();
    }
  });
});

describe('isLocalDevUrl', () => {
  it('is this computer only', () => {
    expect(isLocalDevUrl('http://localhost:5173/')).toBe(true);
    expect(isLocalDevUrl('http://127.0.0.1:3000')).toBe(true);
    expect(isLocalDevUrl('http://[::1]:8000/')).toBe(true);
    expect(isLocalDevUrl('http://app.localhost:3000')).toBe(true);
    expect(isLocalDevUrl('http://0.0.0.0:4000')).toBe(true);
    expect(isLocalDevUrl('https://example.com')).toBe(false);
    expect(isLocalDevUrl('http://localhost.evil.com')).toBe(false);
    expect(isLocalDevUrl('not a url')).toBe(false);
  });
});

describe('memory', () => {
  it('keeps the last URL per session', () => {
    saveBrowserUrl('s1', 'http://localhost:5173/');
    saveBrowserUrl('s2', 'http://localhost:3000/');
    expect(loadBrowserUrl('s1')).toBe('http://localhost:5173/');
    expect(loadBrowserUrl('s2')).toBe('http://localhost:3000/');
    expect(loadBrowserUrl('s3')).toBeNull();
  });

  it('never hands back a stored URL that fails the rules', () => {
    localStorage.setItem('browser-url:s1', 'javascript:alert(1)');
    expect(loadBrowserUrl('s1')).toBeNull();
  });

  it('keeps a short recent list, newest first, without repeats', () => {
    for (let i = 0; i < BROWSER_RECENT_MAX + 2; i += 1) rememberRecentUrl(`http://localhost:${3000 + i}/`);
    rememberRecentUrl('http://localhost:3003/');
    const recent = recentBrowserUrls();
    expect(recent).toHaveLength(BROWSER_RECENT_MAX);
    expect(recent[0]).toBe('http://localhost:3003/');
    expect(new Set(recent).size).toBe(recent.length);
  });
});

describe('openInBrowserTab', () => {
  it('hands a link to the open BROWSER tab, or says no one took it', () => {
    expect(openInBrowserTab('http://localhost:5173/')).toBe(false);
    const opener = vi.fn();
    setBrowserTabOpener(opener);
    expect(openInBrowserTab('http://localhost:5173/')).toBe(true);
    expect(opener).toHaveBeenCalledWith('http://localhost:5173/');
    expect(openInBrowserTab('javascript:alert(1)')).toBe(false);
  });

  it('a stale opener clearing itself does not clear a newer one', () => {
    const a = vi.fn();
    const b = vi.fn();
    const clearA = setBrowserTabOpener(a);
    setBrowserTabOpener(b);
    clearA();
    expect(openInBrowserTab('http://localhost:1/')).toBe(true);
    expect(b).toHaveBeenCalled();
  });
});

describe('isOwnAppUrl', () => {
  const here = { hostname: 'localhost', port: '3333', protocol: 'http:' };
  it('is AASC under any loopback name on its port, never another port or host', () => {
    expect(isOwnAppUrl('http://localhost:3333/', here)).toBe(true);
    expect(isOwnAppUrl('http://127.0.0.1:3333/x', here)).toBe(true);
    expect(isOwnAppUrl('http://[::1]:3333/', here)).toBe(true);
    expect(isOwnAppUrl('http://localhost:5173/', here)).toBe(false);
    expect(isOwnAppUrl('http://example.com:3333/', here)).toBe(false);
    const lan = { hostname: '192.168.1.5', port: '3333', protocol: 'http:' };
    expect(isOwnAppUrl('http://192.168.1.5:3333/', lan)).toBe(true);
    expect(isOwnAppUrl('http://localhost:3333/', lan)).toBe(false);
  });

  it('a link to AASC itself is not taken by the tab (it opens the browser as before)', () => {
    const opener = vi.fn();
    setBrowserTabOpener(opener);
    expect(openInBrowserTab(`${window.location.origin}/`)).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });
});

describe('web links in rendered text (Dec 15 2026)', () => {
  const click = (over: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({
    button: 0, metaKey: false, ctrlKey: false, shiftKey: false,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...over,
  });

  it('knows a sign-in page', async () => {
    const { isSignInUrl } = await import('./browserUrl');
    expect(isSignInUrl('https://accounts.google.com/x')).toBe(true);
    expect(isSignInUrl('https://claude.com/cai/oauth/authorize?x=1')).toBe(true);
    expect(isSignInUrl('https://github.com/login/device')).toBe(true);
    expect(isSignInUrl('https://example.com/docs/authoring')).toBe(false);
    expect(isSignInUrl('https://example.com/')).toBe(false);
  });

  it('opens a plain click in the BROWSER tab and stops the new window; ⌘-click and no tab keep it', async () => {
    const { handleWebLinkClick } = await import('./browserUrl');
    const opener = vi.fn();
    const e = click();
    handleWebLinkClick(e, 'https://example.com/a');
    expect(e.preventDefault).not.toHaveBeenCalled(); // no tab yet

    const clear = setBrowserTabOpener(opener);
    const plain = click();
    handleWebLinkClick(plain, 'https://example.com/a');
    expect(opener).toHaveBeenCalledWith('https://example.com/a');
    expect(plain.preventDefault).toHaveBeenCalled();

    const meta = click({ metaKey: true });
    handleWebLinkClick(meta, 'https://example.com/b');
    const middle = click({ button: 1 });
    handleWebLinkClick(middle, 'https://example.com/c');
    const mail = click();
    handleWebLinkClick(mail, 'mailto:a@b.c');
    expect(opener).toHaveBeenCalledTimes(1);
    expect(meta.preventDefault).not.toHaveBeenCalled();
    expect(mail.preventDefault).not.toHaveBeenCalled();
    clear();
  });
});
