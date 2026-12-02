// workerRestore.ts — a workspace restore brings a central's worker back (Dec 2026): POST /terminals hands it here once
// the card exists. The owner comes from the record of how the session ran (sessionLaunch.ts), never from the request,
// and the worker is marked `restored`: nothing closes or restarts it without the person.
import { claimRestored, moveSessionLaunch, restorable } from '../sessionLaunch.js';
import type { WorkerRegistry } from './workers.js';

export interface RestoredTerminal {
  terminalId: string;
  /** The conversation its line resumes; null for a card that never had one. */
  conversationId: string | null;
  /** The id the card had before. */
  oldId: string | null;
  handsOff: boolean;
  folder: string;
  cli: 'claude' | 'codex';
  now: number;
}

export function restoreWorker(t: RestoredTerminal, registry: WorkerRegistry): void {
  // With no conversation the old card's record has nowhere else to go: it follows to the new card.
  // Only one the last run left owned, under its terminal's id: no request moves another session's record.
  if (t.conversationId === null && t.oldId !== null && /^(?:term|pty)-/.test(t.oldId) && restorable(t.oldId)) moveSessionLaunch(t.oldId, t.terminalId);
  if (t.handsOff) return;
  const centralId = claimRestored(t.conversationId ?? t.terminalId, t.terminalId);
  if (centralId === null) return;
  registry.restore({ centralId, terminalId: t.terminalId, openedAt: t.now, folder: t.folder, cli: t.cli });
}
