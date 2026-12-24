// permissionCap.ts — permission-mode names and ranks, and the caller's own mode, which picks the DEFAULT of a session a
// central opens without naming one (openWorker.ts). Nothing here refuses a mode.
//
// Until Dec 24 2026 this was a cap (Ruling P4-5): a central opened or relaunched nothing looser than its own card. The
// person removed it ("AASC is free"): a central opens, resumes, reconnects, forks, clones and relaunches a session in
// any mode, looser than its own included, Codex too. Only the defaults still read the caller's mode, so that a session
// opened with no mode named never runs looser than the safe default for its caller.
//
// The caller's mode is its CARD's (`resolveCentralSession(...).permissionMode`), else its record's, never anything a
// request body says; a mode AASC does not know (a Codex central's card has none) counts as `default`.

import type { Session } from '../../src/types/session.js';
import { resolveCentralSession } from './centrals.js';
import { codexCapName, type CodexMode } from './codexMode.js';
import type { ToolContext } from './registry.js';
import { toSessionCard } from './scope.js';
import { selfCardOf } from './selfReach.js';

/** How loose each permission mode is; `auto` and `dontAsk` are as loose as each other. */
export const MODE_RANK: Readonly<Record<string, number>> = Object.freeze({
  plan: 0,
  default: 1,
  acceptEdits: 2,
  auto: 3,
  dontAsk: 3,
  bypassPermissions: 4,
});
export const DEFAULT_MODE = 'default';
export const BYPASS_MODE = 'bypassPermissions';

const known = (mode: string | null | undefined): mode is string =>
  typeof mode === 'string' && Object.prototype.hasOwnProperty.call(MODE_RANK, mode);

/** The caller's own card: a central's by its marker, a plain session's by its terminal (it carries no marker). */
const callerCard = (ctx: Pick<ToolContext, 'central' | 'sessions'>): Session | null =>
  selfCardOf(ctx.central, ctx.sessions()) ?? resolveCentralSession(ctx.central.centralId, ctx.sessions());

/** The caller's own mode, for its defaults: its card's, else its record's; one AASC does not know is `default`. */
export function centralCap(ctx: Pick<ToolContext, 'central' | 'sessions'>): string {
  const card = callerCard(ctx);
  // A plain session in plan mode opens plan sessions by default; its card keeps the mode it will return to.
  if (ctx.central.kind === 'self' && card?.planMode === true) return 'plan';
  const own = card?.permissionMode ?? ctx.central.permissionMode ?? null;
  return known(own) ? own : DEFAULT_MODE;
}

/** A Codex conversation's latest real policy (codexTurn.ts), or null when it is not known. */
export type CodexTurnReader = (sessionId: string) => Promise<CodexMode | null>;

/** The caller's mode, as its defaults read it. */
export interface Cap {
  mode: string;
}

/**
 * The caller's mode for its defaults. A Codex hook reports one mode for every `never` approval, a read-only one too,
 * so a Codex central's card can read looser than what it does: its latest turn decides, never looser than the card,
 * and one whose turn is not known counts as `plan`.
 */
export async function capOf(ctx: Pick<ToolContext, 'central' | 'sessions'>, codexTurn: CodexTurnReader): Promise<Cap> {
  const cap = centralCap(ctx);
  const card = callerCard(ctx);
  if (ctx.central.cli !== 'codex' && (card === null || card === undefined || toSessionCard(card, []).cli !== 'codex')) return { mode: cap };
  const turn = card ? await codexTurn(card.sessionId) : null;
  const real = turn === null ? 'plan' : codexCapName(turn);
  return { mode: MODE_RANK[real] < MODE_RANK[cap] ? real : cap };
}
