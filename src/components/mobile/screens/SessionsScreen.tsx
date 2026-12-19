/**
 * SessionsScreen — the Sessions tab's root (AASC-40, design §5.1).
 *
 *            Sessions                     ⌕  ＋   the title in the bar (no large title)
 *   ● Online · Home network · MacBook             one line; the chips count, ＋ starts
 *   (All 12) (Needs you 3) (Working 4) (Group: Status ▾)
 *   NEEDS YOU · WORKING · FINISHED · IDLE (folds when long)
 *
 * Ended sessions stay in History. A row opens the session (Chat for Claude Code
 * and Codex, Terminal otherwise) and marks it read here; swipe it for Mark read,
 * Mute and More; hold it for rename, remark, room, fork, clone, restart
 * and kill (kill and restart confirm). Group by Room / Project use the desktop
 * strip's grouping and order; the list opens by Room when the Mac has rooms (as the
 * desktop strip does), else by Status, until this phone picks one. Grouped by room (AASC-55) the list is the
 * desktop's room strip on a phone: hold a room's ≡ to reorder rooms, hold a
 * session's ≡ to drag it into another room (tap it for "Move to room…"), tap a
 * room's name to fold it (this phone only), and its ⋯ moves it up or down,
 * renames, recolours, deletes it or kills its sessions (only those shared with
 * this phone). Grouped by project (Nov 4 2026) a project folds and drags the same
 * way, both on this phone only: the Mac keeps no project order. Pull down (or
 * Refresh in the search bar) re-asks the Mac.
 */
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Session } from '@/types';
import { Button, Chip, EmptyState, ListRow, ListSection, MenuButton, Screen, Sheet } from '../kit';
import type { ContextMenuItem, SwipeAction } from '../kit';
import { EllipsisIcon, SessionsTabIcon } from '../kit/kitIcons';
import { AgendaIcon, CloneIcon, ComputersIcon, ForkIcon, KillIcon, MoreIcon, PinIcon, PhoneCallIcon, PlusIcon, RenameIcon, RestartIcon, SparkIcon, SpeakerIcon } from '../phoneIcons';
import { pinnedMoveOrder } from '@/lib/pinMove';
import { SearchIcon } from '../projectIcons';
import { ManageRoomsSheet, RoomIcon } from '../RoomSheets';
import VoiceCentralSheet from './VoiceCentralSheet';
import { CentralGroupHeader, PinnedGroupHeader, ProjectGroupHeader, RecentGroupHeader, RoomGroupHeader, RoomGroupSheets } from './RoomGroupParts';
import { useCollapsedRooms } from './useCollapsedRooms';
import { useProjectOrder } from './useProjectOrder';
import { useSessionRoomDrag, type GripHandlers, type SessionDrag } from './useSessionRoomDrag';
import { useIsHostDevice } from '../views/hostAccess';
import SessionListRow from './SessionListRow';
import ConnectionBanner from './ConnectionBanner';
import CliLoginBanner from './CliLoginBanner';
import CallMemoryBanner from './CallMemoryBanner';
import NewSessionSheet from './NewSessionSheet';
import SessionSheets, { type SessionSheetKind } from './info/SessionSheets';
import { forkBlocker, useSessionActions } from './info/useSessionActions';
import { nativeShellCallUrl } from '@/lib/platform';
import { sessionCallBlocker, sessionCallUrl } from '@/lib/voice/sessionCall';
import { nativeShellSwitchUrl } from '@/lib/chat/thisPhone';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useOpenScreen, useOpenTerminalScreen } from '../app/listPane';
import { useRoomStore } from '@/stores/roomStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import { useCentralSessionsShown } from '@/stores/centralFeatureStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { putDownToday } from '@/lib/recentPutDown';
import { isAlerting } from '@/lib/alertNotify';
import { sessionAlertOf } from '@/lib/sessionAlertLevel';
import { PutDownIcon } from '@/components/session/PutDownIcon';
import { agendaButtonLabel, countOpenTasks, openTaskBadge } from '@/lib/agendaCount';
import { useAgendaStore } from '@/stores/agendaStore';
import { usePullToRefresh, type PullPhase } from '@/hooks/usePullToRefresh';
import { showToast } from '@/components/ui/ToastContainer';
import { refreshSessionList } from '@/lib/sessionRefresh';
import { useRoomDragReorder } from '@/hooks/useRoomDragReorder';
import type { RoomDragRect } from '@/lib/roomDragReorder';
import { requestRoomChange, useIsRoomWriter } from '@/lib/roomSync';
import { reorderOpFor, sessionDropOp, type RoomGroupRect } from '@/lib/chat/roomsListModel';
import { projectOrderAfterDrag } from '@/lib/chat/projectsListModel';
import { defaultSegment, infoPath, morePath, sessionHasChat, sessionPath } from '@/lib/chat/phoneRoutes';
import { detectCli } from '@/lib/cliDetect';
import { restartBlocker } from '@/lib/chat/sessionInfoModel';
import { markSessionRead, readStamp, useSessionReads } from '@/lib/chat/sessionReads';
import { useClock } from '@/lib/chat/clock';
import {
  CONNECTION_WORDS,
  GROUP_BY_OPTIONS,
  IDLE_FOLD_AT,
  SESSIONS_FILTERS,
  connectionPath,
  filterCount,
  groupSessions,
  isUnreadFinish,
  type SessionGroup,
  type SessionsFilter,
  type SessionsGroupBy,
} from '@/lib/chat/sessionsModel';
import styles from '@/styles/modules/mobile/Sessions.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';
import ConversationHits, { CONTENT_HITS_SHOWN } from './ConversationHits';
import { searchSessionContent } from '@/lib/sessionContentSearch';
import { useMoreToTheRight } from '@/hooks/useMoreToTheRight';
import { onShellComputers, readShellComputers } from '@/lib/chat/shellComputers';
import KeptSessionsList from './KeptSessionsList';
import { proceedNow } from '@/lib/chat/proceedNow';
import { saveSessionsCache } from '@/lib/phoneSessionsCache';
import { proceedShown } from '@/lib/sessionStatusStyle';
import DeviceSwitcher from './DeviceSwitcher';
import { recapAction, recapStale, requestRecap } from '@/hooks/useSessionRecap';
import { typedPrompts } from '@/lib/promptPeek';
import { foldGroups, groupByRoom } from '@/lib/builtinFrameGroups';
import { roomsInListOrder } from '@/lib/roomOrder';
import type { RecentOrder } from '@/lib/recentSessions';
import type { Room } from '@/stores/roomStore';

