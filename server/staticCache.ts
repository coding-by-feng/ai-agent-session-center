// staticCache.ts — how long a device may keep a file of the built UI (Nov 2026).
//
// express.static's default is "check with the server every time" (max-age=0): each reopen of the page
// cost one round trip per build file, on the very links where round trips are slow. Vite names every file
// it puts in `assets/` after a hash of its content, so such a file never changes under its name: a device
// may keep it for good. The page itself (index.html) is still checked on every open, which is how a new
// build is noticed; its chunk names then differ and are fetched fresh.
import { basename, dirname } from 'path';
import type { Request, Response } from 'express';

/** `name-<8 hash characters>.ext` (also `.min-<hash>.mjs`, and Vite's extension-less `NAME-<hash>.`). */
const HASHED_NAME_RE = /-([A-Za-z0-9_-]{8})(?:\.[A-Za-z0-9]+)*\.?$/;

export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/** A file Vite emitted into an `assets` folder under a content-hashed name. */
export function isHashedAsset(filePath: string): boolean {
  if (basename(dirname(filePath)) !== 'assets') return false;
  const hash = HASHED_NAME_RE.exec(basename(filePath))?.[1];
  // Eight lowercase letters are far more likely a word (`user-settings.js`) than a hash, which mixes
  // cases and digits. A real hash that happens to be all lowercase (about 1 in 1 400) is merely checked
  // with the server on each open, as every file used to be.
  return hash !== undefined && /[^a-z]/.test(hash);
}

/** For `express.static`'s `setHeaders`: called only when a file is really being served. */
export function setStaticCacheHeaders(res: Response, filePath: string): void {
  // The page and every file without a content hash: checked with the server each time (phone plan C2, Dec 19 2026).
  res.setHeader('Cache-Control', isHashedAsset(filePath) ? IMMUTABLE_CACHE : 'no-cache');
}

/**
 * A build file that isn't there is a 404, never the SPA fallback's index.html, and never kept: a page
 * still running an older build asks for its old chunk names, reloads once, and must then get the new ones.
 */
export function missingAsset(_req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).end();
}
