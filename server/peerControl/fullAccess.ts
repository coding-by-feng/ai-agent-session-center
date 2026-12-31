/**
 * @module fullAccess
 * Does this request come from a paired computer its owner gave Full control (fullComputers.ts)? Its own sign-in, over
 * Tailscale or HTTPS, checked again on every request. Such a computer reaches the session routes as if every session
 * were shared. Routes for this computer only (settings, pairing, passwords, resources) never ask this.
 */
import type { Request } from 'express';
import { extractToken, getTokenComputerId } from '../authManager.js';
import { secureChannel } from '../projectTransfer/wiring.js';
import { isFullComputer } from './fullComputers.js';

/**
 * The same question for work that outlives its request (a prompt that waits for its turn): who sent it and how it
 * arrived are read now, the level each time it is asked.
 */
export function fullComputerCheck(req: Request): () => boolean {
  const computerId = getTokenComputerId(extractToken(req));
  if (computerId === null || !secureChannel(req)) return () => false;
  return () => isFullComputer(computerId);
}

export function hasFullComputer(req: Request): boolean {
  return fullComputerCheck(req)();
}
