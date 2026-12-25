// centrals.ts — the registry of live centrals: token <-> record. One central per room and per project folder;
// any number of global ones, each under a name of its own (src/lib/centralName.ts).
//
// A central is a session AASC launched with an MCP token (types.ts). The registry holds one record
// for each, in memory only: a token is never written to disk or to a workspace snapshot, and every
// one dies with the process. A relaunch (restart, resume, restore) mints the same central again
// under its old id, with a new token.
//
// Records go in and out as copies. Nothing a caller does to one it was given can change what the
// registry holds, which matters most for `toolsets` (it decides what the central may call).

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Session } from '../../src/types/session.js';
import { DEFAULT_CENTRAL_NAME, centralName, centralNameFrom, centralNameKey, freeCentralName, isNumberedGlobalName } from '../../src/lib/centralName.js';
import { SESSION_STATUS } from '../constants.js';
import log from '../logger.js';
import { keepCentral, keptCentral, yieldName } from '../centralBook.js';
import { isGeneratedTitle } from '../sessionTitle.js';
import { normalizeFolder } from './paths.js';
import {
  ALL_TOOLSETS,
  CORE_TOOLSETS,
  ToolError,
  type CentralKind,
  type CentralCli,
  type CentralRecord,
  type SessionCentralMarker,
  type Toolset,
} from './types.js';

/** What every token starts with: `aasc_mcp_` plus 43 base64url characters, 52 in all. */
const TOKEN_PREFIX = 'aasc_mcp_';
const TOKEN_BYTES = 32;

// ---------------------------------------------------------------------------
// Toolsets
// ---------------------------------------------------------------------------

/**
 * The toolsets a central gets when its launch names none. A Claude central gets every toolset. A
 * Codex or OpenCode central starts from the core, because a long tool list costs it context; a global or room central
 * adds `rooms` (a Global one files and moves sessions between rooms) and `history` (find, read and resume past
 * sessions), a project central `resources` and `history`.
 */
