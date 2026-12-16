/**
 * Peer control (Dec 8 2026, docs/feature/server/peer-control.md): what a paired computer's centrals may do on THIS
 * computer, and a record of what they did.
 *
 *   peer-control.json           { computers: { <computerId>: { level, label, setAt } } }   set only by this computer's owner
 *   peer-control-activity.json  the newest ACTIVITY_MAX calls a paired computer's central made here
 *
 * A computer that is not listed is `off`: nothing is allowed until the owner turns it on, here. Both files sit beside
 * the server's other settings and are written whole, to a temporary file renamed into place (mode 0600).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What a paired computer's centrals may do here. `read`: list and describe the sessions shared with other devices.
 * `ask` (R2, Dec 10 2026): read, and send a shared session a prompt and read its answer (asks.ts). `act` (R3, Dec 15
 * 2026): ask, and act on a shared session (acts.ts: queue, Esc, title, remark, alert level, room). Ordered: each level
 * includes the ones before it.
 */
export const PEER_LEVELS = ['off', 'read', 'ask', 'act'] as const;
export type PeerLevel = (typeof PEER_LEVELS)[number];

/** Does `level` include `needed`? (`act` includes `ask`, which includes `read`.) */
export function levelAllows(level: PeerLevel, needed: Exclude<PeerLevel, 'off'>): boolean {
  return PEER_LEVELS.indexOf(level) >= PEER_LEVELS.indexOf(needed);
}

export function peerControlDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.APP_USER_DATA ? env.APP_USER_DATA : join(here, '..', '..', 'data');
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

const LABEL_MAX = 200;

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

const GrantSchema = z.object({ level: z.enum(PEER_LEVELS), label: z.string().max(LABEL_MAX), setAt: z.number() });
type StoredGrant = z.infer<typeof GrantSchema>;

/** Entry by entry: one unreadable grant is dropped (read as off), never the whole file. */
function readGrants(raw: unknown): Record<string, StoredGrant> {
  const computers = raw && typeof raw === 'object' ? (raw as { computers?: unknown }).computers : null;
  if (!computers || typeof computers !== 'object') return {};
  return Object.fromEntries(
    Object.entries(computers).flatMap(([id, g]) => {
      const parsed = GrantSchema.safeParse(g);
      return parsed.success ? [[id, parsed.data] as const] : [];
    }),
  );
}

export interface PeerGrant {
  computerId: string;
  level: PeerLevel;
  label: string;
  setAt: number;
}

export interface PeerLevelStore {
  levelOf(computerId: string): PeerLevel;
  list(): PeerGrant[];
  /** `off` removes the computer, so a computer removed and paired again starts at off. */
  set(computerId: string, label: string, level: PeerLevel, now?: number): void;
}

export function createPeerLevelStore(dir: string): PeerLevelStore {
  const file = join(dir, 'peer-control.json');
  const read = (): Record<string, StoredGrant> => readGrants(readJson(file));
  return {
    levelOf(computerId) {
      const grants = read();
      return Object.hasOwn(grants, computerId) ? grants[computerId].level : 'off';
    },
    list: () => Object.entries(read()).map(([computerId, g]) => ({ computerId, ...g })),
    set(computerId, label, level, now = Date.now()) {
      const { [computerId]: _old, ...rest } = read();
      const next = level === 'off' ? rest : { ...rest, [computerId]: { level, label: label.slice(0, LABEL_MAX), setAt: now } };
      writeAtomic(file, { computers: next });
    },
  };
}

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

export const ACTIVITY_MAX = 200;
/**
 * The same call (computer, action, session, outcome) within this window bumps its row instead of adding one, whichever
 * rows came between (a central polls; two alternating calls must not fill the log). The central's name is not part of
 * the key: the calling computer chooses it, and changing it per call must not push the owner's history out.
 */
export const ACTIVITY_COALESCE_MS = 60_000;

export type PeerAction = 'list' | 'get' | 'ask' | 'ask-status' | 'act';
/** `refused` (R2): an ask this computer's prompt route would not type (a dialog, busy, not running, a person driving). */
export const PEER_OUTCOMES = ['ok', 'not-allowed', 'insecure-channel', 'not-found', 'ambiguous', 'refused'] as const;
export type PeerOutcome = (typeof PEER_OUTCOMES)[number];

export interface PeerActivity {
  at: number;
  /** The first time this row was written; `at` is the latest. */
  firstAt: number;
  count: number;
  computerId: string;
  /** The computer's name here, as this computer's owner sees it. */
  label: string;
  /** What the calling computer said its central is called, latest call (its own words, cut to 60 characters). */
  central: string;
  action: PeerAction;
  sessionId: string | null;
  outcome: PeerOutcome;
}

const ActivityRowSchema = z.object({
  at: z.number(),
  firstAt: z.number(),
  count: z.number().int().min(1),
  computerId: z.string(),
  label: z.string(),
  central: z.string(),
  action: z.enum(['list', 'get', 'ask', 'ask-status', 'act']),
  sessionId: z.string().nullable(),
  outcome: z.enum(PEER_OUTCOMES),
});

export type NewPeerActivity = Omit<PeerActivity, 'at' | 'firstAt' | 'count'>;

export interface PeerActivityLog {
  list(): PeerActivity[];
  add(entry: NewPeerActivity, now?: number): void;
}

const sameCall = (a: PeerActivity, b: NewPeerActivity): boolean =>
  a.computerId === b.computerId &&
  a.action === b.action &&
  a.sessionId === b.sessionId &&
  a.outcome === b.outcome;

export function createPeerActivityLog(dir: string): PeerActivityLog {
  const file = join(dir, 'peer-control-activity.json');
  // Row by row: one unreadable row is dropped, never the whole log.
  const list = (): PeerActivity[] => {
    const raw = readJson(file);
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((row) => {
      const parsed = ActivityRowSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
  };
  return {
    list,
    add(entry, now = Date.now()) {
      const rows = list();
      const clean = { ...entry, label: entry.label.slice(0, LABEL_MAX) };
      const i = rows.findIndex((r) => sameCall(r, clean) && now - r.at < ACTIVITY_COALESCE_MS);
      const row: PeerActivity =
        i >= 0 ? { ...rows[i], label: clean.label, central: clean.central, at: now, count: rows[i].count + 1 } : { ...clean, at: now, firstAt: now, count: 1 };
      const others = i >= 0 ? rows.filter((_r, j) => j !== i) : rows;
      writeAtomic(file, [row, ...others].slice(0, ACTIVITY_MAX));
    },
  };
}
