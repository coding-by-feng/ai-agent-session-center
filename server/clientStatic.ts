// clientStatic.ts — serves the built React app (dist/client).
//
// A hashed build file that isn't there is a 404, never the SPA fallback's index.html. A page
// still running an older build (the phone app left in the background while this Mac's AASC was
// updated) asks for its old chunk names; as HTML they fail as a "module" with a MIME error.
// The page's chunk-reload guard (src/lib/chunkReload.ts) reloads once and picks up the new build.
//
// Dec 19 2026 (phone plan C2): a build file under /assets is named by its content hash, so it never changes; it is
// cached for a year (`immutable`) and a phone switching to a Mac whose page it loaded before needs no network for
// it. index.html and every other file are revalidated each time (`no-cache`), so a new build is picked up at once.
import express, { type Express } from 'express';
import { basename, sep } from 'node:path';

/** A Vite build file name: `<name>-<hash>.<ext>`, the hash 8 or more URL-safe characters. */
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export function isHashedAsset(filePath: string): boolean {
  return filePath.includes(`${sep}assets${sep}`) && HASHED.test(basename(filePath));
}

export function mountClientStatic(app: Express, clientDir: string): void {
  app.use(express.static(clientDir, {
    setHeaders: (res, filePath) => {
      res.setHeader('Cache-Control', isHashedAsset(filePath) ? IMMUTABLE_CACHE : 'no-cache');
    },
  }));
  app.use('/assets', (_req, res) => {
    res.status(404).end();
  });
}
