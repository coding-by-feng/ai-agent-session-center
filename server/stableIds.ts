// stableIds.ts — a worker's stable id (`W-…`, sessionLaunch.ts), read here by what only names sessions (the cards and
// the references of the MCP tools): import-free at run time, so no tool reaches a file or the database through it.
import type { Session } from '../src/types/session.js';

/** `W-` and 8 letters or digits: no session id is made that way. */
export const STABLE_ID = /^W-[0-9a-z]{8}$/;

type Card = Pick<Session, 'sessionId' | 'launchResumeId'>;
interface Reader {
  idOf(card: Card): string | null;
  sessionOf(stableId: string): string | null;
}

let reader: Reader | null = null;
export function installStableIds(r: Reader | null): void {
  reader = r;
}

export const stableIdOf = (card: Card): string | null => reader?.idOf(card) ?? null;
export const sessionOfStableId = (stableId: string): string | null => reader?.sessionOf(stableId) ?? null;
