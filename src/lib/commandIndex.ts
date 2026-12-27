/**
 * Client-side command/skill index.
 *
 * Fetches `/api/commands?cli=&projectPath=` and caches the result in memory
 * for 30 seconds keyed by (cli, projectPath). Used by the queue autocomplete
 * to surface every available slash command and skill for the session's CLI.
 */
import { lookupNote, type SkillNotes } from './skillNotes';

export type CommandKind = 'command' | 'skill';
export type CommandSource = 'project' | 'global' | 'plugin' | 'builtin';

export interface CommandEntry {
  name: string;
  description: string;
  cli: 'claude' | 'codex';
  kind: CommandKind;
  source: CommandSource;
  sourcePath?: string;
  pluginName?: string;
  /** How many of your prompts in the last 90 days used it, counted on the Mac
   *  (server/commandUsage.ts, Oct 21 2026); absent = none, or an older Mac. */
  uses?: number;
}

const TTL_MS = 30_000;
const cache = new Map<string, { ts: number; entries: CommandEntry[] }>();
type OnRefused = (status: number) => void;
/** `refused`: everyone waiting on that request, so each hears of a refusal, not only the one who started it. */
const inflight = new Map<string, { promise: Promise<CommandEntry[]>; refused: Set<OnRefused> }>();

function cacheKey(cli: string, projectPath: string | null | undefined): string {
  return `${cli}|${projectPath ?? ''}`;
}

/** The Mac turned this device away (signed out, or a project it may not see), as opposed to not answering. */
const REFUSED = new Set([401, 403, 404]);

/**
 * Fetch the full command index for a CLI scoped to an optional project root. Any failure answers `[]`; `onRefused`
 * hears of one where the Mac refused the list (phoneCommands.ts drops its kept copy).
 */
export async function fetchCommandIndex(
  cli: 'claude' | 'codex',
  projectPath: string | null | undefined,
  onRefused?: OnRefused,
): Promise<CommandEntry[]> {
  const key = cacheKey(cli, projectPath);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < TTL_MS) return hit.entries;
  const existing = inflight.get(key);
  if (existing) {
    if (onRefused) existing.refused.add(onRefused);
    return existing.promise;
  }
  const refused = new Set<OnRefused>(onRefused ? [onRefused] : []);

  const params = new URLSearchParams({ cli });
  if (projectPath) params.set('projectPath', projectPath);

  // Distinguish "fetch returned empty" (cache as a real result) from
  // "fetch failed transiently" (do NOT cache — retry on the next call).
  const promise = fetch(`/api/commands?${params.toString()}`)
    .then(async (res) => {
      if (REFUSED.has(res.status)) refused.forEach((tell) => tell(res.status));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { entries?: CommandEntry[]; usage?: unknown };
      return withUses(data.entries ?? [], data.usage);
    })
    .then(
      (entries) => {
        cache.set(key, { ts: Date.now(), entries });
        inflight.delete(key);
        return entries;
      },
      () => {
        // Transient error — clear in-flight so the next call retries the
        // network instead of being served a poisoned-empty cache for 30s.
        inflight.delete(key);
        return [] as CommandEntry[];
      },
    );

  inflight.set(key, { promise, refused });
  return promise;
}

/** What the Electron relay answers for another computer's session (`remotes.relay.commands`). */
export type RemoteCatalogLoader = () => Promise<{ entries: Omit<CommandEntry, 'uses'>[]; usage: unknown } | null>;

/**
 * Another computer's catalog for one of its shared sessions (Dec 14 2026): the terminal `/` list in this
 * window's remote panel. Cached apart from this Mac's own (keyed by computer + session + CLI) for the same 30
 * seconds; a null answer (offline, not shared) is never cached, so the next `/` asks again.
 */
