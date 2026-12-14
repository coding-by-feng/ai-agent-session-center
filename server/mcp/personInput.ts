// personInput.ts — a person's input ends a central's ownership of the session for good (Dec 2026). Wired whether or not
// central sessions are on: ownership outlives a restart (sessionLaunch.ts), and with them off nothing else would hear
// that the person took the session over.

import type { Session } from '../../src/types/session.js';
import { disownSession } from '../sessionLaunch.js';
import { MCP_CLIENT_PREFIX, type SessionController } from './policy.js';
import type { WorkerRegistry } from './workers.js';

export interface PersonInputFeeds {
  onInput(listener: (sessionId: string) => void): () => void;
  controller(sessionId: string): SessionController | null;
  cardOf(sessionId: string): Session | null;
  workers: Pick<WorkerRegistry, 'ownerOf'>;
}

/** Follows the input feed; returns the unsubscribe. At each key, so both writes do nothing for a terminal not owned. */
export function watchPersonInput(feeds: PersonInputFeeds): () => void {
  return feeds.onInput((id) => {
    const holder = feeds.controller(id);
    if (holder === null || holder.clientId.startsWith(MCP_CLIENT_PREFIX)) return;
    const card = feeds.cardOf(id);
    if (!card?.terminalId) return;
    feeds.workers.ownerOf(card);
    // The registry may have let go of it already (its central was revoked): the record has not.
    disownSession(card.terminalId);
  });
}
