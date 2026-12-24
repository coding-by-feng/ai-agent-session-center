// fullControlGrant.ts — marks one request as "a phone with Full control, unlocked right now" (Dec 24 2026).
//
// Only the phone gate (phoneProfile.ts) marks a request, after it checked the phone's switch, its unlock, the
// encrypted connection and the route. A route that answers this Mac alone asks `mayManageMac(req)` instead of
// `isLocalRequest(req)` when a phone with Full control may use it too. Nothing a client sends can set the mark.

import type { Request } from 'express';
import { isLocalRequest } from '../requestLocality.js';

const granted = new WeakSet<object>();

export function grantFullControl(req: Request): void {
  granted.add(req);
}

export function hasFullControl(req: Request): boolean {
  return granted.has(req);
}

/** This Mac itself, or a phone the owner gave Full control, unlocked, on a route the gate opened. */
export function mayManageMac(req: Request): boolean {
  return isLocalRequest(req) || hasFullControl(req);
}