// The desktop's hover peek, from the row menu (Nov 27 2026): recent prompts and the AI Summary.
const RecentPromptsSheet = lazy(() => import('./RecentPromptsSheet'));

const GROUP_KEY = 'aasc.phoneSessionsGroup';
const FIT = ['fit'] as const;

const PULL_WORDS: Record<PullPhase, string> = {
  idle: '',
  pulling: 'Pull to refresh',
  armed: 'Release to refresh',
  refreshing: 'Refreshing…',
};

/** The grouping this phone chose, or null if it never chose one (then rooms decide, below). */
function readGroupChoice(): SessionsGroupBy | null {
  try {
    const v = localStorage.getItem(GROUP_KEY);
    return v === 'room' || v === 'project' || v === 'status' || v === 'activity' ? v : null;
  } catch {
    return null;
  }
}

async function refreshOrSay(): Promise<void> {
  const ok = await refreshSessionList();
  if (!ok) showToast('Couldn’t reach your Mac. Still trying to reconnect.', 'error');
}

// ---------------------------------------------------------------------------
// The computer button
// ---------------------------------------------------------------------------

/**
 * The computer button, top left of the bar (Nov 28 2026): the host line that sat under the bar and the ⋯ menu's
 * "Switch or manage computers", merged. A laptop with a dot (green online, amber reconnecting). In the phone app
 * it opens the app's switcher (this computer, the account's others); in a phone browser, which has none, it says
 * the line the strip used to show. Either way the line is its spoken name.
 */
