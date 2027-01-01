/**
 * sessionsModel.ts — what the phone's Sessions tab lists, and how (AASC-40).
 *
 *   Needs you   an approval, a question, a turn an interruption stopped
 *   Working     working or starting a turn
 *   Finished    finished a turn you haven't read yet (read = opened or marked read here)
 *   Idle        everything else that is live; folds when long
 *
 * Ended sessions are not listed: they live in History. Group by Room and Project
 * use the desktop strip's own grouping (lib/sessionStrip.ts) on the desktop's
 * status order (numberedSessions), so a session sits in the same frame, in the
 * same place, on both. By project, a phone may list the frames in its own dragged
 * order (projectsListModel.ts). Pure: no store, no DOM.
 */
import type { Session } from '@/types';
import type { Room } from '@/stores/roomStore';
import { needsYou } from './inboxModel';
import { buildStripItems } from '@/lib/sessionStrip';
import type { RecentOrder } from '@/lib/recentSessions';
import { isActiveNow, pickActiveNow } from '@/lib/activeNow';
import { applyProjectOrder } from './projectsListModel';
import { roomsInTreeOrder } from '@/lib/roomOrder';
import { ancestorsOf } from '@/lib/roomTree';
import { roomColor } from '@/lib/roomColor';
import { numberedSessions } from '@/lib/sessionSort';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { busyMark, proceedShown } from '@/lib/sessionStatusStyle';

export type SessionsFilter = 'all' | 'needs-you' | 'working';
/** `activity`: one list, most recently active first: the desktop strip's Recent activity view (Oct 20 2026). */
export type SessionsGroupBy = 'status' | 'room' | 'project' | 'activity';
export type StatusSection = 'needs-you' | 'working' | 'finished' | 'idle';

export const SESSIONS_FILTERS: ReadonlyArray<{ value: SessionsFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'needs-you', label: 'Needs you' },
  { value: 'working', label: 'Working' },
];

/** The View sheet's groupings, in order. `chip`: how the View button says the one in use aloud. */
export const GROUP_BY_OPTIONS: ReadonlyArray<{ value: SessionsGroupBy; label: string; chip: string }> = [
  { value: 'room', label: 'Room', chip: 'By room' },
  { value: 'project', label: 'Project', chip: 'By project' },
  { value: 'status', label: 'Status', chip: 'By status' },
  { value: 'activity', label: 'Recent', chip: 'By recent' },
];

const SECTION_TITLES: Record<StatusSection, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  finished: 'Finished',
  idle: 'Idle',
};

/** More idle sessions than this and the Idle section starts folded. */
export const IDLE_FOLD_AT = 4;

/** When this device last read each session (opened it, or marked it read), by id. */
export type ReadMap = Readonly<Record<string, number>>;

type SectionFields = Pick<Session, 'sessionId' | 'status' | 'interruption' | 'lastActivityAt' | 'pendingProceedAt' | 'compacting' | 'backgroundTaskCount' | 'backgroundTasks'>;

/** A finished turn you haven't seen: it finished after you last read the session. */
export function isUnreadFinish(session: SectionFields, reads: ReadMap): boolean {
  return session.status === 'waiting' && (reads[session.sessionId] ?? 0) < (session.lastActivityAt ?? 0);
}

/** `finishedIds`: finished and not opened by the Mac's record too, which outlives the five minutes to idle. */
export function statusSection(session: SectionFields, reads: ReadMap = {}, finishedIds: readonly string[] = []): StatusSection {
  if (needsYou(session)) return 'needs-you';
  // Its last answer asks you to reply "proceed" (Oct 23 2026): under Idle it would fold away. Ahead of
  // background shells since Dec 2 2026; only a compaction hides it (proceedShown).
  if (proceedShown(session)) return 'needs-you';
  // Compacting (Nov 3 2026) or background shells still running (Nov 17 2026): its ring spins, so it
  // is busy whatever its status says.
  if (busyMark(session)) return 'working';
  if (session.status === 'working' || session.status === 'prompting') return 'working';
  if (isUnreadFinish(session, reads) || finishedIds.includes(session.sessionId)) return 'finished';
  return 'idle';
}

