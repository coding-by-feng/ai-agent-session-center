/**
 * shellComputers.ts — the phone app's computers, for the devices switcher at the top of Sessions (Dec 9 2026).
 *
 * This page is served by one Mac and knows only that Mac. When the phone app opens it, the app puts its saved,
 * approved computers (ids and names, never sessions or keys) in the URL fragment (`#aasc-computers=`,
 * mobile/shell/src/computerList.ts). The page reads it once, keeps it for this tab (sessionStorage, so a reload keeps
 * the chips) and takes it off the address. It is untrusted input: anything not shaped like the app's list is dropped.
 * A chip goes to the app's own page with `?tap=1&open=<id>`, and the app opens that computer if it is one of its own.
 */
import { nativeShellHomeUrl } from './thisPhone';

/** Keep in step with mobile/shell/src/computerList.ts COMPUTERS_FRAGMENT_KEY. */
export const SHELL_COMPUTERS_KEY = 'aasc-computers';
const STORAGE_KEY = 'aasc.shellComputers';
const MAX_COMPUTERS = 20;
const MAX_NAME = 60;
/** = mobile/shell/src/savedMacs.ts ID. */
const ID = /^[A-Za-z0-9-]{8,64}$/;

export interface ShellComputer {
  id: string;
  name: string;
  current: boolean;
  /** Dec 19 2026: sessions waiting on the user there, as the app last read it; absent when unknown. */
  needsYou?: number;
}

/** The event the phone app sends a kept page with its list again (ComputerViewsPlugin `tell`, Dec 19 2026). */
export const SHELL_COMPUTERS_EVENT = 'aasc-computers';
const MAX_COUNT = 999;

/** Pure: the app's list from its JSON, or null when it isn't one (fewer than two, or no current one). */
export function parseShellComputers(raw: string | null | undefined): ShellComputer[] | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  const seen = new Set<string>();
  const list: ShellComputer[] = [];
  for (const item of data.slice(0, MAX_COMPUTERS)) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, current, needsYou } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id)) continue;
    // Control characters out, spaces folded: it is drawn as a chip label.
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    const clean = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
    if (!clean) continue;
    seen.add(id);
    const count = typeof needsYou === 'number' && Number.isInteger(needsYou) && needsYou >= 0 ? Math.min(needsYou, MAX_COUNT) : undefined;
    list.push({ id, name: clean, current: current === true, ...(count !== undefined ? { needsYou: count } : {}) });
  }
  if (list.length < 2 || list.filter((c) => c.current).length !== 1) return null;
  return list;
}

/** Pure: the list's JSON out of a location hash ("#aasc-computers=…"), or null. */
export function computersFromHash(hash: string): string | null {
  const prefix = `#${SHELL_COMPUTERS_KEY}=`;
  if (!hash.startsWith(prefix)) return null;
  try {
    return decodeURIComponent(hash.slice(prefix.length));
  } catch {
    return null;
  }
}

/**
 * The phone app's computers for this page, or null (a phone browser, an older app, one computer). Takes the list off
 * the address the first time, so a copied link never carries it.
 */
export function readShellComputers(): ShellComputer[] | null {
  if (typeof window === 'undefined') return null;
  const fromHash = computersFromHash(window.location.hash);
  if (fromHash !== null) {
    const list = parseShellComputers(fromHash);
    try {
      if (list) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch { /* storage off: the chips last until the next load */ }
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    return list;
  }
  try {
    return parseShellComputers(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * Dec 19 2026: follow the list the phone app sends this page again (fresh needs-you counts). A detail that isn't the
 * app's list shape is ignored, as a bad fragment is. Returns the unsubscribe.
 */
export function onShellComputers(listener: (list: ShellComputer[]) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handle = (e: Event) => {
    const detail = (e as CustomEvent<unknown>).detail;
    const list = parseShellComputers(typeof detail === 'string' ? detail : null);
    if (!list) return;
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { /* the chips last until the next load */ }
    listener(list);
  };
  window.addEventListener(SHELL_COMPUTERS_EVENT, handle);
  return () => window.removeEventListener(SHELL_COMPUTERS_EVENT, handle);
}

/** The app's page that opens computer `id`, or null outside the phone app. */
export function shellOpenComputerUrl(id: string, userAgent?: string): string | null {
  const home = nativeShellHomeUrl(userAgent);
  return home && ID.test(id) ? `${home}&open=${encodeURIComponent(id)}` : null;
}
