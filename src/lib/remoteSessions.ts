/**
 * remoteSessions.ts — another computer's shared sessions in the shapes this computer's own list is drawn from (Dec 25
 * 2026), so the rail's own code draws both: `buildStripItems` for the frames, railTags.ts for the chips and
 * SessionTabCard for the cards. Pure.
 *
 * A session here is a view for drawing only. It never enters sessionStore or roomStore: its id may even equal one of
 * this computer's (a session moved between computers keeps it).
 */
import type { ComputerRoom, ComputerSessionRow } from '@/lib/computersApi';
import { filterByProjects, projectTagChips, roomTagChips, type RailTagChip } from '@/lib/railTags';
import { ROOM_COLOR_PALETTE } from '@/lib/roomColor';
import { normalizeRoomTree } from '@/lib/roomTree';
import { filterByRooms } from '@/lib/sessionStrip';
import type { RemoteSessionSummary } from '@/types/electron';
import type { Room, Session } from '@/types';

/** More rooms than anyone lists: past this the answer is not a real computer's. */
const ROOMS_MAX = 500;

type Rows = Readonly<Record<string, ComputerSessionRow>>;

const folderName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;

/**
 * One shared session as the card reads it. `row` is that computer's Peer Control answer (fresher, and it names the
 * room, project, pin and marks); without it (plain HTTP, an older computer) only the check's summary is known.
 */
export function remoteSession(summary: RemoteSessionSummary, row: ComputerSessionRow | null, now: number): Session {
  const lastActivityAt = row?.lastActivityAt ?? summary.lastActivityAt ?? 0;
  const view: Partial<Session> = {
    sessionId: summary.id,
    title: row?.title ?? summary.title,
    status: (row?.status ?? summary.status) as Session['status'],
    cliSource: (summary.agent ?? row?.cli ?? undefined) as Session['cliSource'],
    projectPath: row?.project ?? '',
    projectName: row?.project ? folderName(row.project) : '',
    remark: row?.remark ?? undefined,
    pinned: row?.pinned ?? false,
    pendingProceedAt: row?.proceed ? lastActivityAt || now : null,
    lastActivityAt,
    // Only when it last worked is known, not what it did: one entry, so the list's recency order can read it.
    events: lastActivityAt > 0 ? [{ type: 'Stop', timestamp: lastActivityAt, detail: '' }] : [],
    promptHistory: [],
    ...(row?.asleep ? { asleepAt: now } : {}),
    ...(row?.busy === 'compacting' ? { compacting: { since: now } as Session['compacting'] } : {}),
    ...(row?.busy === 'background'
      ? { backgroundTaskCount: 1, backgroundTasks: { at: now } as Session['backgroundTasks'] } : {}),
    ...(row?.usageLimit !== null && row?.usageLimit !== undefined
      ? { interruption: { kind: 'usage_limit', line: row.usageLimit, detectedAt: now } as Session['interruption'] } : {}),
  };
  return view as Session;
}

/**
 * Its rooms, each holding the sessions its rows put there. An older computer sends no room list: a room per id the
 * rows name, called by its whole path ("Lessons › IT"), A to Z.
 */
export function remoteRooms(rows: Rows, rooms: readonly ComputerRoom[] | undefined): Room[] {
  const idsOf = new Map<string, string[]>();
  for (const row of Object.values(rows)) {
    if (row.roomId === null) continue;
    idsOf.set(row.roomId, [...(idsOf.get(row.roomId) ?? []), row.id]);
  }
  const room = (id: string, name: string, listOrder: number, more: Partial<Room> = {}): Room => ({
    id, name, sessionIds: idsOf.get(id) ?? [], collapsed: false, createdAt: 0, listOrder, roomIndex: listOrder, ...more,
  });
  if (rooms) {
    return [...normalizeRoomTree(rooms.slice(0, ROOMS_MAX).map((r, i) => room(r.id, r.name, i, {
      ...(r.parentId !== null ? { parentId: r.parentId } : {}),
      // It becomes a CSS value here: only a room colour is taken.
      ...(r.color !== null && ROOM_COLOR_PALETTE.includes(r.color) ? { color: r.color } : {}),
    })))];
  }
  const named = new Map(Object.values(rows).flatMap((row) => (row.roomId === null ? [] : [[row.roomId, row.roomPath ?? 'Room'] as const])));
  return [...named]
    .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
    .map(([id, name], i) => room(id, name, i));
}

/** Does a session match the list's search box: every word in its name, folder or remark (this list's own rule)? */
export function matchesRemoteSearch(summary: RemoteSessionSummary, row: ComputerSessionRow | null, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [row?.title ?? summary.title, row?.project, row?.remark].filter(Boolean).join('\n').toLowerCase();
  return words.every((word) => text.includes(word));
}

interface Listed { rows: Rows; rooms?: readonly ComputerRoom[] }

/** Its sessions still there: one missing from rows just read has ended or is no longer shared, whatever the last check said. */
export function listedSummaries(summaries: readonly RemoteSessionSummary[], control: Listed | undefined): readonly RemoteSessionSummary[] {
  return control ? summaries.filter((s) => control.rows[s.id]) : summaries;
}

/**
 * The room and project chips for its sessions, and the sessions the chosen ones leave. Only a chip that is drawn
 * filters: a chosen room that is gone, or rows that can't be read, must not leave an empty list with nothing to clear.
 */
export function remoteTags(
  summaries: readonly RemoteSessionSummary[], control: Listed | undefined,
  chosen: { rooms: ReadonlySet<string>; projects: ReadonlySet<string> }, projectOrder: string[], now: number,
): { roomChips: RailTagChip[]; projectChips: RailTagChip[]; shown: readonly RemoteSessionSummary[] } {
  if (!control) return { roomChips: [], projectChips: [], shown: summaries };
  const sessions = listedSummaries(summaries, control).map((s) => remoteSession(s, control.rows[s.id], now));
  const rooms = remoteRooms(control.rows, control.rooms);
  const roomChips = roomTagChips(rooms, sessions, chosen.rooms);
  const projectChips = projectTagChips(sessions, chosen.projects, projectOrder);
  const drawn = (chips: readonly RailTagChip[], ids: ReadonlySet<string>) => new Set(chips.filter((c) => ids.has(c.id)).map((c) => c.id));
  const left = filterByProjects(filterByRooms(sessions, drawn(roomChips, chosen.rooms), rooms), drawn(projectChips, chosen.projects));
  const ids = new Set(left.map((s) => s.sessionId));
  return { roomChips, projectChips, shown: summaries.filter((s) => ids.has(s.id)) };
}