export function matchesFilter(session: SectionFields, filter: SessionsFilter): boolean {
  if (filter === 'needs-you') return needsYou(session) || proceedShown(session);
  if (filter === 'working') return !needsYou(session) && !proceedShown(session) && (session.status === 'working' || session.status === 'prompting' || !!busyMark(session));
  return true;
}

/** `#12` or `12`, as the Mac's search box reads them (lib/sessionStrip.ts `filterBySearch`). */
const CARD_NUMBER_RE = /^(#)?(\d+)$/;

/**
 * Search by name, project and remark; every word must match somewhere. With the card's `number` (Dec 29 2026), `#12` is
 * card 12 exactly and a bare `12` is that card or any text holding "12".
 */
export function matchesSearch(session: Session, query: string, number?: number): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [sessionDisplayTitle(session), session.projectName, session.projectPath, session.remark]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return words.every((w) => {
    const asNumber = number === undefined ? null : CARD_NUMBER_RE.exec(w);
    if (asNumber && number === Number(asNumber[2])) return true;
    return asNumber?.[1] ? false : haystack.includes(w);
  });
}

/** The time a card shows, as the Mac's does: 24-hour, no seconds; '' before the session did anything. */
export function clockTime(at: number | undefined): string {
  return at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
}

/** "now", "4m", "2h", "3d": how long since the session last did something. */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export type ConnectionPath = 'this-mac' | 'tailscale' | 'home' | 'internet';

export const CONNECTION_WORDS: Record<ConnectionPath, string> = {
  'this-mac': 'On this Mac',
  tailscale: 'Tailscale · encrypted',
  home: 'Home network',
  internet: 'Over the internet',
};

/** How this page reaches the Mac, from the address it was loaded from. */
export function connectionPath(hostname: string): ConnectionPath {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return 'this-mac';
  if (host.endsWith('.ts.net')) return 'tailscale';
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'home';
    return 'internet';
  }
  if (host.endsWith('.local') || !host.includes('.')) return 'home';
  return 'internet';
}

export interface SessionGroup {
  /** Stable: React key and fold state. */
  key: string;
  /** central / pinned / recent / finished: the desktop rail's built-in CENTRAL, PINNED, ACTIVE NOW and FINISHED frames (By room only); not rooms. */
  kind: 'status' | 'room' | 'project' | 'none' | 'central' | 'recent' | 'finished' | 'pinned';
  title: string;
  sessions: Session[];
  /** Status groups: which section. */
  section?: StatusSection;
  /** Room groups: the room (its menu kills its live sessions). */
  room?: Room;
  /** A sub-room's group (Dec 14 2026): drawn right after its parent's, set in; it follows its parent's order and fold. */
  sub?: boolean;
  /** A sub-room's depth (1 = under a top-level room) and the rooms above it, nearest first (any depth, Dec 17 2026). */
  depth?: number;
  ancestorIds?: string[];
  /** A parent room's group: its sessions plus its sub-rooms' listed ones, what its header counts. */
  subtreeCount?: number;
  /** Room and project groups: the frame colour. */
  color?: string;
  /** Project groups: `host|path`, what this phone's fold and order are kept by. */
  projectKey?: string;
  /** Project groups: where a new session starts, and whether it can start here. */
  launchPath?: string;
  local?: boolean;
}

