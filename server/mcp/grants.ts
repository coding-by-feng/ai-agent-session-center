// grants.ts — "Always allow" (Dec 4 2026): the person's standing yes to one central calling one tool.
//
// A confirmation card (confirm.ts) offers Always allow beside Allow once and Deny. It allows that card and saves a
// grant keyed by the central's id (stable across relaunches: centrals.ts keeps it) and the tool's name. From then on
// runTool.ts's gate lets that central's calls to that tool through without a card. Only the card is skipped: the
// policy rails (scope, hands-off, a person active in the last minute, the lock) run inside the tool as before, and
// each call still writes an activity row saying a standing grant allowed it.
//
// Never for an `outward` tool (one whose effect leaves this Mac and cannot be recalled): such a grant is refused here
// and never offered on a card. Nor for a card that allows one call only (`once`). Since Dec 16 2026 a plain session's
// card (selfAsk.ts) is not `once`: its grant is keyed by that session's own seat, for that one tool.
// Grants live in `central-grants.json` beside `server-config.json` (atomic write, 0600),
// read once, and are listed and removed in Settings → ADVANCED → Central sessions (GET/DELETE /api/mcp/grants).

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import log from '../logger.js';
import type { Risk } from './types.js';
import type { AnsweredOn, ConfirmBook, PendingConfirm } from './confirm.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Most grants kept; a file with more is cut to the newest. */
export const MAX_GRANTS = 200;
const ID_MAX = 128;

export interface CentralGrant {
  centralId: string;
  tool: string;
  /** The central's name when the grant was made, for the Settings list (the central may be gone since). */
  centralName: string | null;
  grantedAt: number;
}

export interface GrantStore {
  has(centralId: string, tool: string): boolean;
  /** Save a grant; false (and nothing saved) for an outward tool or a malformed id. */
  add(input: { centralId: string; tool: string; risk: Risk; centralName?: string | null }): boolean;
  /** Remove one grant; false when there was none. */
  remove(centralId: string, tool: string): boolean;
  /** Every grant, newest first. */
  list(): CentralGrant[];
}

/** May a card offer Always allow for a tool of this risk? */
export function grantableRisk(risk: Risk): boolean {
  return risk !== 'outward';
}

const grantShape = z.object({
  centralId: z.string().min(1).max(ID_MAX),
  tool: z.string().min(1).max(64),
  centralName: z.string().max(200).nullable().catch(null),
  grantedAt: z.number().finite(),
});

function defaultFile(): string {
  if (process.env.AASC_CENTRAL_GRANTS_FILE) return process.env.AASC_CENTRAL_GRANTS_FILE;
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'central-grants.json')
    : join(__dirname, '..', '..', 'data', 'central-grants.json');
}

const keyOf = (centralId: string, tool: string): string => `${centralId}\u0000${tool}`;

export function createGrantStore(opts: { file?: () => string; now?: () => number } = {}): GrantStore {
  const file = opts.file ?? defaultFile;
  const now = opts.now ?? Date.now;
  let grants: Map<string, CentralGrant> | null = null;

  const load = (): Map<string, CentralGrant> => {
    if (grants) return grants;
    grants = new Map();
    try {
      const raw = JSON.parse(readFileSync(file(), 'utf8')) as { grants?: unknown };
      const rows = Array.isArray(raw.grants) ? raw.grants : [];
      for (const row of rows) {
        const g = grantShape.safeParse(row);
        if (g.success) grants.set(keyOf(g.data.centralId, g.data.tool), g.data);
      }
    } catch {
      // No file yet, or unreadable: no grants.
    }
    return grants;
  };

  const save = (): void => {
    const target = file();
    const rows = [...load().values()].sort((a, b) => b.grantedAt - a.grantedAt).slice(0, MAX_GRANTS);
    try {
      mkdirSync(dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ grants: rows }, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, target);
    } catch (err) {
      log.warn('mcp', `Saving the central grants failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return {
    has: (centralId, tool) => load().has(keyOf(centralId, tool)),
    add({ centralId, tool, risk, centralName = null }) {
      if (!grantableRisk(risk) || !centralId || centralId.length > ID_MAX || !tool || tool.length > 64) return false;
      load().set(keyOf(centralId, tool), { centralId, tool, centralName: centralName?.slice(0, 200) ?? null, grantedAt: now() });
      save();
      return true;
    },
    remove(centralId, tool) {
      const removed = load().delete(keyOf(centralId, tool));
      if (removed) save();
      return removed;
    },
    list: () => [...load().values()].sort((a, b) => b.grantedAt - a.grantedAt),
  };
}

/** The server's own store. */
export const grants: GrantStore = createGrantStore();

/** A card's answer as the routes take it: Always allow is an allow plus a grant. */
export type CardDecision = 'allow' | 'always' | 'deny';

/**
 * Answer a card, saving a grant for `always` (Mac and phone routes alike). 'not-grantable' when Always allow was
 * asked for an outward tool's card, or one that allows its call only: nothing is answered then, so the person can still choose Allow once or Deny.
 */
export function answerCard(
  book: Pick<ConfirmBook, 'answer' | 'pending'>,
  store: Pick<GrantStore, 'add'>,
  cardId: string,
  decision: CardDecision,
  via: AnsweredOn,
  centralName: (centralId: string) => string | null,
): PendingConfirm | 'gone' | 'decided' | 'not-grantable' {
  if (decision === 'always') {
    const card = book.pending().find((r) => r.cardId === cardId);
    if (card && (card.once || !grantableRisk(card.risk))) return 'not-grantable';
  }
  const answered = book.answer(cardId, decision === 'deny' ? 'deny' : 'allow', via);
  if (decision === 'always' && typeof answered === 'object' && answered.state === 'allowed') {
    store.add({ centralId: answered.centralId, tool: answered.tool, risk: answered.risk, centralName: centralName(answered.centralId) });
    log.info('mcp', `The person granted a central ${answered.tool} for good (Always allow, on the ${via === 'phone' ? 'phone' : 'Mac'})`);
  }
  return answered;
}
