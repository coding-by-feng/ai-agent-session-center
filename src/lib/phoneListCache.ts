/**
 * phoneListCache.ts — lists this phone already showed, kept on the phone (Dec 27 2026), so a screen draws the last one
 * at once and the Mac's answer replaces it. Used for the commands and skills (phoneCommands.ts) and Resources →
 * Library (phoneLibraryCache.ts); the Sessions list keeps its own (phoneSessionsCache.ts).
 *
 * This Mac page's own storage: another computer's page never reads it. A copy goes after LIST_MAX_AGE_MS, past
 * MAX_LISTS, when the Mac refuses that list, and on sign-out (see signedOut for the phone app). It is untrusted when read: the caller checks it.
 */
import { isNativeMobileApp } from './platform';

const PREFIX = 'aasc.list.';
/** Older than this, a copy is not drawn. */
export const LIST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Kept at once; the oldest goes first. */
export const MAX_LISTS = 12;
/** One list's largest size, and all of them together: a page's storage holds about 2.5 million characters. */
export const MAX_LIST_CHARS = 800_000;
export const MAX_TOTAL_CHARS = 1_600_000;

/** Goes up at each clearLists: an answer asked for before it is not kept after it (a sign-out with a read under way). */
let epoch = 0;
export const listsEpoch = (): number => epoch;

interface Kept { key: string; at: number; size: number }

/** `{at, data}` is written with `at` first, so the age is read without parsing a whole list. */
const AT = /^\{"at":(\d+),/;

function keptLists(): Kept[] {
  const out: Kept[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const raw = localStorage.getItem(key) ?? '';
    out.push({ key, at: Number(AT.exec(raw)?.[1] ?? 0), size: raw.length });
  }
  return out.sort((a, b) => b.at - a.at);
}

const expired = (at: number, now: number): boolean => now - at > LIST_MAX_AGE_MS || at > now + 60_000;

export function saveList(name: string, data: unknown, now: number = Date.now()): void {
  const key = PREFIX + name;
  try {
    localStorage.removeItem(key);
    const raw = JSON.stringify({ at: now, data });
    if (raw.length > MAX_LIST_CHARS) return;
    let total = raw.length;
    keptLists().forEach((kept, i) => {
      total += kept.size;
      if (i >= MAX_LISTS - 1 || total > MAX_TOTAL_CHARS || expired(kept.at, now)) localStorage.removeItem(kept.key);
    });
    localStorage.setItem(key, raw);
  } catch { /* storage full or off: the next visit waits for the Mac, as before */ }
}

/** The kept copy as `check` returns it; null when there is none, it is too old, or `check` turns it down. */
export function readList<T>(name: string, check: (data: unknown) => T | null, now: number = Date.now()): T | null {
  try {
    const kept = JSON.parse(localStorage.getItem(PREFIX + name) ?? 'null') as { at?: unknown; data?: unknown } | null;
    if (!kept || typeof kept.at !== 'number') return null;
    if (expired(kept.at, now)) {
      dropList(name);
      return null;
    }
    return check(kept.data);
  } catch {
    return null;
  }
}

export function dropList(name: string): void {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch { /* storage off: nothing was kept */ }
}

/**
 * The Mac answered 401 (or 4001). In a browser that is a sign-out: every list goes, and this answers true. In the phone
 * app it is mostly the one-hour session running out while the phone slept: the app proves its key again before it
 * shows the page, so the lists stay. A phone removed on the Mac loses the computer in the app, and with it this page.
 */
export function signedOut(): boolean {
  if (isNativeMobileApp()) return false;
  clearLists();
  return true;
}

/** Every kept list goes. */
export function clearLists(): void {
  epoch += 1;
  try {
    keptLists().forEach((kept) => localStorage.removeItem(kept.key));
  } catch { /* storage off: nothing was kept */ }
}
