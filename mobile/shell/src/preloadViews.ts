// preloadViews.ts — the other paired computers' pages, loaded in the background (Dec 16 2026), so a chip on the page's
// devices switcher brings one to the front at once instead of finding it, signing in and loading its page.
//
// After the first computer opens, each other computer the session list would sign in to (allSessions.listableMacs:
// active, not refused at every address, one row per shared address) is reached, signed in to with its own key, given
// its session cookie, and its page loaded in its own hidden view (ComputerViews.preload), all at once (Dec 19 2026). Nothing is
// saved: the computer used last stays the one the user opened, and a refusal is only reported (`onRefused`) so the
// key is never proved at that address again (each failed proof costs that computer a login-limit strike).
// At most MAX_VIEWS views, the open one included. A computer that is off is skipped: its chip opens it as before.
import { listableMacs, refusalKey } from './allSessions.js';
import { withComputerList } from './computerList.js';
import { isAllowedNavigation } from './connectionPlan.js';
import type { ComputerViews, ShellDeps } from './native.js';
import { openSession } from './pairingClient.js';
import { returnUrl } from './reauth.js';
import { allowedOrigins, allowedPins, readMacCredentials, type SavedMac } from './savedMacs.js';
import { reach, SESSION_COOKIE_MAX_AGE } from './shellFlows.js';

/** Views kept loaded at once, the open one included (each costs the phone about 100–150 MB). */
export const MAX_VIEWS = 4;

export type PreloadOutcome = 'loaded' | 'offline' | 'skipped';

type PreloadDeps = Pick<ShellDeps, 'requester' | 'http' | 'vault' | 'cookies' | 'navigator'>;

/** One computer's page, signed in to and loaded hidden. Never rejects. */
export async function preloadOne(
  deps: PreloadDeps, views: ComputerViews, macs: readonly SavedMac[], mac: SavedMac, onRefused: (key: string) => void,
): Promise<PreloadOutcome> {
  try {
    const reached = await reach(deps, mac);
    if (!reached) return 'offline';
    const creds = await readMacCredentials(deps.vault, mac.id).catch(() => null);
    if (!creds) return 'skipped';
    const session = await openSession(deps.http, reached.origin, creds);
    if (session.status === 'unreachable') return 'offline';
    if (session.status === 'revoked' && !session.verified) onRefused(refusalKey(mac.id, reached.origin));
    if (session.status !== 'ok') return 'skipped';
    const url = withComputerList(returnUrl(reached.origin, '/'), macs, mac.id);
    if (!isAllowedNavigation(url, macs.map((m) => (m.id === mac.id ? { ...m, lastPath: reached.kind } : m)))) return 'skipped';
    await deps.cookies.set(reached.origin, session.token, SESSION_COOKIE_MAX_AGE);
    await deps.navigator.allowOrigins([...new Set([...allowedOrigins(macs), reached.origin])], allowedPins(macs));
    await views.preload(mac.id, url);
    return 'loaded';
  } catch {
    return 'skipped';
  }
}

/**
 * Every other computer worth loading, after `openId` opened, in parallel (Dec 19 2026: one at a time left the last
 * one far behind on a slow network). `only` limits the run to those ids (a retry of the ones that were off).
 * `proceed` is asked before each page is put in its view: once the app went elsewhere (a sign-in, a call, a reload)
 * nothing more is loaded. Answers what happened to each one tried.
 */
export async function preloadComputers(
  deps: PreloadDeps,
  views: ComputerViews,
  macs: readonly SavedMac[],
  openId: string,
  refused: readonly string[],
  opts: { proceed: () => boolean; onRefused: (key: string) => void; only?: ReadonlySet<string> },
): Promise<Map<string, PreloadOutcome>> {
  const others = listableMacs(macs, openId, refused)
    .filter((m) => m.id !== openId)
    .slice(0, MAX_VIEWS - 1)
    .filter((m) => !opts.only || opts.only.has(m.id));
  if (!opts.proceed()) return new Map();
  const gated: ComputerViews = {
    ...views,
    preload: (id, url) => (opts.proceed() ? views.preload(id, url) : Promise.resolve()),
  };
  const outcomes = await Promise.all(others.map((mac) => preloadOne(deps, gated, macs, mac, opts.onRefused)));
  return new Map(others.map((mac, i) => [mac.id, outcomes[i]]));
}