export interface GroupInput {
  sessions: Iterable<Session>;
  groupBy: SessionsGroupBy;
  filter: SessionsFilter;
  query: string;
  rooms: readonly Room[];
  reads: ReadMap;
  /** The clock Active now is ordered by. */
  now: number;
  /** Draw the Central group (By room). False while central sessions are off (centralFeatureStore). */
  showCentral?: boolean;
  /** Draw Central with no central in it: this phone may start one there (Dec 29 2026). */
  keepCentral?: boolean;
  /** By project: the order this phone keeps (project keys); A to Z without one. */
  projectOrder?: readonly string[];
  /** Active now's order (Dec 19 2026, plan D7): last work first, or newest created first, as the desktop's switch. */
  recentOrder?: RecentOrder;
  /** The Finished group (Jan 2 2027, finishedRoom.ts): ids in order; the Mac's record, not this phone's `reads`. */
  finishedIds?: readonly string[];
  /** Sessions put down from Active now today on this device (recentPutDown.ts, Nov 24 2026): left out before the cut. */
  putDown?: readonly string[];
  /** Each session's number as the Mac shows it, for a search by number; left out when this phone can't know them. */
  numbers?: ReadonlyMap<string, number>;
  /** Leave empty rooms out (the list is narrowed to chosen rooms or projects, Dec 25 2026). */
  hideEmptyRooms?: boolean;
}

