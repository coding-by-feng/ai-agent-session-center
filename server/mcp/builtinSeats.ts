// builtinSeats.ts — the sessions AASC provides itself: the Global central, the Agenda session and (Dec 8 2026) the
// Cleanup central, a global-scope central whose job is proposing which sessions to close.
//
// A seat is a central id kept in a small file, with the CLI, model and effort it last ran with. It starts when the
// person asks; a running one comes back with the workspace like any card, under the same id. The file never holds a
// token. One agent a seat: `start` answers the running one, and two starts at once share one launch.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BuiltinSeatId } from '../../src/types/central.js';
import type { Session } from '../../src/types/session.js';
import { SESSION_STATUS } from '../constants.js';
import log from '../logger.js';
import { resolveCentralSession, type CentralRegistry } from './centrals.js';
import type { CentralCli } from './types.js';

const SEATS: readonly BuiltinSeatId[] = ['global', 'agenda', 'cleanup'];
/**
 * The seats that may run Codex (Dec 8 2026: chosen on Start) or OpenCode (Dec 17 2026). Agenda stays Claude: it runs
 * with Claude's tool limits.
 */
const CODEX_SEATS: ReadonlySet<BuiltinSeatId> = new Set(['global', 'cleanup']);
/** The seats an empty seat fills from the first live central of that kind (Global only: Cleanup is never adopted). */
const ADOPTING: ReadonlySet<BuiltinSeatId> = new Set(['global', 'agenda']);
const EFFORTS: ReadonlySet<string> = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode']);
/** Both go into a launch line unquoted. */
const MODEL = /^[a-zA-Z0-9._-]{1,100}$/;

export interface SeatLaunch {
  seat: BuiltinSeatId;
  /** Absent the first time: the mint picks one. */
  centralId?: string;
  cli: CentralCli;
  model: string | undefined;
  effort: string | undefined;
}

interface Seat {
  centralId?: string;
  cli: CentralCli;
  model?: string;
  effort?: string;
}

export interface BuiltinSeatsDeps {
  file: string;
  registry: Pick<CentralRegistry, 'list' | 'byId' | 'onChange'>;
  sessions: () => readonly Session[];
  isTerminalLive: (terminalId: string) => boolean;
  isRestarting?: (sessionId: string) => boolean;
  launch: (l: SeatLaunch) => Promise<{ centralId: string; sessionId: string }>;
}

export interface BuiltinSeats {
  seatOf(centralId: string): BuiltinSeatId | null;
  /** The card of a central that runs in a live terminal, or null. */
  running(centralId: string): string | null;
  /**
   * The seat's session, started when it is not running. `cli` (Dec 8 2026): the agent to start it with, kept for
   * the next start; ignored while it runs and for a seat that runs Claude only.
   */
  start(seat: BuiltinSeatId, opts?: { cli?: CentralCli }): Promise<string>;
  /** The session that holds this card's seat when it is not the card itself: the card must not be relaunched. */
  heldElsewhere(card: Pick<Session, 'sessionId' | 'central'>): string | null;
  /** Is a start of this seat under way? */
  isStarting?(seat: BuiltinSeatId): boolean;
  /** When the start of this central's seat, if one is under way, is over. Never rejects. */
  settled(centralId: string): Promise<void>;
  /**
   * Called when a seat's central changes (Dec 9 2026). A first Cleanup start mints its central, which windows hear
   * about, before the seat records it: without this second word their Start row stays beside the running card.
   */
  onChange(listener: () => void): () => void;
}

const fresh = (): Seat => ({ cli: 'claude', model: 'sonnet', effort: 'medium' });

/** One seat of the file; what is not well formed falls back to the default. */
function seatFrom(raw: unknown, id: BuiltinSeatId): Seat {
  if (!raw || typeof raw !== 'object') return fresh();
  const r = raw as Record<string, unknown>;
  const cli: CentralCli = (r.cli === 'codex' || r.cli === 'opencode') && CODEX_SEATS.has(id) ? r.cli : 'claude';
  const base: Seat = cli === 'claude' ? fresh() : { cli };
  return {
    ...base,
    ...(typeof r.centralId === 'string' && r.centralId !== '' ? { centralId: r.centralId } : {}),
    ...(typeof r.model === 'string' && MODEL.test(r.model) ? { model: r.model } : {}),
    ...(typeof r.effort === 'string' && EFFORTS.has(r.effort) ? { effort: r.effort } : {}),
  };
}

