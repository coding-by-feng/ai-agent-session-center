/**
 * remoteStrip.ts — other computers' shared sessions in the session strip (Nov 29 2026).
 *
 * Pure: which computer frames the strip draws below its own frames, from the remote computers this app holds
 * (`RemoteComputer`) and their latest checks (`RemoteComputerCheck.sessions`, slim summaries read by the main
 * process), and the strip's Computer filter. The devices switcher reads the same checks, so their counts agree.
 */
import { matchesRemoteSearch } from '@/lib/remoteSessions';
import { offlineWord } from '@/lib/remoteComputerRows';
import type { ComputerSessionRow } from '@/lib/computersApi';
import type { RemoteComputer, RemoteComputerCheck, RemoteSessionSummary } from '@/types/electron';

/** All computers · This computer only · one other computer (`computer:<record id>`). */
export type ComputerFilter = 'all' | 'local' | `computer:${string}`;

export const COMPUTER_FILTER_KEY = 'session-strip-computer-filter';

const COMPUTER_FILTER = /^computer:[A-Za-z0-9_-]{1,64}$/;

export function readComputerFilter(raw: string | null | undefined): ComputerFilter {
  if (raw === 'all' || raw === 'local') return raw;
  return raw && COMPUTER_FILTER.test(raw) ? (raw as ComputerFilter) : 'all';
}

export function computerFilterOf(id: string): ComputerFilter {
  return `computer:${id}`;
}

/** The filter as it applies now: one naming a computer this app no longer holds shows everything. */
export function resolveComputerFilter(filter: ComputerFilter, computerIds: readonly string[]): ComputerFilter {
  if (filter === 'all' || filter === 'local') return filter;
  return computerIds.includes(filter.slice('computer:'.length)) ? filter : 'all';
}

/** Does the strip list this computer's own sessions? */
export function showsLocal(filter: ComputerFilter): boolean {
  return filter === 'all' || filter === 'local';
}

export interface RemoteFrame {
  id: string;
  name: string;
  online: boolean;
  /** It doesn't accept this computer, or refuses for now: not the same as off (`offlineWord`). */
  unproved?: true;
  /** Why it is not online, as the check said. */
  message: string | null;
  /** The listed sessions, after the strip's search. */
  sessions: RemoteSessionSummary[];
  sharedSessions: number | null;
  needsYou: number | null;
}

/**
 * The frames, in the order the computers are listed. Only allowed computers (`active`) that have answered a check
 * get one; an online computer sharing nothing gets none unless the filter chose it; while searching, a frame with no
 * match is left out, offline ones too.
 */
export function buildRemoteFrames(
  computers: readonly RemoteComputer[],
  checks: Readonly<Record<string, RemoteComputerCheck | undefined>>,
  filter: ComputerFilter,
  search: string,
  /** Each computer's rows, so the search reads folders and remarks too. */
  rowsOf: (id: string) => Readonly<Record<string, ComputerSessionRow>> | undefined = () => undefined,
): RemoteFrame[] {
  if (filter === 'local') return [];
  const query = search.trim().toLowerCase();
  const frames: RemoteFrame[] = [];
  for (const c of computers) {
    if (c.status !== 'active') continue;
    const chosen = filter === computerFilterOf(c.id);
    if (filter !== 'all' && !chosen) continue;
    const check = checks[c.id];
    if (!check) continue;
    const online = check.state === 'online';
    const sessions = online ? (check.sessions ?? []).filter((s) => matchesRemoteSearch(s, rowsOf(c.id)?.[s.id] ?? null, query)) : [];
    if (query && sessions.length === 0) continue;
    if (online && !chosen && (check.sharedSessions ?? 0) === 0) continue;
    frames.push({
      id: c.id,
      name: c.name,
      online,
      ...(check.unproved || check.refused ? { unproved: true as const } : {}),
      message: online ? null : check.message,
      sessions,
      sharedSessions: online ? check.sharedSessions : null,
      needsYou: online ? (check.needsYou ?? null) : null,
    });
  }
  return frames;
}

/** The frame header's words: "3 · 1 needs you", "Nothing shared", "Offline", "Not connected". With Full control there, sharing says nothing. */
export function frameSummary(frame: Pick<RemoteFrame, 'online' | 'unproved' | 'sharedSessions' | 'needsYou'>, full = false): string {
  if (!frame.online) return offlineWord(frame);
  const count = frame.sharedSessions ?? 0;
  if (count === 0) return full ? 'No sessions' : 'Nothing shared';
  return frame.needsYou ? `${count} · ${frame.needsYou} needs you` : String(count);
}

/**
 * "now", "4m", "2h", "3d": a remote card's age. Its own copy of the phone's `formatAge`: lib/chat pulls phone-only
 * modules into the desktop entry chunk (src/__tests__/phoneChunkBoundary.test.ts).
 */
export function frameAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
