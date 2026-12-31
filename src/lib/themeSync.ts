/**
 * themeSync — one theme across every AASC window of this browser or desktop app.
 *
 * Settings live in IndexedDB, which tells nobody about a change and answers only after the app has started. So the
 * theme's name is also kept in localStorage: `static/theme-boot.js` paints it before React runs, and its `storage`
 * event tells the windows already open (a session's own window, a floating AI popup, the queue) to follow.
 * The desktop app also gets the theme's colours, for what it paints before a page exists.
 */
export const THEME_STORAGE_KEY = 'aasc.theme';

/** What a window paints before its page does. */
export interface WindowColours {
  background: string;
  text: string;
  accent: string;
}

/** The current theme's colours, read off <body>, where every theme sets them. Null outside a page. */
export function windowColours(): WindowColours | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const style = getComputedStyle(document.body);
  const read = (name: string): string => style.getPropertyValue(name).trim();
  const colours = { background: read('--bg-primary'), text: read('--text-primary'), accent: read('--accent-cyan') };
  return colours.background && colours.text && colours.accent ? colours : null;
}

/**
 * After this window chose the theme: remember it for the next window, tell the open ones, and tell the desktop app.
 * A window that follows another must not call this: two quick changes would answer each other for ever.
 */
export function shareTheme(name: string): void {
  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) !== name) localStorage.setItem(THEME_STORAGE_KEY, name);
  } catch {
    // Storage is off: this window still has its theme.
  }
  const colours = windowColours();
  if (colours) window.electronAPI?.setWindowColours?.(colours);
}

/** Calls back when another window changes the theme. Returns the unsubscribe. */
export function onThemeFromAnotherWindow(apply: (name: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent): void => {
    if (event.key === THEME_STORAGE_KEY && event.newValue) apply(event.newValue);
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