export function createBuiltinSeats(deps: BuiltinSeatsDeps): BuiltinSeats {
  const { file, registry, sessions } = deps;

  function read(): Record<BuiltinSeatId, Seat> {
    let raw: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('mcp', 'The built-in seats file cannot be read: starting without it');
    }
    return { global: seatFrom(raw.global, 'global'), agenda: seatFrom(raw.agenda, 'agenda'), cleanup: seatFrom(raw.cleanup, 'cleanup') };
  }

  let seats = read();
  const starting = new Map<BuiltinSeatId, Promise<string>>();
  /** Seats whose launch is under way, marked before it mints (the mint announces the central at once). */
  const launching = new Set<BuiltinSeatId>();

  const listeners = new Set<() => void>();

  function save(next: Record<BuiltinSeatId, Seat>): void {
    if (JSON.stringify(next) === JSON.stringify(seats)) return;
    const moved = SEATS.some((id) => next[id].centralId !== seats[id].centralId);
    seats = next;
    if (moved) {
      for (const l of [...listeners]) {
        try {
          l();
        } catch (err) {
          log.warn('mcp', `A built-in seats listener failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    } catch (err) {
      log.warn('mcp', `The built-in seats could not be saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Fill an empty seat with the first central of its kind, and note what each seat runs with. */
  function observe(): void {
    const live = registry.list();
    let next = seats;
    for (const id of SEATS) {
      const known = next[id].centralId;
      // Never another seat's central: Cleanup's is a global central too.
      const held = new Set(SEATS.flatMap((other) => (other !== id && next[other].centralId ? [next[other].centralId] : [])));
      // While Cleanup starts, its new global central is announced before its id is written down: adopt nothing then.
      const mayAdopt = ADOPTING.has(id) && !(id === 'global' && launching.has('cleanup'));
      const centralId = known ?? (mayAdopt ? live.find((c) => c.kind === id && !held.has(c.centralId))?.centralId : undefined);
      if (centralId === undefined) continue;
      const record = live.find((c) => c.centralId === centralId);
      const card = resolveCentralSession(centralId, sessions());
      next = {
        ...next,
        [id]: seatFrom({
          // Another CLI knows none of the last one's models.
          ...(record && record.cli !== next[id].cli ? { model: undefined, effort: undefined } : next[id]),
          centralId,
          ...(record ? { cli: record.cli } : {}),
          ...(card?.model && MODEL.test(card.model) ? { model: card.model } : {}),
          ...(card?.effortLevel ? { effort: card.effortLevel } : {}),
        }, id),
      };
    }
    save(next);
  }

  const seatOf = (centralId: string): BuiltinSeatId | null => SEATS.find((id) => seats[id].centralId === centralId) ?? null;

  function running(centralId: string): string | null {
    const terminalId = registry.byId(centralId)?.terminalId ?? null;
    if (terminalId === null || !deps.isTerminalLive(terminalId)) return null;
    const all = sessions();
    // A card left from before a restart carries the same id: the one in the terminal is the session.
    const card = all.find((s) => s.central?.centralId === centralId && s.terminalId === terminalId) ?? null;
    return card === null || card.status === SESSION_STATUS.ENDED ? null : card.sessionId;
  }

  async function launch(id: BuiltinSeatId): Promise<string> {
    const { centralId, cli, model, effort } = seats[id];
    const made = await deps.launch({ seat: id, ...(centralId === undefined ? {} : { centralId }), cli, model, effort });
    save({ ...seats, [id]: { ...seats[id], centralId: made.centralId } });
    return made.sessionId;
  }

  function start(id: BuiltinSeatId, opts: { cli?: CentralCli } = {}): Promise<string> {
    const under = starting.get(id);
    if (under) return under;
    observe();
    const held = seats[id].centralId;
    const card = held === undefined ? null : running(held);
    if (card !== null) return Promise.resolve(card);
    // The agent asked for, after `observe` read the last one: another CLI knows none of the last one's models.
    const cli = opts.cli !== undefined && opts.cli !== 'claude' && !CODEX_SEATS.has(id) ? undefined : opts.cli;
    if (cli !== undefined && cli !== seats[id].cli) {
      const { centralId } = seats[id];
      save({ ...seats, [id]: { ...(cli === 'claude' ? fresh() : { cli }), ...(centralId === undefined ? {} : { centralId }) } });
    }
    if (held !== undefined && sessions().some((s) => s.central?.centralId === held && deps.isRestarting?.(s.sessionId))) {
      return Promise.reject(new Error('It is restarting. Try again in a moment.'));
    }
    launching.add(id);
    const going = launch(id).finally(() => {
      starting.delete(id);
      launching.delete(id);
    });
    starting.set(id, going);
    return going;
  }

  async function settled(centralId: string): Promise<void> {
    const id = seatOf(centralId);
    try {
      if (id !== null) await starting.get(id);
    } catch {
      // Told to whoever started it.
    }
  }

  registry.onChange(observe);
  function heldElsewhere(card: Pick<Session, 'sessionId' | 'central'>): string | null {
    const id = card.central?.centralId;
    const holder = id === undefined || seatOf(id) === null ? null : running(id);
    return holder === card.sessionId ? null : holder;
  }

  function onChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  return { seatOf, running, isStarting: (id) => starting.has(id), start, heldElsewhere, settled, onChange };
}
