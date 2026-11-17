// httpCompression.ts — gzip/Brotli for HTTP answers that cross a network (Nov 2026).
//
// Nothing was compressed before: the dashboard's entry files were 2.04 MB on the wire (0.56 MB gzipped),
// and every API answer (session lists, chat pages, file contents) went out as plain JSON. On a slow or
// lossy link that is most of the wait.
//
// Only requests from ANOTHER device are compressed. This computer's own window reads over loopback,
// where compression saves nothing and only costs CPU. WebSocket frames have their own deflate
// (wsServerOptions.ts); an upgrade never passes through here.
import compression from 'compression';
import type { Request, RequestHandler, Response } from 'express';
import { getHostedConfig } from './hostedConfig.js';
import { isLocalRequest } from './requestLocality.js';

/** Answers smaller than this go out as they are: the header costs more than it saves. */
export const COMPRESSION_THRESHOLD_BYTES = 1024;

export function shouldCompress(req: Request, res: Response, opts: { hosted?: boolean } = {}): boolean {
  if (isLocalRequest(req)) return false;
  // A compressed answer that holds a secret next to text the asker chose gives the secret away through
  // its length (BREACH). That takes a request made by ANOTHER site that still carries this device's
  // cookie. Ours is SameSite=Strict, so such a request arrives signed out; the hosted runtime's cookie is
  // SameSite=None (it lives in a frame of the website), so there only the page's own requests are
  // compressed, and a browser that does not say where a request came from counts as another site.
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site') return false;
  if ((opts.hosted ?? getHostedConfig() !== null) && site !== 'same-origin') return false;
  // A byte range names positions in the plain bytes (the file view's video and PDF reads).
  if (req.headers.range || res.getHeader('Content-Range')) return false;
  // Text, JSON, JS, CSS, SVG…; never an image, video, PDF or zip, which are compressed already.
  return compression.filter(req, res);
}

export function httpCompression(): RequestHandler {
  return compression({ threshold: COMPRESSION_THRESHOLD_BYTES, filter: (req, res) => shouldCompress(req, res) });
}
