/**
 * protectedPaths — what no other computer reaches through AASC's file routes, whatever project it works in (security
 * review, Dec 31 2026): AASC's own data (levels, password hash, owner token), the home folder itself and anything above
 * it, `~/Library`, and the home folder's hidden folders. Someone who can write `peer-control.json` sets their own level.
 *
 * Folders are compared by what they are on the disk (device and inode), not by how the path is spelled: macOS also
 * reaches the home folder through `/System/Volumes/Data`, and a path may differ in letter case.
 */
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { peerControlDataDir } from './peerControl/records.js';

/** AASC's own files, refused by name wherever another AASC keeps them. */
export const AASC_FILE_NAMES: readonly string[] = ['peer-control.json', 'owner.token'];
/** iCloud Drive and other synced folders are kept in ~/Library, and people keep projects there. */
const SYNCED_IN_LIBRARY: ReadonlySet<string> = new Set(['mobile documents', 'cloudstorage']);
/** The Mac's second name for its data volume, and what is above it. */
const ABOVE_DATA_VOLUME: ReadonlySet<string> = new Set(['/System', '/System/Volumes', '/System/Volumes/Data']);

/** `unknown`: it opens, but nothing says where it really is (`/.vol/<device>/<inode>` on a Mac). */
export type ProtectedPlace = 'home' | 'above-home' | 'hidden' | 'library' | 'aasc-data' | 'unknown';
interface Step { path: string; id: string }

const idOf = (path: string): Promise<string | null> => stat(path, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => null);

/** The folder (or file) and each one above it, nearest first; what doesn't exist yet is left out. */
async function chainOf(path: string): Promise<Step[]> {
  const steps: Step[] = [];
  for (let at = path; ; at = dirname(at)) {
    const id = await idOf(at);
    if (id !== null) steps.push({ path: at, id });
    if (dirname(at) === at) return steps;
  }
}

const realOf = (path: string): Promise<string> => realpath(path).catch(() => path);

/** Where the path really is, for one that may not exist yet: its nearest existing folder's real place, and the rest. */
async function realTarget(path: string): Promise<{ real: string; whole: boolean } | null> {
  for (let at = path; ; at = dirname(at)) {
    const real = await realpath(at).catch(() => null);
    if (real === null && (await idOf(at)) !== null) return null;
    if (real !== null) return { real: join(real, relative(at, path)), whole: at === path };
    if (dirname(at) === at) return { real: path, whole: false };
  }
}

/** Another AASC's data folder (a second server's, a project's own `data/`)? */
function looksLikeAascData(folder: string): boolean {
  const has = (...name: string[]): boolean => existsSync(join(folder, ...name));
  return AASC_FILE_NAMES.some((name) => has(name)) || (has('server-config.json') && (has('sessions.db') || has('data', 'sessions.db')));
}

/** For a .zip another device asks for: leaves out an AASC data folder met on the way down, and its files by name. */
export const keepInRemoteZip = (path: string): boolean => !AASC_FILE_NAMES.includes(basename(path).toLowerCase()) && !looksLikeAascData(path);

/** Which protected place this absolute path is in, or null. */
export async function protectedPlaceOf(path: string): Promise<ProtectedPlace | null> {
  const target = await realTarget(path);
  if (target === null) return 'unknown';
  const { real, whole } = target;
  if (AASC_FILE_NAMES.includes(basename(real).toLowerCase())) return 'aasc-data';
  const chain = await chainOf(real);
  const home = await realOf(homedir());
  const homeChain = await chainOf(home);
  const homeId = homeChain[0]?.path === home ? homeChain[0].id : null;
  if (whole && chain[0] !== undefined) {
    if (chain[0].id === homeId) return 'home';
    if (ABOVE_DATA_VOLUME.has(real) || homeChain.some((s) => s.id === chain[0].id)) return 'above-home';
  }
  const at = homeId === null ? -1 : chain.findIndex((s) => s.id === homeId);
  // Only folders below home count as AASC's when the path is in home: a server told to keep its data in the home folder
  // itself must not close every project in it.
  const own = (at === -1 ? chain : chain.slice(0, at)).filter((s) => !homeChain.some((h) => h.id === s.id));
  const dataId = await idOf(peerControlDataDir());
  if (dataId !== null && own.some((s) => s.id === dataId)) return 'aasc-data';
  if (at !== -1) {
    const [top = '', next = ''] = relative(chain[at].path, real).split(/[\\/]/).map((s) => s.toLowerCase());
    if (top.startsWith('.')) return 'hidden';
    if (top === 'library' && !SYNCED_IN_LIBRARY.has(next)) return 'library';
  }
  return own.some((s) => looksLikeAascData(s.path)) ? 'aasc-data' : null;
}

/** AASC's data folder's path inside `folder` ('' when it is the folder itself), or null when it isn't in there. */
export async function aascDataInside(folder: string): Promise<string | null> {
  const id = await idOf(folder);
  if (id === null) return null;
  const data = await realOf(peerControlDataDir());
  const above = (await chainOf(data)).find((s) => s.id === id);
  return above ? relative(above.path, data) : null;
}
