// fullControlGrant.ts — marks one request as "a phone with Full control, unlocked right now" (Dec 24 2026).
//
// Only the phone gate (phoneProfile.ts) marks a request, after it checked the phone's switch, its unlock, the
// encrypted connection and the route. A route that answers this Mac alone asks `mayManageMac(req)` instead of
// `isLocalRequest(req)` when a phone with Full control may use it too. Nothing a client sends can set the mark.

import type { Request, Response } from 'express';
import { isLocalRequest } from '../requestLocality.js';

const granted = new WeakSet<object>();

export function grantFullControl(req: Request): void {
  granted.add(req);
}

export function hasFullControl(req: Request): boolean {
  return granted.has(req);
}

const arriving = new Map<string, Set<Request>>();

/** Keeps a phone's request on hand until it is answered, so locking can end one whose body is still coming in. */
export function holdWhileOpen(phone: string, req: Request, res: Response): void {
  const held = arriving.get(phone) ?? new Set<Request>();
  arriving.set(phone, held.add(req));
  res.on('close', () => {
    held.delete(req);
    if (held.size === 0 && arriving.get(phone) === held) arriving.delete(phone);
  });
}

/** The phone was locked: a file it is still sending is dropped, not saved. */
export function dropArriving(phone: string): void {
  for (const req of arriving.get(phone) ?? []) if (!req.complete) req.destroy();
}

/** This Mac itself, or a phone the owner gave Full control, unlocked, on a route the gate opened. */
export function mayManageMac(req: Request): boolean {
  return isLocalRequest(req) || hasFullControl(req);
}