const byRecent = (a: Session, b: Session) =>
  (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || a.sessionId.localeCompare(b.sessionId);
/** By recent: newest activity first, then A to Z by the shown title, then id, so equal times keep one order. */
const byNewestActivity = (a: Session, b: Session) =>
  (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
  || sessionDisplayTitle(a).localeCompare(sessionDisplayTitle(b))
  || a.sessionId.localeCompare(b.sessionId);
const byLongestWaiting = (a: Session, b: Session) =>
  (a.lastActivityAt ?? 0) - (b.lastActivityAt ?? 0) || a.sessionId.localeCompare(b.sessionId);

const SECTION_ORDER: readonly StatusSection[] = ['needs-you', 'working', 'finished', 'idle'];

/** The listed groups, in the order they are drawn; empty groups are left out. */
export function groupSessions({ sessions, groupBy, filter, query, rooms, reads, now, showCentral = true, keepCentral = false, projectOrder = [], recentOrder = 'active', putDown = [], finishedIds = [], numbers, hideEmptyRooms = false }: GroupInput): SessionGroup[] {
  // Live, never a floating AI popup (it shows over its own session), filtered and searched.
  const live = numberedSessions(sessions).filter((s) => !s.isFloating);
  const listed = live.filter((s) => matchesFilter(s, filter) && matchesSearch(s, query, numbers?.get(s.sessionId)));

  if (groupBy === 'status') {
    const buckets = new Map<StatusSection, Session[]>(SECTION_ORDER.map((k) => [k, []]));
    for (const s of listed) buckets.get(statusSection(s, reads, finishedIds))?.push(s);
    return SECTION_ORDER.flatMap((section) => {
      const list = buckets.get(section) ?? [];
      if (list.length === 0) return [];
      const sorted = [...list].sort(section === 'needs-you' ? byLongestWaiting : byRecent);
      return [{ key: `status:${section}`, kind: 'status' as const, title: SECTION_TITLES[section], sessions: sorted, section }];
    });
  }

  if (groupBy === 'activity') {
    // Newest activity first, pinned or not (Nov 27 2026): each row shows its age, so a pinned 2h session
    // above a 2m one read as unsorted. Pins have their own place in By room.
    return listed.length > 0 ? [{ key: 'activity', kind: 'none', title: 'Recent activity', sessions: [...listed].sort(byNewestActivity) }] : [];
  }

  // By room, Central, Pinned, Active now then Finished go first, as the desktop rail's
  // frames (Oct 22 2026 for Pinned, Oct 27 2026 for Central): their rules and order
  // (sessionStrip.ts, recentSessions.ts), narrowed by the filter and search; each session also
  // stays in its room.
  // A search draws none of them, as on the desktop (Dec 29 2026): a match shows once, in its room.
  const byRoom = groupBy === 'room';
  const builtins = byRoom && !query.trim();
  const recentIds = builtins
    ? pickActiveNow(listed.filter((s) => !putDown.includes(s.sessionId)), now, recentOrder).map((s) => s.sessionId)
    : [];
  // While a session that belongs in Active now is put down, the group is drawn even when empty, or nothing could put it back.
  const keepRecent = builtins && live.some((s) => putDown.includes(s.sessionId) && isActiveNow(s));
  const items = buildStripItems({ filtered: listed, all: listed, rooms, mode: groupBy, recentIds, finishedIds: builtins ? finishedIds : [], showPinned: builtins, showCentral: builtins && showCentral,
    keepCentral: keepCentral && live.length > 0 && filter === 'all' && !hideEmptyRooms, keepRecent });
  const groups: SessionGroup[] = [];
  const loose: Session[] = [];
  const roomGroup = (room: Room, list: Session[], color: string): SessionGroup => {
    const ups = ancestorsOf(rooms, room);
    if (ups.length === 0) return { key: `room:${room.id}`, kind: 'room', title: room.name, sessions: list, room, color };
    const inherited = ups.find((r) => r.color !== undefined)?.color ?? roomColor(ups[ups.length - 1]);
    return {
      key: `room:${room.id}`, kind: 'room', title: room.name, sessions: list, room, color: room.color ?? inherited,
      sub: true, depth: ups.length, ancestorIds: ups.map((r) => r.id),
    };
  };
  // AASC-55: unfiltered, every room has a group, an empty one too — something
  // to drop a session into, and to reorder, fold or kill like any other. The
  // desktop strip leaves empty rooms out; filtered or searched, so does the phone.
  const showEmptyRooms = groupBy === 'room' && filter === 'all' && !query.trim() && !hideEmptyRooms;
  const framed = new Set(items.flatMap((item) => (item.type === 'room' ? [item.room.id] : [])));
  // Tree order (Dec 14 2026): an empty sub-room sits under its parent, after the parent's other sub-rooms in list order.
  const ordered = showEmptyRooms ? roomsInTreeOrder(rooms) : [];
  const emptyRooms = ordered.filter((r) => !framed.has(r.id));
  const rank = (r: Room) => ordered.indexOf(r);
  const placeEmptyBefore = (room: Room | null) => {
    // Empty rooms go where list order puts them: before the first framed room that ranks after them.
    while (emptyRooms.length > 0 && (room === null || rank(emptyRooms[0]) < rank(room))) {
      const empty = emptyRooms.shift()!;
      groups.push(roomGroup(empty, [], roomColor(empty)));
    }
  };
  for (const item of items) {
    if (item.type === 'central') {
      groups.push({ key: 'central', kind: 'central', title: 'Central', sessions: item.sessions });
    } else if (item.type === 'pinned') {
      groups.push({ key: 'pinned', kind: 'pinned', title: 'Pinned', sessions: item.sessions });
    } else if (item.type === 'recent') {
      groups.push({ key: 'recent', kind: 'recent', title: 'Active now', sessions: item.sessions });
    } else if (item.type === 'finished') {
      groups.push({ key: 'finished', kind: 'finished', title: 'Finished', sessions: item.sessions });
    } else if (item.type === 'room') {
      placeEmptyBefore(item.room);
      const g = roomGroup(item.room, item.sessions, item.color);
      groups.push(item.subtreeCount !== undefined && item.subtreeCount !== item.sessions.length ? { ...g, subtreeCount: item.subtreeCount } : g);
    } else if (item.type === 'project') {
      const { group } = item;
      groups.push({
        key: `project:${group.key}`,
        kind: 'project',
        title: group.label,
        sessions: group.sessions,
        color: item.color,
        projectKey: group.key,
        launchPath: group.launchPath,
        local: group.local,
      });
    } else if (item.type === 'session') {
      loose.push(item.session);
    }
  }
  placeEmptyBefore(null);
  const drawn = groupBy === 'project' ? applyProjectOrder(groups, (g) => g.projectKey ?? '', projectOrder) : groups;
  return loose.length > 0
    ? [...drawn, { key: `none:${groupBy}`, kind: 'none', title: groupBy === 'room' ? 'No room' : 'No project', sessions: loose }]
    : drawn;
}

/** How many listed sessions a filter chip would show (its count). */
export function filterCount(sessions: Iterable<SectionFields & { isFloating?: boolean }>, filter: SessionsFilter): number {
  let n = 0;
  for (const s of sessions) if (s.status !== 'ended' && !s.isFloating && matchesFilter(s, filter)) n += 1;
  return n;
}
