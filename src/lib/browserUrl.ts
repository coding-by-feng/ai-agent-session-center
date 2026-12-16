// browserUrl.ts — the session BROWSER tab's URL rules and memory (Dec 8 2026).
//
// Only http: and https: pages are ever shown: a typed `javascript:`, `file:` or `chrome:` address is refused here,
// and Electron's webview gate (electron/browserPanePolicy.ts) refuses them again. A typed address without a scheme
// gets http:// when it names this computer or the LAN (dev servers rarely have TLS), https:// otherwise.
//
// The open BROWSER tab registers an opener, so a click on a web link (terminal, notes, Formatted view, AI popups)
// shows the page there instead of in Chrome; ⌘/Ctrl-click and sign-in pages still go to Chrome (Dec 15 2026: was
// localhost links in the terminal only). Pure apart from localStorage.

/** A localhost link for an open BROWSER tab: `{ sessionId, url }` (DetailPanel's opener → BrowserTab). */
export const BROWSER_NAVIGATE_EVENT = 'browserTab:navigate';

/** Electron defines <webview> only in a window that turned the tag on; everywhere else it is an unknown element. */
export function canUseWebview(): boolean {
  return typeof customElements !== 'undefined' && customElements.get('webview') !== undefined;
}

/** How many typed or visited URLs the empty tab offers. */
export const BROWSER_RECENT_MAX = 5;

const URL_KEY = (sessionId: string): string => `browser-url:${sessionId}`;
const RECENT_KEY = 'browser-recent';

const LOCAL_HOST_RE = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|[\w-]+\.localhost|[\w.-]+\.(test|local))(:\d+)?$/i;
const LAN_IP_RE = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3}){2,3}(:\d+)?$/;
const HOSTISH_RE = /^[\w.-]+(:\d+)?$|^\[[0-9a-f:]+\](:\d+)?$/i;

function parsedHttp(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** A typed address as a full http(s) URL, or null when it is no web address. */
export function normalizeBrowserUrl(input: string): string | null {
  const text = input.trim();
  if (text === '' || /\s/.test(text)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return parsedHttp(text)?.href ?? null;
  // A scheme without slashes (javascript:, data:, about:, mailto:) is refused; "localhost:5173" is a host and port.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null;
  const host = text.split(/[/?#]/, 1)[0];
  if (!HOSTISH_RE.test(host) || !(host.includes('.') || /^localhost(:\d+)?$/i.test(host) || host.startsWith('['))) return null;
  const scheme = LOCAL_HOST_RE.test(host) || LAN_IP_RE.test(host) ? 'http' : 'https';
  return parsedHttp(`${scheme}://${text}`)?.href ?? null;
}

const isLoopbackHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127(\.\d{1,3}){3}$/.test(host);
};

/** Is this a page served by this computer (a dev server)? */
export function isLocalDevUrl(raw: string): boolean {
  const url = parsedHttp(raw);
  return url !== null && isLoopbackHost(url.hostname);
}

const portOf = (url: { port: string; protocol: string }): string => url.port || (url.protocol === 'https:' ? '443' : '80');

/**
 * Is this AASC's own dashboard: the same host and port as this page, or another loopback name for it
 * (`127.0.0.1:3333` / `[::1]:3333` when the page is `localhost:3333`)? Such a page is never shown in the tab, where
 * it would be a second, loopback-trusted dashboard, and a terminal link to it opens the browser as before.
 */
export function isOwnAppUrl(raw: string, here: { hostname: string; port: string; protocol: string } = window.location): boolean {
  const url = parsedHttp(raw);
  if (!url || portOf(url) !== portOf(here)) return false;
  return url.hostname.toLowerCase() === here.hostname.toLowerCase() || (isLoopbackHost(url.hostname) && isLoopbackHost(here.hostname));
}

export function loadBrowserUrl(sessionId: string): string | null {
  try {
    const raw = localStorage.getItem(URL_KEY(sessionId));
    return raw ? parsedHttp(raw)?.href ?? null : null;
  } catch {
    return null;
  }
}

export function saveBrowserUrl(sessionId: string, url: string): void {
  if (!parsedHttp(url)) return;
  try { localStorage.setItem(URL_KEY(sessionId), url); } catch { /* storage full or off: the tab still works */ }
}

export function recentBrowserUrls(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((u): u is string => typeof u === 'string' && parsedHttp(u) !== null).slice(0, BROWSER_RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberRecentUrl(url: string): void {
  if (!parsedHttp(url)) return;
  const next = [url, ...recentBrowserUrls().filter((u) => u !== url)].slice(0, BROWSER_RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

type Opener = (url: string) => void;
let opener: Opener | null = null;

/** The open BROWSER tab says it can take links; returns its own unregister (a no-op once another took over). */
export function setBrowserTabOpener(fn: Opener | null): () => void {
  opener = fn;
  return () => {
    if (opener === fn) opener = null;
  };
}

/**
 * A sign-in or authorization page (an agent CLI's login, OAuth, a device code): it stays in the person's own browser,
 * where they are signed in and where a provider may refuse an embedded page.
 */
export function isSignInUrl(raw: string): boolean {
  const url = parsedHttp(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  if (/^(accounts|auth|login|signin|sso|id)\./.test(host)) return true;
  return /\/(oauth2?|authorize|auth|login|signin|sign-in|sso|device)(\/|$)/i.test(url.pathname);
}

/** Held keys that ask for the person's own browser instead of the BROWSER tab. */
export interface LinkModifiers {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Open a web link in the session's BROWSER tab (Dec 15 2026). False, and nothing done, when the caller should open
 * the person's browser instead: ⌘/Ctrl/Shift held, a sign-in page, no BROWSER tab (Lite, phone, a pop-out window)
 * or not a web link.
 */
export function openWebLinkInTab(url: string, mods: LinkModifiers = {}): boolean {
  if (mods.metaKey || mods.ctrlKey || mods.shiftKey) return false;
  if (isSignInUrl(url)) return false;
  return openInBrowserTab(url);
}

/**
 * A rendered link's click (notes, Formatted view, AI popups): opens it in the BROWSER tab and stops the anchor's own
 * new-window open; anything openWebLinkInTab declines keeps the anchor's `target="_blank"`.
 */
export function handleWebLinkClick(
  e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; preventDefault(): void; stopPropagation(): void },
  href: string | undefined,
): void {
  if (!href || e.button !== 0) return;
  if (openWebLinkInTab(href, e)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** Shows the URL in the open BROWSER tab; false when there is none (the caller opens Chrome instead). */
export function openInBrowserTab(url: string): boolean {
  const ok = parsedHttp(url);
  if (!ok || !opener || isOwnAppUrl(ok.href)) return false;
  opener(ok.href);
  return true;
}