export async function fetchRemoteCommandIndex(
  computerId: string,
  sessionId: string,
  cli: 'claude' | 'codex',
  load: RemoteCatalogLoader,
): Promise<CommandEntry[]> {
  const key = `remote|${computerId}|${sessionId}|${cli}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < TTL_MS) return hit.entries;
  const existing = inflight.get(key);
  if (existing) return existing.promise;
  const promise = load()
    .then((catalog) => {
      inflight.delete(key);
      if (!catalog) return [] as CommandEntry[];
      const entries = withUses(catalog.entries.map((e) => ({ ...e, cli })), catalog.usage);
      cache.set(key, { ts: Date.now(), entries });
      return entries;
    }, () => {
      inflight.delete(key);
      return [] as CommandEntry[];
    });
  inflight.set(key, { promise, refused: new Set() });
  return promise;
}

/** Drop the cached entry for a CLI+project, forcing the next fetch to refresh. */
export function invalidateCommandIndex(
  cli: 'claude' | 'codex',
  projectPath: string | null | undefined,
): void {
  cache.delete(cacheKey(cli, projectPath));
}

/**
 * Compute the display name for an entry — plugin entries get prefixed with
 * the plugin slug so they match how the user would type them.
 */
export function entryDisplayName(entry: CommandEntry): string {
  if (entry.source === 'plugin' && entry.pluginName) {
    return `${entry.pluginName}:${entry.name}`;
  }
  return entry.name;
}

/**
 * The sigil the session's CLI expects for this entry.
 *
 * Codex addresses skills as `$skill-name` (its TUI has a dedicated `$` popup,
 * and the model is told "if the user names a skill with `$SkillName` … use
 * it"). A queued `/retouch-current-prompt` does nothing there. Every other
 * entry — Codex prompts, and all Claude commands and skills — is `/`.
 */
export function entryPrefix(entry: CommandEntry): '/' | '$' {
  return entry.cli === 'codex' && entry.kind === 'skill' ? '$' : '/';
}

/** Exactly what the user should end up with in the prompt, sigil included. */
export function entryToken(entry: CommandEntry): string {
  return entryPrefix(entry) + entryDisplayName(entry);
}

/** Each entry with the Mac's count of its token (`{ "/raab": 105 }`), when it has one. */
function withUses(entries: CommandEntry[], usage: unknown): CommandEntry[] {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return entries;
  const counts = usage as Record<string, unknown>;
  return entries.map((e) => {
    const n = counts[entryToken(e)];
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? { ...e, uses: n } : e;
  });
}

/** Source label for the chip. */
export function entrySourceLabel(entry: CommandEntry): string {
  switch (entry.source) {
    case 'project':
      return 'project';
    case 'global':
      return 'global';
    case 'plugin':
      return entry.pluginName ? `plugin: ${entry.pluginName}` : 'plugin';
    case 'builtin':
      return 'built-in';
    default:
      return entry.source;
  }
}

export interface CommandGroup {
  title: string;
  source: CommandSource;
  entries: CommandEntry[];
}

/**
 * The `limit` most used entries of `kinds`, commands and skills together (ties A–Z), each token
 * once: the head of the phone's `/` sheet. Empty when the Mac sent no counts.
 */
export function mostUsed(
  entries: readonly CommandEntry[],
  kinds: readonly CommandKind[],
  limit = 8,
): CommandEntry[] {
  const ranked = entries
    .filter((e) => kinds.includes(e.kind) && (e.uses ?? 0) > 0)
    .sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0) || entryDisplayName(a).localeCompare(entryDisplayName(b)));
  const seen = new Set<string>();
  const out: CommandEntry[] = [];
  for (const e of ranked) {
    const token = entryToken(e);
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

/** Source groups in their old fixed order, now only the tie-break between groups that rank alike. */
export function sourceRank(source: string): number {
  return source === 'builtin' ? 0 : source === 'project' ? 1 : source === 'global' ? 2 : 3;
}

/**
 * How two matches for `query` rank: the exact abbreviation, then favourites, then a name (or
 * abbreviation) that starts with the query, then the most used (Oct 24 2026). 0 for a tie, which
 * callers break A–Z or by keeping their order. Oct 26 2026: also orders the groups (by each one's
 * best row) and a merged command + skill group, so `/` lists rank by use across sources.
 */
export function compareMatches(
  query: string,
  notes?: SkillNotes,
): (a: CommandEntry, b: CommandEntry) => number {
  const q = query.toLowerCase();
  const noteOf = (e: CommandEntry) => (notes ? lookupNote(notes, e.cli, entryDisplayName(e)) : null);
  return (a, b) => {
    const aNote = noteOf(a);
    const bNote = noteOf(b);
    const aAbbr = q && aNote?.abbr === q ? 0 : 1;
    const bAbbr = q && bNote?.abbr === q ? 0 : 1;
    if (aAbbr !== bAbbr) return aAbbr - bAbbr;
    const aFav = aNote?.fav ? 0 : 1;
    const bFav = bNote?.fav ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    const aName = entryDisplayName(a).toLowerCase();
    const bName = entryDisplayName(b).toLowerCase();
    const aPrefix = q && (aName.startsWith(q) || aNote?.abbr?.startsWith(q)) ? 0 : 1;
    const bPrefix = q && (bName.startsWith(q) || bNote?.abbr?.startsWith(q)) ? 0 : 1;
    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    return (b.uses ?? 0) - (a.uses ?? 0);
  };
}

/**
 * Filter `entries` to those whose display name contains `query` (case insensitive) or whose
 * abbreviation starts with it, rank them (`compareMatches`, then A–Z) and bucket them by source,
 * one group per plugin. The groups follow their best row, ties in source order (built-in →
 * project → global → plugin); until Oct 26 2026 that source order was fixed.
 */
export function filterAndGroup(
  entries: CommandEntry[],
  query: string,
  kind: 'command' | 'skill',
  notes?: SkillNotes,
): CommandGroup[] {
  const q = query.toLowerCase();
  const noteOf = (e: CommandEntry) => (notes ? lookupNote(notes, e.cli, entryDisplayName(e)) : null);
  const matches: CommandEntry[] = [];
  for (const e of entries) {
    if (e.kind !== kind) continue;
    const display = entryDisplayName(e).toLowerCase();
    const abbr = noteOf(e)?.abbr;
    if (!q || display.includes(q) || (abbr && abbr.startsWith(q))) {
      matches.push(e);
    }
  }
  const rank = compareMatches(query, notes);
  matches.sort((a, b) => rank(a, b) || entryDisplayName(a).toLowerCase().localeCompare(entryDisplayName(b).toLowerCase()));

  const groups: Record<string, CommandGroup> = {};
  const order: string[] = [];
  for (const entry of matches) {
    const key =
      entry.source === 'plugin' && entry.pluginName
        ? `plugin:${entry.pluginName}`
        : entry.source;
    if (!groups[key]) {
      const title =
        entry.source === 'builtin'
          ? 'Built-in'
          : entry.source === 'project'
            ? 'Project'
            : entry.source === 'global'
              ? 'Global'
              : entry.pluginName
                ? `Plugin: ${entry.pluginName}`
                : 'Plugin';
      groups[key] = { title, source: entry.source, entries: [] };
      order.push(key);
    }
    groups[key].entries.push(entry);
  }

  // Each group's first row is its best: the groups rank by it, ties in source order.
  return order
    .map((k) => groups[k])
    .sort((a, b) => rank(a.entries[0], b.entries[0]) || sourceRank(a.source) - sourceRank(b.source));
}
