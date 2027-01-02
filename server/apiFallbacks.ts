// apiFallbacks.ts — the last two handlers of the app (Jan 2 2027): an unknown /api address, and a request that
// failed. Express's own error page prints the stack, so a device that isn't signed in could read file paths.
import type { NextFunction, Request, Response } from 'express';
import log from './logger.js';

/** An /api address nothing answers: 404 instead of the dashboard's page with a 200. */
export function apiNotFound(_req: Request, res: Response): void {
  res.status(404).json({ success: false, error: 'Not found' });
}

const WORDS: Readonly<Record<string, string>> = {
  'entity.parse.failed': 'The request is not valid JSON.',
  'entity.too.large': 'The request is too large.',
};

/** Answers any error a route or a body parser raised, in one shape and without its stack. */
export function apiErrorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) { next(err); return; }
  const fault = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; type?: unknown };
  const status = typeof fault.status === 'number' && fault.status >= 400 && fault.status < 500 ? fault.status : 500;
  if (status === 500) log.error('http', `${req.method} ${req.path}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  const words = typeof fault.type === 'string' ? WORDS[fault.type] : undefined;
  res.status(status).json({ success: false, error: words ?? (status === 500 ? 'Something went wrong on the server.' : status === 404 ? 'Not found' : 'Bad request.') });
}
