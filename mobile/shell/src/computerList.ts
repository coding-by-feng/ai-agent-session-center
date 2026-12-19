// computerList.ts — the devices switcher on a computer's Sessions page (Dec 9 2026).
//
// A Mac's page knows only its own Mac, so the app hands it this phone's saved computers when it opens one: ids and
// names, nothing else (never sessions, keys or addresses: allSessions.ts). They ride in the URL's fragment, which no
// request sends, and the page reads them once (src/lib/chat/thisPhone.ts readShellComputers). A chip on the page
// comes back as `?tap=1&open=<id>`, and the app opens that computer only when the id is one of its saved, approved
// rows; anything else shows the list, as the old button did.
import type { SavedMac } from './savedMacs.js';

/** The fragment key the page reads. Keep in step with src/lib/chat/thisPhone.ts SHELL_COMPUTERS_KEY. */
export const COMPUTERS_FRAGMENT_KEY = 'aasc-computers';
/** More than anyone pairs; bounds the URL. */
export const MAX_COMPUTERS = 20;
/** A name longer than this is cut: the chip shows about 20 characters anyway. */
export const MAX_COMPUTER_NAME = 60;

export interface ComputerEntry {
  id: string;
  name: string;
  /** The computer this page belongs to. */
  current?: true;
  /** Dec 19 2026: how many of its sessions wait on the user, when the app read it lately; absent when unknown. */
  needsYou?: number;
}

/** Needs-you counts by computer id, as the app last read them (app.ts). */
export type NeedsYouCounts = ReadonlyMap<string, number>;

/** The approved computers as the page's list: the open one marked, at most MAX_COMPUTERS. */
export function computerEntries(macs: readonly SavedMac[], currentId: string, counts: NeedsYouCounts = new Map()): ComputerEntry[] {
  return macs
    .filter((m) => m.status === 'active')
    .slice(0, MAX_COMPUTERS)
    .map((m) => {
      const n = counts.get(m.id);
      return {
        id: m.id,
        name: m.name.slice(0, MAX_COMPUTER_NAME),
        ...(m.id === currentId ? { current: true as const } : {}),
        ...(n !== undefined ? { needsYou: n } : {}),
      };
    });
}

/**
 * `url` with the list in its fragment. Unchanged when the URL already has a fragment (it means something else there)
 * or when there is nothing to switch to (one computer, or none approved).
 */
export function withComputerList(url: string, macs: readonly SavedMac[], currentId: string, counts?: NeedsYouCounts): string {
  if (url.includes('#')) return url;
  const list = computerEntries(macs, currentId, counts);
  if (list.length < 2) return url;
  return `${url}#${COMPUTERS_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(list))}`;
}

/** The saved, approved computer a page's chip asked for (`?tap=1&open=<id>`), or null. */
export function requestedComputer(search: URLSearchParams, macs: readonly SavedMac[]): SavedMac | null {
  const id = search.get('open');
  if (!id) return null;
  return macs.find((m) => m.id === id && m.status === 'active') ?? null;
}