export function defaultToolsets(kind: CentralKind, cli: CentralCli): Toolset[] {
  if (kind === 'agenda') return ['agenda', 'system'];
  // A self seat's limit is the name allow-list in registry.ts `toolsFor` (SELF_TOOLS), whatever its toolsets.
  if (kind === 'self') return [...ALL_TOOLSETS];
  if (cli === 'claude') return [...ALL_TOOLSETS];
  if (kind === 'room' || kind === 'global') return [...CORE_TOOLSETS, 'rooms', 'history'];
  if (kind === 'project') return [...CORE_TOOLSETS, 'resources', 'history'];
  return [...CORE_TOOLSETS];
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

interface Scope {
  /** What two centrals must not share: `room:<id>` or `project:<normalized folder>`; null for a global one. */
  key: string | null;
  /** What the record stores as its `scopeRef`: null, the room id, or the normalized folder. */
  scopeRef: string | null;
}

/** The scope a central of this kind would hold, or null when it needs a `scopeRef` it was not given. */
function scopeOf(kind: CentralKind, scopeRef: string | null): Scope | null {
  if (kind === 'global') return { key: null, scopeRef: null };
  if (kind === 'agenda') return { key: 'agenda', scopeRef: null };
  if (kind === 'self') {
    // One seat per terminal; the terminal id is the scope (scope.ts).
    return typeof scopeRef === 'string' && scopeRef.trim() !== '' ? { key: `self:${scopeRef}`, scopeRef } : null;
  }
  if (typeof scopeRef !== 'string' || scopeRef.trim() === '') return null;
  if (kind === 'room') return { key: `room:${scopeRef}`, scopeRef };
  if (kind === 'project') {
    const folder = normalizeFolder(scopeRef);
    return { key: `project:${folder}`, scopeRef: folder };
  }
  return null;
}

function missingScope(kind: CentralKind): ToolError {
  const what = kind === 'room' ? 'a room id' : kind === 'self' ? 'its terminal id' : 'a project folder';
  return new ToolError('INVALID', `A ${kind} central needs ${what} as its scopeRef`);
}

// ---------------------------------------------------------------------------
// Records and errors
// ---------------------------------------------------------------------------

function copyOf(record: CentralRecord): CentralRecord {
  return { ...record, toolsets: [...record.toolsets] };
}

/**
 * Thrown by `mint` when another central already holds the scope. `existing` is that central's
 * record with its token blanked: this error ends up in logs, HTTP answers and tool results, and a
 * bearer token must not travel with it.
 */
export class CentralScopeTakenError extends Error {
  readonly existing: CentralRecord;

  constructor(existing: CentralRecord) {
    super(
      `A ${existing.kind} central is already running${existing.scopeRef === null ? '' : ` for ${existing.scopeRef}`}`,
    );
    this.name = 'CentralScopeTakenError';
    this.existing = { ...copyOf(existing), token: '' };
  }
}

/** Thrown by `mint` when a running global central has the name. `existing` carries no token. */
export class CentralNameTakenError extends Error {
  readonly existing: CentralRecord;

  constructor(existing: CentralRecord) {
    super(`A global central named "${existing.name}" is already running`);
    this.name = 'CentralNameTakenError';
    this.existing = { ...copyOf(existing), token: '' };
  }
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

export interface MintInput {
  /** Pass the id of a central that is being relaunched (restart, resume, restore) to mint it again. */
  centralId?: string;
  kind: CentralKind;
  /** The room id for a room central, the project folder for a project central; ignored for a global one. */
  scopeRef: string | null;
  cli: CentralCli;
  permissionMode: string | null;
  /** A new global central's name; a relaunch keeps its own (the registry's, then the book's). */
  name?: string;
  /** What a global central nobody named, or one from before names, is named after: its card's title. */
  title?: string | null;
  /** Defaults to `defaultToolsets(kind, cli)`. */
  toolsets?: Toolset[];
}

export interface CentralRegistry {
  /**
   * Add a central and give it a token. With the `centralId` of a central the registry already holds,
   * that record is minted again: same id, new token, nothing attached to a terminal yet, the
   * `createdAt` it already had, and its launch details taken from `i`. With an id it does not hold
   * (a restore after AASC restarted), the record is created under that id.
   * Throws `CentralScopeTakenError` when another central holds the room or folder, `CentralNameTakenError` for a new
   * global one whose name is taken, and `ToolError('INVALID')` for a scope or name that is none, or another kind
   * than the central has. A relaunch whose name was taken since gets a number after it. A failed mint changes nothing.
   */
  mint(i: MintInput): CentralRecord;
  /**
   * Name a global central after its card's new title (Dec 26 2026): what a name cannot hold is dropped, and a name
   * another running central has gets a number. Kept in the book, so a restart brings it back under it. Answers the name
   * it has now; null for an id the registry does not hold or a central that has no name (a room's, a project's).
   */
  rename(centralId: string, title: string): string | null;
  /** Record the terminal the central runs in. Throws `ToolError` for an unknown central, a blank terminal id, or a terminal another central holds. */
  attachTerminal(centralId: string, terminalId: string): void;
  /** The central that holds exactly this token. The compare is constant-time; a wrong length is no match. */
  byToken(token: string): CentralRecord | null;
  byId(id: string): CentralRecord | null;
  byTerminal(terminalId: string): CentralRecord | null;
  /** The holder of a room or project folder (normalized first); null for `global`, which has no one holder. */
  findByScope(kind: CentralKind, scopeRef: string | null): CentralRecord | null;
  /** A new token for the same central: the old one stops working at once. Throws `ToolError('NOT_FOUND')` for an unknown id. */
  rotate(id: string): CentralRecord;
  /** Remove a central, its token and its scope. An id the registry does not hold is ignored. */
  revoke(id: string): void;
  /** Every central, oldest first, self seats left out. A central minted again keeps its place and its `createdAt`. */
  list(): CentralRecord[];
  /** Called after each change that happened (not for a no-op). Returns the unsubscribe. */
  onChange(l: () => void): () => void;
}

export interface CentralRegistryOptions {
  now?: () => number;
  /** The source of a token's 32 bytes; tests inject a fake. */
  random?: (n: number) => Buffer;
}

interface Entry {
  record: CentralRecord;
  scopeKey: string | null;
}

export function createCentralRegistry(opts: CentralRegistryOptions = {}): CentralRegistry {
  const now = opts.now ?? Date.now;
  const random: (n: number) => Buffer = opts.random ?? randomBytes;
  // The only copy of each record. An entry is replaced, never edited, and never handed out.
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();

  const entryForScope = (scopeKey: string | null): Entry | undefined =>
    scopeKey === null ? undefined : [...entries.values()].find((entry) => entry.scopeKey === scopeKey);

  const entryForTerminal = (terminalId: string): Entry | undefined =>
    [...entries.values()].find((entry) => entry.record.terminalId === terminalId);

  function requireEntry(centralId: string): Entry {
    const entry = entries.get(centralId);
    if (entry === undefined) throw new ToolError('NOT_FOUND', `No central ${centralId}`);
    return entry;
  }

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (err) {
        log.warn(
          'mcp',
          `A central change listener failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /** A token no central holds. A real random source does not repeat; a fake one can, and two centrals must never share a token. */
  function freshToken(): string {
    const token = TOKEN_PREFIX + random(TOKEN_BYTES).toString('base64url');
    for (const { record } of entries.values()) {
      if (record.token === token)
        throw new Error('The random source returned a token that is already in use');
    }
    return token;
  }

  /** The name a global central is minted under, the same in one synchronous step as the check that it is free. */
  function nameFor(input: MintInput, centralId: string): string | null {
    if (input.kind !== 'global') return null;
    const others = [...entries.values()].map((e) => e.record).filter((r) => r.name !== null && r.centralId !== centralId);
    const taken = new Set(others.map((r) => centralNameKey(r.name as string)));
    if (input.centralId === undefined) {
      if (input.name === undefined) return freeCentralName(centralNameFrom(input.title) ?? DEFAULT_CENTRAL_NAME, taken);
      const name = centralName(input.name);
      if (name === null) {
        throw new ToolError('INVALID', 'A central’s name is 1 to 40 letters, digits, spaces and . _ - & + , ( ), starting with a letter or digit');
      }
      const holder = others.find((r) => centralNameKey(r.name as string) === centralNameKey(name));
      if (holder !== undefined) throw new CentralNameTakenError(holder);
      return name;
    }
    const own = entries.get(centralId)?.record.name ?? keptCentral(centralId)?.name ?? null;
    const kept = centralName(own) ?? centralName(input.name);
    const fromCard = centralNameFrom(input.title);
    // Dec 26 2026: a card renamed while renames did not reach the name still carries "Global 2": a title a person gave
    // wins. One that is "Global" itself does not: two centrals would swap that name at every restart.
    const renamed = fromCard !== null && !isGeneratedTitle(input.title ?? '')
      && centralNameKey(fromCard) !== centralNameKey(DEFAULT_CENTRAL_NAME) && !isNumberedGlobalName(fromCard);
    const wanted = kept !== null && !(renamed && isNumberedGlobalName(kept)) ? kept : fromCard ?? kept ?? DEFAULT_CENTRAL_NAME;
    return freeCentralName(wanted, taken);
  }

  function mint(input: MintInput): CentralRecord {
    const scope = scopeOf(input.kind, input.scopeRef);
    if (scope === null) throw missingScope(input.kind);
    const centralId = input.centralId ?? randomUUID();
    if (centralId.trim() === '') throw new ToolError('INVALID', 'A central id cannot be blank');
    const kind = entries.get(centralId)?.record.kind ?? keptCentral(centralId)?.kind ?? input.kind;
    if (kind !== input.kind) throw new ToolError('INVALID', `That central is a ${kind} central, and stays one`);
    const holder = entryForScope(scope.key);
    if (holder !== undefined && holder.record.centralId !== centralId) {
      throw new CentralScopeTakenError(holder.record);
    }
    // Set when this mint is a relaunch of a central the registry holds: it is still that central.
    const previous = entries.get(centralId);
    const record: CentralRecord = {
      centralId,
      kind: input.kind,
      scopeRef: scope.scopeRef,
      name: nameFor(input, centralId),
      cli: input.cli,
      permissionMode: input.permissionMode,
      toolsets: input.toolsets ? [...input.toolsets] : defaultToolsets(input.kind, input.cli),
      token: freshToken(),
      terminalId: null,
      createdAt: previous?.record.createdAt ?? now(),
    };
    entries.set(centralId, { record, scopeKey: scope.key });
    // A self seat lives as long as its terminal: nothing to bring back after a restart.
    if (record.kind !== 'self') keepCentral(centralId, { kind: record.kind, name: record.name });
    if (input.centralId === undefined && record.name !== null) {
      const running = [...entries.values()].flatMap((e) => (e.record.name === null ? [] : [centralNameKey(e.record.name)]));
      yieldName(record.name, centralId, new Set(running));
    }
    notify();
    return copyOf(record);
  }

  function rename(centralId: string, title: string): string | null {
    const entry = entries.get(centralId);
    if (entry === undefined || entry.record.kind !== 'global') return null;
    const wanted = centralNameFrom(title);
    if (wanted === null) return entry.record.name;
    const others = [...entries.values()].map((e) => e.record).filter((r) => r.name !== null && r.centralId !== centralId);
    const running = new Set(others.map((r) => centralNameKey(r.name as string)));
    const name = freeCentralName(wanted, running);
    if (name === entry.record.name) return name;
    entries.set(centralId, { ...entry, record: { ...entry.record, name } });
    keepCentral(centralId, { kind: 'global', name });
    yieldName(name, centralId, new Set([...running, centralNameKey(name)]));
    notify();
    return name;
  }

  function attachTerminal(centralId: string, terminalId: string): void {
    const entry = requireEntry(centralId);
    if (terminalId.trim() === '') throw new ToolError('INVALID', 'A terminal id cannot be blank');
    const holder = entryForTerminal(terminalId);
    if (holder !== undefined && holder.record.centralId !== centralId) {
      throw new ToolError(
        'INVALID',
        `Terminal ${terminalId} already belongs to central ${holder.record.centralId}`,
      );
    }
    if (entry.record.terminalId === terminalId) return;
    entries.set(centralId, { ...entry, record: { ...entry.record, terminalId } });
    notify();
  }

  function byToken(token: string): CentralRecord | null {
    if (typeof token !== 'string') return null;
    const candidate = Buffer.from(token);
    let match: CentralRecord | null = null;
    // Every record is compared, without stopping at a match, so the time taken says nothing about
    // which one it was. `timingSafeEqual` throws on buffers of unequal length, so only equal ones meet it.
    for (const { record } of entries.values()) {
      const stored = Buffer.from(record.token);
      if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) match = record;
    }
    return match === null ? null : copyOf(match);
  }

  function byId(id: string): CentralRecord | null {
    const entry = entries.get(id);
    return entry === undefined ? null : copyOf(entry.record);
  }

  function byTerminal(terminalId: string): CentralRecord | null {
    const entry = entryForTerminal(terminalId);
    return entry === undefined ? null : copyOf(entry.record);
  }

  function findByScope(kind: CentralKind, scopeRef: string | null): CentralRecord | null {
    const scope = scopeOf(kind, scopeRef);
    const entry = scope === null ? undefined : entryForScope(scope.key);
    return entry === undefined ? null : copyOf(entry.record);
  }

  function rotate(id: string): CentralRecord {
    const entry = requireEntry(id);
    const record = { ...entry.record, token: freshToken() };
    entries.set(id, { ...entry, record });
    notify();
    return copyOf(record);
  }

  function revoke(id: string): void {
    if (entries.delete(id)) notify();
  }

  function list(): CentralRecord[] {
    // Self seats (one per plain session) are no centrals: no list, picker, book or summary shows them.
    return [...entries.values()].filter((entry) => entry.record.kind !== 'self').map((entry) => copyOf(entry.record));
  }

  function onChange(listener: () => void): () => void {
    // Wrapped, so the same function subscribed twice is two subscriptions that end separately.
    const subscription = (): void => listener();
    listeners.add(subscription);
    return () => {
      listeners.delete(subscription);
    };
  }

  return {
    mint,
    rename,
    attachTerminal,
    byToken,
    byId,
    byTerminal,
    findByScope,
    rotate,
    revoke,
    list,
    onChange,
  };
}

/** The registry the server runs on. */
export const centrals: CentralRegistry = createCentralRegistry();

/** Writes each named central's name on its card when the two differ: a card from before names, or a name a restart had to number. */
export function watchCentralNames(
  registry: Pick<CentralRegistry, 'list' | 'onChange'>,
  sessions: () => readonly Session[],
  setName: (sessionId: string, name: string) => void,
): () => void {
  return registry.onChange(() => {
    for (const { centralId, name } of registry.list()) {
      const card = name === null ? null : resolveCentralSession(centralId, sessions());
      if (name !== null && card !== null && card.central?.name !== name) setName(card.sessionId, name);
    }
  });
}

/**
 * A card was renamed: its global central takes the new name everywhere (badge, Voice central, Allow cards, other
 * centrals). One that has ended is renamed in the book, so it comes back under it. Answers the central's name to put
 * on the card, or null when the card is no global central or the title leaves nothing to call it.
 */
export function renameCentralWithCard(registry: Pick<CentralRegistry, 'rename' | 'list'>, card: Session | null, title: string): string | null {
  const central = card === null ? undefined : markerOf(card);
  if (central?.kind !== 'global') return null;
  const live = registry.rename(central.centralId, title);
  if (live !== null) return live;
  const wanted = centralNameFrom(title);
  if (wanted === null) return null;
  const running = new Set(registry.list().flatMap((c) => (c.name === null ? [] : [centralNameKey(c.name)])));
  const name = freeCentralName(wanted, running);
  keepCentral(central.centralId, { kind: 'global', name });
  yieldName(name, central.centralId, new Set([...running, centralNameKey(name)]));
  return name;
}

// ---------------------------------------------------------------------------
// Finding a central's session
// ---------------------------------------------------------------------------

/** `central` is optional and written by the launch code, so it is read defensively. */
function markerOf(session: Session): SessionCentralMarker | undefined {
  return (session as Session & { central?: SessionCentralMarker }).central;
}

/** Does `a` beat `b` as the card of one central? A live card beats an ended one; then the more recently active wins. */
function outranks(a: Session, b: Session): boolean {
  const aEnded = a.status === SESSION_STATUS.ENDED;
  const bEnded = b.status === SESSION_STATUS.ENDED;
  if (aEnded !== bEnded) return bEnded;
  return a.lastActivityAt > b.lastActivityAt;
}

/**
 * The session a central runs in: the one whose `central.centralId` matches. A session keeps its
 * marker when it is re-keyed from `term-*` to the CLI's own id, so this still finds it. When
 * two cards carry the marker (an ended card left beside its relaunch), the live one is answered.
 */
export function resolveCentralSession(
  centralId: string,
  sessions: readonly Session[],
): Session | null {
  let best: Session | null = null;
  for (const session of sessions) {
    if (markerOf(session)?.centralId !== centralId) continue;
    if (best === null || outranks(session, best)) best = session;
  }
  return best;
}
