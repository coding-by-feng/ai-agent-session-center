// assetCompression.ts — each build file is compressed once and the result kept (Nov 2026).
//
// httpCompression.ts compresses an answer while it is being sent, every time. For the dashboard's
// 1.7 MB entry file that measured 0.4 to 2.3 s on a 2 vCPU box, paid again on every first load from
// any device. A file Vite emitted under a content-hashed name never changes under that name, so here
// its compressed bytes are made once (off the event loop, on zlib's thread pool) and kept in memory.
//
// Mounted ahead of express.static on an `assets` folder. It answers only what it is sure of: a GET or
// HEAD from another device, for a content-hashed file directly in that folder, of a type that
// compresses, with no byte range. Everything else falls through to the plain file server unchanged,
// and so does any failure here.
import { stat, readFile } from 'fs/promises';
import { extname, join } from 'path';
import { promisify } from 'util';
import { brotliCompress, constants as zlib, gzip } from 'zlib';
import type { Request, RequestHandler } from 'express';
import { isLocalRequest } from './requestLocality.js';
import { IMMUTABLE_CACHE, isHashedAsset } from './staticCache.js';

export type AssetEncoding = 'br' | 'gzip';

export interface AssetCompressionDeps {
  compress?: (encoding: AssetEncoding, data: Buffer) => Promise<Buffer>;
  /** Total compressed bytes kept. The whole dashboard compresses to about 2 MB. */
  maxCacheBytes?: number;
  isLocal?: (req: Request) => boolean;
}

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Done once per file, so a little more effort than the per-answer middleware spends. */
export async function defaultCompress(encoding: AssetEncoding, data: Buffer): Promise<Buffer> {
  if (encoding === 'gzip') return gzipAsync(data, { level: 6 });
  return brotli(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 6, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length } });
}

/** One path segment of plain characters: what Vite names a file. No slash, no escape, no control character. */
const FILE_NAME_RE = /^\/([A-Za-z0-9][A-Za-z0-9._-]{0,200})$/;
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.map', '.html', '.txt', '.wasm']);
const MIN_BYTES = 1024;
const DEFAULT_MAX_CACHE_BYTES = 16 * 1024 * 1024;

/** The best encoding this device accepts, or null. `q=0` is a refusal. */
export function pickEncoding(header: string): AssetEncoding | null {
  const accepted = new Set<string>();
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) continue;
    accepted.add(name.trim());
  }
  if (accepted.has('br')) return 'br';
  if (accepted.has('gzip')) return 'gzip';
  return null;
}

export function compressedAssets(assetsDir: string, deps: AssetCompressionDeps = {}): RequestHandler {
  const compress = deps.compress ?? defaultCompress;
  const maxBytes = deps.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
  const isLocal = deps.isLocal ?? ((req: Request) => isLocalRequest(req));
  /** Insertion order is use order: a hit is re-inserted, the first key is the least recently used. */
  const cache = new Map<string, Buffer>();
  let cachedBytes = 0;
  const inFlight = new Map<string, Promise<Buffer>>();

  function remember(key: string, body: Buffer): void {
    if (body.length > maxBytes) return;
    cache.set(key, body);
    cachedBytes += body.length;
    for (const [oldest, kept] of cache) {
      if (cachedBytes <= maxBytes) break;
      cache.delete(oldest);
      cachedBytes -= kept.length;
    }
  }

  async function bodyFor(key: string, file: string, encoding: AssetEncoding): Promise<Buffer> {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    let pending = inFlight.get(key);
    if (!pending) {
      pending = readFile(file)
        .then((data) => compress(encoding, data))
        .then((body) => { remember(key, body); return body; })
        .finally(() => { inFlight.delete(key); });
      inFlight.set(key, pending);
    }
    return pending;
  }

  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { next(); return; }
    if (req.headers.range || isLocal(req)) { next(); return; }
    const name = FILE_NAME_RE.exec(req.path)?.[1];
    if (!name) { next(); return; }
    const type = extname(name).toLowerCase();
    const file = join(assetsDir, name);
    if (!COMPRESSIBLE.has(type) || !isHashedAsset(file)) { next(); return; }
    const encoding = pickEncoding(String(req.headers['accept-encoding'] ?? ''));
    if (!encoding) { next(); return; }

    void (async () => {
      const info = await stat(file);
      if (!info.isFile() || info.size < MIN_BYTES) { next(); return; }
      // The name is a hash of the content, but the size and time make a replaced file a different entry.
      const body = await bodyFor(`${name}\0${info.size}\0${info.mtimeMs}\0${encoding}`, file, encoding);
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', IMMUTABLE_CACHE);
      res.setHeader('Content-Length', body.length);
      res.type(type);
      res.end(req.method === 'HEAD' ? undefined : body);
    })().catch(() => {
      // No such file, or compressing failed: the plain file server answers (a 404 for a missing chunk).
      if (!res.headersSent) next();
    });
  };
}