function ComputerButton() {
  const connected = useWsStore((s) => s.connected);
  const macName = usePresenceStore((s) => s.devices.find((d) => d.isLocal)?.label);
  const path = connectionPath(window.location.hostname);
  const switchUrl = nativeShellSwitchUrl();
  const line = `${connected ? 'Online' : 'Reconnecting…'} · ${CONNECTION_WORDS[path]} · ${macName || 'Your Mac'}`;
  const onClick = switchUrl
    ? () => window.location.assign(switchUrl)
    : () => showToast(line, connected ? 'info' : 'warning');
  return (
    <button
      type="button"
      className={`${styles.navAction} ${styles.computerButton}`}
      data-online={connected ? '' : undefined}
      aria-label={switchUrl ? `Switch computer: ${line}` : `Your Mac: ${line}`}
      onClick={onClick}
      data-testid="computer-button"
    >
      <ComputersIcon />
      <span className={styles.computerDot} aria-hidden="true" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// One group (a status section, a room, a project)
// ---------------------------------------------------------------------------

/** What a group grouped by room adds (AASC-55): folding, both drags, the room's menu. */
interface RoomGrouping {
  collapsed: ReadonlySet<string>;
  onToggleRoom: (roomId: string) => void;
  /** The built-in Central, Pinned and Recent groups' folds: the desktop's own flags, on this device. */
  centralCollapsed: boolean;
  onToggleCentral: () => void;
  recentCollapsed: boolean;
  onToggleRecent: () => void;
  /** Recent lists 20, not 10 (this phone's ⌄⌄; the desktop keeps its own choice). */
  recentExpanded: boolean;
  onToggleRecentLimit: () => void;
  /** The live sessions put down from Recent today (Nov 24 2026): the header's Put back chip lists them. */
  recentPutDown: readonly Session[];
  pinnedCollapsed: boolean;
  onTogglePinned: () => void;
  /** Dec 19 2026 (plan D7): Pinned and Recent list their copies under room rows, each row folding on this device
   *  (`pinned:<key>` / `recent:<key>`, the desktop rail's keys), and Recent's order switch. */
  roomList: readonly Room[];
  frameFolds: ReadonlySet<string>;
  onToggleFrameFold: (key: string) => void;
  recentOrder: RecentOrder;
  onToggleRecentOrder: () => void;
  onRoomMenu: (roomId: string) => void;
  onRoomGripDown: (e: PointerEvent, roomId: string) => void;
  /** The room being reordered, and how far each passed room slides aside. */
  liftedRoomId: string | null;
  roomShifts: ReadonlyMap<string, number>;
  registerRoomEl: (roomId: string, el: HTMLElement | null) => void;
  registerGroup: (key: string, roomId: string | null, el: HTMLElement | null) => void;
  gripFor: (sessionId: string, fromRoomId: string | null) => GripHandlers;
  sessionDrag: SessionDrag | null;
}

/** What a group grouped by project adds (Nov 4 2026): folding and the drag, both this phone's. */
interface ProjectFrames {
  collapsed: ReadonlySet<string>;
  onToggle: (projectKey: string) => void;
  onGripDown: (e: PointerEvent, projectKey: string) => void;
  /** The project being reordered, and how far each passed project slides aside. */
  liftedKey: string | null;
  shifts: ReadonlyMap<string, number>;
  registerEl: (projectKey: string, el: HTMLElement | null) => void;
}

interface GroupProps {
  group: SessionGroup;
  /** The Idle section may fold (not while a search lists every match). */
  foldable: boolean;
  groupBy: SessionsGroupBy;
  now: number;
  folded: boolean;
  onToggleFold: () => void;
  /** `inRecent`: the row is Recent's copy, which alone offers Put down (as on the desktop). */
  rowProps: (session: Session, inRecent: boolean) => { swipeActions: SwipeAction[]; menuItems: ContextMenuItem[]; alerting: boolean };
  onOpen: (session: Session) => void;
  /** Set when grouped by room. */
  rooms?: RoomGrouping;
  /** Set when grouped by project. */
  projects?: ProjectFrames;
  /** A project group's ＋: a new session in its folder, as the desktop's project frames offer. */
  onNewHere?: (dir: string) => void;
}

/** This phone's Recent limit: '20' or '10' (absent = 10). The desktop's own key is separate. */
const RECENT_EXPANDED_KEY = 'aasc.phone.recentExpanded';
function readRecentExpanded(): boolean {
  try { return localStorage.getItem(RECENT_EXPANDED_KEY) === '20'; } catch { return false; }
}

/** "Move up / down in Pinned" for a pinned row, leaving out a step past either end. */
function pinnedStepItems(
  sessions: Iterable<Session>,
  id: string,
  setPinnedOrder: (ids: readonly string[]) => void,
): ContextMenuItem[] {
  const list = [...sessions];
  return ([[-1, 'pin-up', 'Move up in Pinned'], [1, 'pin-down', 'Move down in Pinned']] as const).flatMap(([step, itemId, label]) => {
    const order = pinnedMoveOrder(list, id, step);
    return order ? [{ id: itemId, label, onSelect: () => setPinnedOrder(order) }] : [];
  });
}

function GroupSection({ group, foldable, groupBy, now, folded, onToggleFold, rowProps, onOpen, rooms, projects, onNewHere }: GroupProps) {
  const count = group.sessions.length;
  const roomId = group.room?.id ?? null;
  const projectKey = projects ? group.projectKey ?? null : null;
  // Central, Pinned and Recent (By room) list sessions that are also in their rooms: never a
  // drop target (their null room would read as "No room") and their copies have no grip.
  const builtin = group.kind === 'central' || group.kind === 'recent' || group.kind === 'pinned';
  const frameFolded = group.kind === 'central' ? !!rooms?.centralCollapsed
    : group.kind === 'recent' ? !!rooms?.recentCollapsed
    : group.kind === 'pinned' ? !!rooms?.pinnedCollapsed
    : projectKey ? !!projects?.collapsed.has(projectKey)
    : !!(rooms && roomId && rooms.collapsed.has(roomId));
  const groupRef = useCallback((el: HTMLDivElement | null) => {
    if (projectKey) projects?.registerEl(projectKey, el);
    if (!rooms || builtin) return;
    rooms.registerGroup(group.key, roomId, el);
    if (roomId) rooms.registerRoomEl(roomId, el);
  }, [rooms, projects, builtin, group.key, roomId, projectKey]);
  // The header sits outside the list's region, so the region is named by the
  // group alone ("Needs you"), not by its buttons too.
  const header = rooms && group.kind === 'central' ? (
    <CentralGroupHeader count={count} collapsed={frameFolded} onToggle={rooms.onToggleCentral} />
  ) : rooms && group.kind === 'pinned' ? (
    <PinnedGroupHeader count={count} collapsed={frameFolded} onToggle={rooms.onTogglePinned} />
  ) : rooms && group.kind === 'recent' ? (
    <RecentGroupHeader
      count={count}
      collapsed={frameFolded}
      onToggle={rooms.onToggleRecent}
      limit={group.recentHasMore ? { expanded: rooms.recentExpanded, onToggle: rooms.onToggleRecentLimit } : undefined}
      order={{ value: rooms.recentOrder, onToggle: rooms.onToggleRecentOrder }}
      putDown={rooms.recentPutDown}
    />
  ) : rooms && group.room ? (
    <RoomGroupHeader
      room={group.room}
      title={group.title}
      count={group.subtreeCount ?? count}
      color={group.color}
      collapsed={frameFolded}
      onToggle={rooms.onToggleRoom}
      onMenu={rooms.onRoomMenu}
      onGripDown={group.sub ? undefined : rooms.onRoomGripDown}
    />
  ) : projects && projectKey ? (
    <ProjectGroupHeader
      projectKey={projectKey}
      title={group.title}
      count={count}
      color={group.color}
      collapsed={frameFolded}
      onToggle={projects.onToggle}
      onGripDown={projects.onGripDown}
      onNew={group.launchPath && group.local !== false && onNewHere ? () => onNewHere(group.launchPath!) : undefined}
    />
  ) : (
    <div className={styles.groupHeader}>
      <h2 className={styles.groupTitle}>{group.title} · {count}</h2>
      {foldable && (
        <button type="button" className={styles.groupAction} onClick={onToggleFold} aria-expanded={!folded}>
          {folded ? `Show ${count}` : 'Hide'}
        </button>
      )}
    </div>
  );
  // A sub-room folds away with any room above it on this phone (Dec 14 2026; any depth, Dec 17).
  if (group.sub && rooms && (group.ancestorIds ?? (group.room?.parentId ? [group.room.parentId] : [])).some((id) => rooms.collapsed.has(id))) return null;
  const drag = builtin ? null : rooms?.sessionDrag ?? null;
  const frameId = roomId ?? projectKey;
  const frameShift = frameId ? (rooms?.roomShifts ?? projects?.shifts)?.get(frameId) : undefined;
  const lifted = frameId !== null && (rooms?.liftedRoomId ?? projects?.liftedKey) === frameId;
  return (
    <div
      ref={groupRef}
      className={`${styles.group} ${rooms || projects ? roomStyles.roomGroup : ''}${builtin ? ` ${roomStyles.recentGroup}` : ''}${group.sub ? ` ${roomStyles.subRoomGroup}` : ''}`}
      data-room-lifted={lifted ? '' : undefined}
      data-folded={frameFolded ? '' : undefined}
      data-drop-target={drag && drag.overRoomId === roomId && drag.fromRoomId !== roomId ? '' : undefined}
      style={frameShift || group.sub ? ({
        ...(frameShift ? { '--room-shift': `${frameShift}px` } : {}),
        ...(group.sub ? { '--room-depth': Math.min(group.depth ?? 1, 3) } : {}),
      } as CSSProperties) : undefined}
      data-testid={rooms ? `room-group-${builtin ? group.kind : roomId ?? 'none'}` : projectKey ? `project-group-${projectKey}` : undefined}
    >
      {header}
      {frameFolded ? null : (
      <ListSection label={group.title} className={styles.groupList}>
      {count === 0 && rooms && group.kind === 'recent' ? (
        <li className={roomStyles.emptyRoom}>All put down for today.</li>
      ) : count === 0 && rooms ? (
        <li className={roomStyles.emptyRoom}>No sessions. Hold a session’s ≡ and drop it here.</li>
      ) : folded ? (
        <li className={styles.foldedNote}>
          <button type="button" className={styles.foldedButton} onClick={onToggleFold} aria-expanded={false}>
            {count} idle sessions folded · Show them
          </button>
        </li>
      ) : (() => {
        const rowFor = (s: Session) => (
          <SessionListRow
            key={s.sessionId}
            session={s}
            now={now}
            hideRoom={groupBy === 'room' && !builtin}
            hideProject={groupBy === 'project'}
            onOpen={onOpen}
            grip={builtin ? undefined : rooms?.gripFor(s.sessionId, roomId)}
            dragY={drag?.sessionId === s.sessionId ? drag.dy : undefined}
            {...rowProps(s, group.kind === 'recent')}
          />
        );
        if (!rooms || (group.kind !== 'pinned' && group.kind !== 'recent')) return group.sessions.map(rowFor);
        // Dec 19 2026 (plan D7): under their room rows, as the desktop rail's PINNED and RECENT.
        const frame = group.kind;
        const rows = groupByRoom(group.sessions, rooms.roomList, frame === 'pinned' ? 'rooms' : 'first');
        return foldGroups(rows, (key) => rooms.frameFolds.has(`${frame}:${key}`)).map((g) => (
          <Fragment key={g.key}>
            <li className={roomStyles.frameRoomRow} data-depth={g.depth || undefined}>
              <button
                type="button"
                className={roomStyles.frameRoomButton}
                aria-expanded={!g.folded}
                aria-label={`${g.folded ? 'Show' : 'Fold'} ${g.label} in ${group.title}, ${g.total}`}
                onClick={() => rooms.onToggleFrameFold(`${frame}:${g.key}`)}
              >
                <span aria-hidden="true">{g.folded ? '▸' : '▾'}</span>
                <span className={roomStyles.frameRoomDot} style={g.color ? ({ '--room-color': g.color } as CSSProperties) : undefined} data-hollow={g.room ? undefined : ''} aria-hidden="true" />
                <span className={roomStyles.frameRoomName}>{g.label}</span>
                {g.folded && <span className={roomStyles.frameRoomCount}>{g.total}</span>}
              </button>
            </li>
            {!g.folded && g.sessions.map(rowFor)}
          </Fragment>
        ));
      })()}
      </ListSection>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export default function SessionsScreen() {
  const sessions = useSessionStore((s) => s.sessions);
  const setPinnedOrder = useSessionStore((s) => s.setPinnedOrder);
  const snapshotReceived = useWsStore((s) => s.snapshotReceived);
  const connected = useWsStore((s) => s.connected);
  const hiddenCount = useWsStore((s) => s.hiddenCount);
  const rooms = useRoomStore((s) => s.rooms);
  // Plan C2 (Dec 19 2026): keep the live list on this phone, so the next cold switch draws it at once.
  useEffect(() => {
    if (!snapshotReceived) return undefined;
    const t = window.setTimeout(() => saveSessionsCache(sessions.values()), 2_000);
    return () => window.clearTimeout(t);
  }, [sessions, snapshotReceived]);
  // In the iPad's split view the list opens into the right pane (listPane.ts).
  const push = useOpenScreen();
  const openTerminal = useOpenTerminalScreen();
  // The Agenda button (Dec 5 2026): the open-task count, read once per visit so it shows before Agenda is
  // opened. Once only: a failed read must not re-arm itself (it looped when keyed on loaded/loading).
  const openTasks = useAgendaStore((s) => countOpenTasks(s.tasks.values()));
  useEffect(() => {
    const agenda = useAgendaStore.getState();
    if (!agenda.loaded && !agenda.loading) void agenda.fetchTasks();
  }, []);
  const reads = useSessionReads();
  const now = useClock();
  const { copy, setNotifications, setPinned, markRead } = useSessionActions();

  const [filter, setFilter] = useState<SessionsFilter>('all');
  const [groupChoice, setGroupChoice] = useState<SessionsGroupBy | null>(readGroupChoice);
  // Rooms first, as the desktop's strip opens, when the Mac has any (Oct 20 2026: a phone that
  // opened on Status hid its rooms and their management behind the half-visible "By status" chip).
  const groupBy: SessionsGroupBy = groupChoice ?? (rooms.length > 0 ? 'room' : 'status');
  const [groupSheet, setGroupSheet] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [idleOpen, setIdleOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  /** The folder the New session sheet lists first: a project group's ＋. */
  const [newDir, setNewDir] = useState<string | null>(null);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  // The session whose Recent prompts sheet is open (the row menu's first two items).
  const [recentFor, setRecentFor] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SessionSheetKind | null>(null);
  const [roomMenuId, setRoomMenuId] = useState<string | null>(null);
  const [manageRooms, setManageRooms] = useState(false);
  const [pickCentral, setPickCentral] = useState(false);
  const isHost = useIsHostDevice();
  const isRoomWriter = useIsRoomWriter();
  const { collapsed: collapsedRooms, toggle: toggleRoom } = useCollapsedRooms(rooms);
  const roomsListed = useMemo(() => roomsInListOrder(rooms), [rooms]);
  const centralCollapsed = useUiStore((s) => s.centralRoomCollapsed);
  const toggleCentral = useUiStore((s) => s.toggleCentralRoomCollapsed);
  const recentCollapsed = useUiStore((s) => s.recentRoomCollapsed);
  const toggleRecent = useUiStore((s) => s.toggleRecentRoomCollapsed);
  const pinnedCollapsed = useUiStore((s) => s.pinnedRoomCollapsed);
  const togglePinned = useUiStore((s) => s.togglePinnedRoomCollapsed);
  const recentOrder = useUiStore((s) => s.recentRoomOrder);
  const toggleRecentOrder = useUiStore((s) => s.toggleRecentRoomOrder);
  const frameGroupFolds = useUiStore((s) => s.frameGroupFolds);
  const toggleFrameGroupFold = useUiStore((s) => s.toggleFrameGroupFold);
  // By project: the desktop frames' own fold flag, on this device, like the built-in groups above.
  const collapsedProjects = useUiStore((s) => s.collapsedProjects);
  const toggleProject = useUiStore((s) => s.toggleProjectCollapsed);
  const { order: projectOrder, save: saveProjectOrder } = useProjectOrder();
  const searchRef = useRef<HTMLInputElement>(null);
  const [chipsRef, moreChips] = useMoreToTheRight<HTMLDivElement>();
  // Dec 9 2026: the phone app's computers, as a row at the top (DeviceSwitcher); null outside the app or with one.
  const [computers, setComputers] = useState(readShellComputers);
  // Dec 19 2026: the app hands a kept page its list again with fresh needs-you counts.
  useEffect(() => onShellComputers(setComputers), []);
  const manageUrl = nativeShellSwitchUrl();

  const setGroupBy = useCallback((next: SessionsGroupBy) => {
    setGroupChoice(next);
    try { localStorage.setItem(GROUP_KEY, next); } catch { /* the choice lasts until reload */ }
  }, []);

  const showCentral = useCentralSessionsShown();
  // Recent's 10 ↔ 20 on this phone (Nov 18 2026): 10 until asked, so the rooms stay near the top.
  const [recentExpanded, setRecentExpanded] = useState(readRecentExpanded);
  const toggleRecentLimit = useCallback(() => {
    setRecentExpanded((was) => {
      const next = !was;
      try { localStorage.setItem(RECENT_EXPANDED_KEY, next ? '20' : '10'); } catch { /* lasts until reload */ }
      return next;
    });
  }, []);
  // Put down (Nov 24 2026): this device's list, the desktop's rules (recentPutDown.ts); the clock brings them back at midnight.
  const putDownState = useRecentPutDownStore((st) => st.putDown);
  const putDownIds = useMemo(() => putDownToday(putDownState, now), [putDownState, now]);
  const recentPutDown = useMemo(
    () => putDownIds.flatMap((id) => {
      const s = sessions.get(id);
      return s && s.status !== 'ended' && !s.isFloating ? [s] : [];
    }),
    [putDownIds, sessions],
  );
  const groups = useMemo(
    () => groupSessions({ sessions: sessions.values(), groupBy, filter, query, rooms, reads, now, showCentral, projectOrder, recentExpanded, recentOrder, putDown: putDownIds }),
    [sessions, groupBy, filter, query, rooms, reads, now, showCentral, projectOrder, recentExpanded, recentOrder, putDownIds],
  );
  // What the live sessions said and did, for a search (the desktop's ⇧⌘F search, Oct 20 2026).
  const contentHits = useMemo(() => {
    if (!query.trim()) return [];
    const live = [...sessions.values()].filter((s) => s.status !== 'ended' && !s.isFloating);
    return searchSessionContent(live, query, CONTENT_HITS_SHOWN);
  }, [sessions, query]);
  const counts = useMemo(() => ({
    all: filterCount(sessions.values(), 'all'),
    'needs-you': filterCount(sessions.values(), 'needs-you'),
    working: filterCount(sessions.values(), 'working'),
  }), [sessions]);

  const blocker = !connected ? 'Reconnecting to your Mac…' : null;
  const closeNew = useCallback(() => setNewOpen(false), []);
  const openNew = useCallback(() => { setNewDir(null); setNewOpen(true); }, []);
  const openNewHere = useCallback((dir: string) => { setNewDir(dir); setNewOpen(true); }, []);
  const closeGroupSheet = useCallback(() => setGroupSheet(false), []);
  const closeRoomMenu = useCallback(() => setRoomMenuId(null), []);
  const closeManageRooms = useCallback(() => setManageRooms(false), []);
  const openSheet = useCallback((id: string, kind: SessionSheetKind) => {
    setSheetFor(id);
    setSheet(kind);
  }, []);

  const open = useCallback((session: Session) => {
    markSessionRead(session.sessionId, readStamp(session));
    push(sessionPath(session.sessionId, defaultSegment(detectCli(session))));
  }, [push]);
  const openHit = useCallback((id: string) => {
    const target = useSessionStore.getState().sessions.get(id);
    if (target) open(target);
  }, [open]);
  // The actions sheet's "Terminal" (AASC-56): over the session's Chat, or a shell's Terminal tab.
  const openSessionTerminal = useCallback((id: string) => {
    const target = useSessionStore.getState().sessions.get(id);
    openTerminal(id, target ? sessionHasChat(detectCli(target)) : true);
  }, [openTerminal]);

  const putDownSession = useRecentPutDownStore((st) => st.putDownSession);
  const closeRecent = useCallback(() => setRecentFor(null), []);
  // From the list there is no Prompts tab on screen: a prompt or "All prompts" opens the session's.
  const openRecentPrompts = useCallback(() => {
    if (recentFor) push(sessionPath(recentFor, 'prompts'));
    setRecentFor(null);
  }, [recentFor, push]);
  const peekItems = useCallback((s: Session): ContextMenuItem[] => {
    const id = s.sessionId;
    const action = recapAction(s.recap, recapStale(s), false);
    return [
      { id: 'recent', label: 'Recent prompts…', onSelect: () => setRecentFor(id) },
      {
        id: 'summarize',
        // The desktop's labels, but "Summarize" (a verb) for a first one in a menu of verbs.
        label: action.kind === 'new' ? 'Summarize' : action.label,
        icon: <SparkIcon />,
        disabledReason: typedPrompts(s).length === 0 ? 'No prompts typed yet.' : undefined,
        // While one is being made, the sheet shows it arriving; asking again would only queue a second run.
        onSelect: () => {
          if (action.kind !== 'running') void requestRecap(id);
          setRecentFor(id);
        },
      },
    ];
  }, []);
  const rowProps = useCallback((s: Session, inRecent: boolean) => {
    const id = s.sessionId;
    const unread = isUnreadFinish(s, reads);
    // Recent's copy swipes to Put down in Mute's place (Nov 24 2026): still three actions, and Mute stays in the menu.
    const swipeActions: SwipeAction[] = [
      // Dec 19 2026 (plan D2): a last answer that asks to proceed swipes to Proceed first.
      ...(proceedShown(s) ? [{ id: 'proceed', label: 'Proceed', tone: 'accent' as const, onAction: () => void proceedNow(id) }] : []),
      { id: 'read', label: unread ? 'Mark read' : 'Read', tone: 'accent', onAction: () => markRead(s) },
      inRecent
        ? { id: 'put-down', label: 'Put down', icon: <PutDownIcon size={20} />, onAction: () => putDownSession(id) }
        : { id: 'mute', label: s.muted ? 'Unmute' : 'Mute', icon: <SpeakerIcon width={20} height={20} />, onAction: () => setNotifications(s, !!s.muted) },
      { id: 'more', label: 'More', icon: <EllipsisIcon />, onAction: () => openSheet(id, 'actions') },
    ];
    const ended = s.status === 'ended';
    // A voice call to this session (Dec 2 2026), in the app only.
    const callOne = sessionCallUrl(s, `${window.location.pathname}${window.location.search}`);
    const menuItems: ContextMenuItem[] = [
      ...peekItems(s),
      ...(callOne ? [{ id: 'call', label: 'Call this session', icon: <PhoneCallIcon />, disabledReason: sessionCallBlocker(s) ?? undefined, onSelect: () => window.location.assign(callOne) }] : []),
      { id: 'read', label: 'Mark read', disabledReason: unread ? undefined : 'Nothing new since you read it.', onSelect: () => markRead(s) },
      { id: 'mute', label: s.muted ? 'Turn notifications on' : 'Mute notifications', icon: <SpeakerIcon />, onSelect: () => setNotifications(s, !!s.muted) },
      // Out of Recent until midnight; it stays in its room (the desktop's RECENT put-down, Nov 24 2026).
      ...(inRecent ? [{ id: 'put-down', label: 'Put down for today', icon: <PutDownIcon size={20} />, onSelect: () => putDownSession(id) }] : []),
      // The desktop's PINNED frame and respawn (Nov 2 2026; AASC-50 had kept a phone from pinning).
      { id: 'pin', label: s.pinned ? 'Unpin' : 'Pin', icon: <PinIcon />, onSelect: () => void setPinned(s, !s.pinned) },
      // The desktop drags PINNED cards; the phone steps them (Nov 18 2026). Only where a step is possible.
      ...pinnedStepItems(sessions.values(), id, setPinnedOrder),
      { id: 'rename', label: 'Rename', icon: <RenameIcon />, onSelect: () => openSheet(id, 'rename') },
      { id: 'remark', label: 'Remark…', onSelect: () => openSheet(id, 'remark') },
      { id: 'room', label: 'Move to room…', icon: <RoomIcon />, onSelect: () => openSheet(id, 'move-room') },
      { id: 'fork', label: 'Fork', icon: <ForkIcon />, disabledReason: forkBlocker(s) ?? undefined, onSelect: () => void copy(id, 'fork') },
      { id: 'clone', label: 'Clone', icon: <CloneIcon />, onSelect: () => void copy(id, 'clone') },
      { id: 'restart', label: 'Restart…', icon: <RestartIcon />, disabledReason: restartBlocker(s) ?? undefined, onSelect: () => openSheet(id, 'restart') },
      { id: 'kill', label: 'Kill…', icon: <KillIcon />, destructive: true, disabledReason: ended ? 'It has already ended.' : undefined, onSelect: () => openSheet(id, 'kill') },
    ];
    // Alert on (Nov 24 2026): the desktop card's ring, by the same rule; the list is never "the open card". Whether it
    // glows is its alert level's (Nov 25 2026, lib/sessionAlertLevel.ts).
    const alerting = isAlerting(s, { isCurrent: false, finishedUnseen: unread, glow: sessionAlertOf(s).outputs.glow });
    return { swipeActions, menuItems, alerting };
  }, [reads, markRead, setNotifications, setPinned, setPinnedOrder, sessions, openSheet, copy, putDownSession, peekItems]);

  const pull = usePullToRefresh<HTMLDivElement>(refreshOrSay);
  const pullHost = useRef<HTMLDivElement>(null);
  const { scrollerRef: pullScrollerRef } = pull;
  useEffect(() => {
    // The Screen's own scroller is the one the pull reads and writes (--pull).
    pullScrollerRef.current = pullHost.current?.parentElement as HTMLDivElement | null;
  });

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  // ---- Grouped by room (AASC-55) or by project (Nov 4 2026): frames that fold and drag ----
  const byRoom = groupBy === 'room';
  const byProject = groupBy === 'project';
  // The room groups on screen, in order: what a room drag and Move up / down reorder.
  const visibleRoomIds = useMemo(
    // A sub-room's group follows its parent (Dec 14 2026): not a frame of its own to reorder.
    () => (byRoom ? groups.flatMap((g) => (g.room && !g.sub ? [g.room.id] : [])) : []),
    [byRoom, groups],
  );
  const visibleProjectKeys = useMemo(
    () => (byProject ? groups.flatMap((g) => g.projectKey ?? []) : []),
    [byProject, groups],
  );
  // One view is on screen at a time, so one drag serves both: a room id or a project key.
  const frameIds = byRoom ? visibleRoomIds : visibleProjectKeys;
  const frameEls = useRef(new Map<string, HTMLElement>());
  const registerFrameEl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) frameEls.current.set(id, el);
    else frameEls.current.delete(id);
  }, []);
  const getFrameRects = useCallback((): RoomDragRect[] => frameIds.flatMap((id) => {
    const el = frameEls.current.get(id);
    if (!el) return [];
    const r = el.getBoundingClientRect();
    return [{ id, top: r.top, bottom: r.bottom }];
  }), [frameIds]);
  const getFrameEl = useCallback((id: string) => frameEls.current.get(id), []);
  const commitRoomOrder = useCallback((nextIds: string[]) => {
    const op = reorderOpFor(useRoomStore.getState().rooms, nextIds);
    if (!op) return;
    void requestRoomChange(op, isRoomWriter).then((outcome) => {
      if (!outcome.ok) showToast(outcome.message, 'error');
    });
  }, [isRoomWriter]);
  const commitProjectOrder = useCallback((nextKeys: string[]) => {
    // Every project, not only those on screen: a filter must not cost the hidden ones their slots.
    const live = groupSessions({
      sessions: useSessionStore.getState().sessions.values(), groupBy: 'project', filter: 'all', query: '', rooms: [], reads: {}, now: 0,
    }).flatMap((g) => g.projectKey ?? []);
    const next = projectOrderAfterDrag(projectOrder, live, nextKeys);
    if (next) saveProjectOrder(next);
  }, [projectOrder, saveProjectOrder]);
  const frameDrag = useRoomDragReorder(frameIds, getFrameRects, byRoom ? commitRoomOrder : commitProjectOrder, getFrameEl);

  const dropSession = useCallback((sessionId: string, fromRoomId: string | null, target: RoomGroupRect | null) => {
    const op = sessionDropOp(sessionId, fromRoomId, target);
    if (!op || op.type !== 'move') return;
    const name = op.roomId ? useRoomStore.getState().rooms.find((r) => r.id === op.roomId)?.name : null;
    void requestRoomChange(op, isRoomWriter).then((outcome) => {
      if (!outcome.ok) showToast(outcome.message, 'error');
      else showToast(name ? `Moved to ${name}` : 'Taken out of its room', 'info');
    });
  }, [isRoomWriter]);
  const tapGrip = useCallback((sessionId: string) => openSheet(sessionId, 'move-room'), [openSheet]);
  const sessionDrag = useSessionRoomDrag(dropSession, tapGrip);

  const roomGrouping = useMemo<RoomGrouping | undefined>(() => (byRoom ? {
    collapsed: collapsedRooms,
    centralCollapsed,
    onToggleCentral: toggleCentral,
    recentCollapsed,
    onToggleRecent: toggleRecent,
    recentExpanded,
    onToggleRecentLimit: toggleRecentLimit,
    recentPutDown,
    pinnedCollapsed,
    onTogglePinned: togglePinned,
    roomList: roomsListed,
    frameFolds: frameGroupFolds,
    onToggleFrameFold: toggleFrameGroupFold,
    recentOrder,
    onToggleRecentOrder: toggleRecentOrder,
    onToggleRoom: toggleRoom,
    onRoomMenu: setRoomMenuId,
    onRoomGripDown: frameDrag.onPointerDown,
    liftedRoomId: frameDrag.draggingId,
    roomShifts: frameDrag.shifts,
    registerRoomEl: registerFrameEl,
    registerGroup: sessionDrag.registerGroup,
    gripFor: sessionDrag.gripFor,
    sessionDrag: sessionDrag.drag,
  } : undefined), [byRoom, collapsedRooms, centralCollapsed, toggleCentral, recentCollapsed, toggleRecent, recentExpanded, toggleRecentLimit, recentPutDown, pinnedCollapsed, togglePinned, roomsListed, frameGroupFolds, toggleFrameGroupFold, recentOrder, toggleRecentOrder, toggleRoom, frameDrag.onPointerDown, frameDrag.draggingId, frameDrag.shifts,
    registerFrameEl, sessionDrag.registerGroup, sessionDrag.gripFor, sessionDrag.drag]);

  const projectFrames = useMemo<ProjectFrames | undefined>(() => (byProject ? {
    collapsed: collapsedProjects,
    onToggle: toggleProject,
    onGripDown: frameDrag.onPointerDown,
    liftedKey: frameDrag.draggingId,
    shifts: frameDrag.shifts,
    registerEl: registerFrameEl,
  } : undefined), [byProject, collapsedProjects, toggleProject, frameDrag.onPointerDown, frameDrag.draggingId, frameDrag.shifts, registerFrameEl]);

  // Nov 22 2026: a voice call to the Voice central, made by the app's own page (it may use the microphone).
  // Null in a phone browser, so the button is the app's alone. The call returns to this tab.
  const callUrl = nativeShellCallUrl(`${window.location.pathname}${window.location.search}`);

  const toggleSearch = useCallback(() => {
    setSearching((on) => !on);
    if (searching) setQuery('');
  }, [searching]);

  // Nov 24 2026: Call AASC and Rooms fold behind one ⋯, so the title stays centred; ＋ (the
  // screen's main action) stays out. Each keeps its old rule: Call in the app only (callUrl), Rooms
  // grouped by room once the Mac answered (rooms stay manageable with no session shared here).
  // Search is its own icon (Dec 2 2026; it was in the ⋯).
  const folded: ContextMenuItem[] = [
    ...(callUrl ? [{ id: 'call', label: 'Call AASC', icon: <PhoneCallIcon />, onSelect: () => window.location.assign(callUrl) }] : []),
    // Dec 19 2026 (plan D15): which Global session answers Call AASC.
    ...(callUrl ? [{ id: 'call-who', label: 'Who answers calls', icon: <PhoneCallIcon />, onSelect: () => setPickCentral(true) }] : []),
    // The app's list of computers moved to the bar's top-left button (Nov 28 2026; here from Nov 27).
    // Dec 9 2026: with the devices row on the page, managing them (settings, unpair, pair) is here.
    ...(computers && manageUrl ? [{ id: 'computers', label: 'Manage computers', icon: <ComputersIcon />, onSelect: () => window.location.assign(manageUrl) }] : []),
    ...(snapshotReceived && byRoom ? [{ id: 'rooms', label: 'New or manage rooms', icon: <RoomIcon />, onSelect: () => setManageRooms(true) }] : []),
  ];

  // Dec 9 2026: Agenda moved to the bar's left, after the computer button: four buttons on the right overflowed their
  // half of the bar and pressed the count against the centred title. Search, ⋯ and ＋ stay right, ＋ last.
  const leading = (
    <>
      {/* Dec 9 2026: the devices row replaces it when the app sent its computers (an older app keeps the button). */}
      {!computers && <ComputerButton />}
      <button type="button" className={`${styles.navAction} ${styles.navActionBadged}`} onClick={() => push(morePath('agenda'))} aria-label={agendaButtonLabel(openTasks)}>
        <AgendaIcon />
        {openTasks > 0 && <span className={styles.navActionCount} aria-hidden="true">{openTaskBadge(openTasks)}</span>}
      </button>
    </>
  );

  const actions = (
    <>
      <button type="button" className={styles.navAction} onClick={toggleSearch} aria-label="Search" aria-pressed={searching}>
        <SearchIcon />
      </button>
      {folded.length > 0 && (
        <MenuButton
          className={styles.navAction}
          label="More actions"
          menuLabel="Session actions"
          items={folded}
          icon={<MoreIcon />}
        />
      )}
      <button type="button" className={styles.navAction} onClick={openNew} aria-label="New session" aria-haspopup="dialog">
        <PlusIcon />
      </button>
    </>
  );

  let body;
  if (!snapshotReceived) {
    body = (
      <KeptSessionsList connected={connected}>
        <EmptyState
          live
          title={connected ? 'Loading sessions…' : 'Connecting to your Mac…'}
          message={connected ? undefined : 'If this takes long, check that AASC is open on your Mac and that this phone can reach it.'}
          action={connected ? undefined : <Button onClick={() => void refreshOrSay()}>Try again</Button>}
        />
      </KeptSessionsList>
    );
  } else if (counts.all === 0) {
    body = (
      <EmptyState
        icon={<SessionsTabIcon />}
        title="No sessions here yet"
        message={hiddenCount > 0
          ? `${hiddenCount} ${hiddenCount === 1 ? 'session runs' : 'sessions run'} on your Mac but ${hiddenCount === 1 ? 'isn’t' : 'aren’t'} shared with this phone. On your Mac, share a session with 📡.`
          : 'No sessions shared with this phone yet. On your Mac, share a session with 📡.'}
        action={<Button variant="primary" onClick={openNew} disabledReason={blocker ?? undefined}>Start a session</Button>}
      />
    );
  } else if (groups.length === 0 && contentHits.length === 0) {
    body = (
      <EmptyState
        title={query ? `Nothing matches “${query}”` : filter === 'needs-you' ? 'Nothing needs you' : 'Nothing is working right now'}
        message={query ? 'Search looks at names, projects and remarks, and at what each session said and did.' : undefined}
        action={<Button onClick={() => { setQuery(''); setFilter('all'); }}>Show all sessions</Button>}
      />
    );
  } else {
    body = groups.map((g) => {
      const foldable = g.section === 'idle' && g.sessions.length > IDLE_FOLD_AT && !query;
      return (
      <GroupSection
        key={g.key}
        group={g}
        foldable={foldable}
        groupBy={groupBy}
        now={now}
        folded={foldable && !idleOpen}
        onToggleFold={() => setIdleOpen((v) => !v)}
        rowProps={rowProps}
        onOpen={open}
        rooms={roomGrouping}
        projects={projectFrames}
        onNewHere={openNewHere}
      />
      );
    });
    if (byRoom || byProject) {
      body = (
        <div className={roomStyles.roomList} data-room-drag={frameDrag.draggingId ? '' : undefined} data-session-drag={sessionDrag.drag ? '' : undefined}>
          {body}
        </div>
      );
    }
  }
  if (snapshotReceived && contentHits.length > 0) {
    body = (
      <>
        {body}
        <ConversationHits hits={contentHits} query={query} onOpen={openHit} />
      </>
    );
  }

  return (
    <Screen title="Sessions" banner={<><ConnectionBanner /><CliLoginBanner />{callUrl && <CallMemoryBanner />}</>} actions={actions} leading={leading} testId="phone-sessions">
      <div
        ref={pullHost}
        className={styles.pullHost}
        data-pull={pull.phase}
        {...pull.handlers}
      >
        <div className={styles.pull} aria-hidden={pull.phase === 'idle' ? true : undefined}>
          {pull.phase !== 'idle' && (
            <span className={styles.pullInner} role="status">
              <span className={styles.pullSpinner} aria-hidden="true" />
              {PULL_WORDS[pull.phase]}
            </span>
          )}
        </div>
        {computers && <DeviceSwitcher computers={computers} />}
        {searching && (
          <div className={styles.searchRow}>
            <div className={styles.searchField}>
            <input
              ref={searchRef}
              type="search"
              className={styles.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, project, remark or what was said"
              aria-label="Search sessions"
              enterKeyHint="search"
            />
              <button type="button" className={styles.searchClose} onClick={toggleSearch} aria-label="Close search">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3.5 3.5l9 9m0-9l-9 9" />
                </svg>
              </button>
            </div>
            <Button small variant="plain" onClick={() => void pull.refresh()} loading={pull.phase === 'refreshing'} loadingLabel="Refreshing">
              Refresh
            </Button>
          </div>
        )}
        {snapshotReceived && counts.all > 0 && (
          <div className={styles.chipsBar}>
            <div ref={chipsRef} className={styles.chips} data-more={moreChips ? '' : undefined} role="group" aria-label="Show">
              {SESSIONS_FILTERS.map((f) => (
                <Chip key={f.value} label={f.label} count={counts[f.value]} selected={filter === f.value} onClick={() => setFilter(f.value)} />
              ))}
            </div>
            {/* Outside the scrolling filters (Oct 20 2026), so a narrow phone never cuts it off. */}
            <Chip
              label={GROUP_BY_OPTIONS.find((o) => o.value === groupBy)?.chip ?? 'Group'}
              onClick={() => setGroupSheet(true)}
            />
          </div>
        )}
        {body}
      </div>

      <NewSessionSheet open={newOpen} onClose={closeNew} preferDir={newDir} blocker={blocker} />
      {recentFor && (
        <Suspense fallback={null}>
          <RecentPromptsSheet sessionId={recentFor} onClose={closeRecent} onOpenPrompt={openRecentPrompts} onAllPrompts={openRecentPrompts} />
        </Suspense>
      )}
      <SessionSheets
        sessionId={sheetFor}
        sheet={sheet}
        onSheet={setSheet}
        onOpenInfo={sheetFor ? () => push(infoPath(sheetFor)) : undefined}
        onOpenTerminal={sheetFor ? () => openSessionTerminal(sheetFor) : undefined}
      />
      <Sheet open={groupSheet} onClose={closeGroupSheet} title="Group sessions by" detents={FIT} testId="group-by-sheet">
        <ListSection label="Group by" footer="Rooms follow your Mac’s order. Projects go A to Z until you drag them on this phone.">
          {GROUP_BY_OPTIONS.map((o) => (
            <ListRow
              key={o.value}
              title={o.label}
              value={groupBy === o.value ? 'Selected' : undefined}
              ariaLabel={`${o.label}${groupBy === o.value ? ', selected' : ''}`}
              onClick={() => {
                setGroupBy(o.value);
                setGroupSheet(false);
              }}
            />
          ))}
        </ListSection>
      </Sheet>
      <RoomGroupSheets menuRoomId={roomMenuId} onCloseMenu={closeRoomMenu} visibleRoomIds={visibleRoomIds} remote={!isHost} />
      <ManageRoomsSheet open={manageRooms} onClose={closeManageRooms} />
      {pickCentral && <VoiceCentralSheet open onClose={() => setPickCentral(false)} />}
    </Screen>
  );
}
