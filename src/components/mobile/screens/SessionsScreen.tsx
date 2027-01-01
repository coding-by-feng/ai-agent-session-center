/**
 * SessionsScreen — the Sessions tab's root (AASC-40, design §5.1).
 *
 *   Sessions               Agenda  Call  ⋯  ＋    the title at the left, as on the Mac
 *   [⌕ Search sessions              ] [✓✓ 3]    always there; also finds a session by its number; ✓✓ stops the rows flashing
 *   (● This Mac) (MacBook-Air)                   DeviceSwitcher, in the app
 *   Rooms (Zoe 1) +5  ·  Projects (web 3) +20    SessionTagRows: one line each
 *   (All 12) (Needs you 3) (Working 4)  ☰ View   ☰ switches Card and List; View has the rest
 *   CENTRAL · ACTIVE NOW · PINNED · rooms        the Mac's groups (Dec 29 2026: the Mac list's look and controls)
 *
 * Ended sessions stay in History. A row opens the session (Chat for Claude Code
 * and Codex, Terminal otherwise) and marks it read here; swipe it for Mark read,
 * Mute and More; hold it for rename, remark, room, fork, clone, restart
 * and kill (kill and restart confirm). Card or List, chosen in the View sheet (Dec 27 2026). Group by Room / Project use the desktop
 * strip's grouping and order; the list opens by Room when the Mac has rooms (as the
 * desktop strip does), else by Status, until this phone picks one. Grouped by room (AASC-55) the list is the
 * desktop's room strip on a phone: hold a room's ≡ to reorder rooms, hold a
 * session's ≡ (shown by View → Arrange sessions) to drag it into another room (tap it for "Move to room…"), tap a
 * room's name to fold it (this phone only), and its ⋯ moves it up or down,
 * renames, recolours, deletes it or kills its sessions (only those shared with
 * this phone). Grouped by project (Nov 4 2026) a project folds and drags the same
 * way, both on this phone only: the Mac keeps no project order. Pull down (or
 * Refresh in ⋯) re-asks the Mac.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@/types';
import { Button, Chip, EmptyState, MenuButton, Screen, useScreenSlot } from '../kit';
import type { ContextMenuItem, SwipeAction } from '../kit';
import { EllipsisIcon, SessionsTabIcon } from '../kit/kitIcons';
import { ViewIcon, LookIcon, AgendaIcon, CloneIcon, ComputersIcon, ForkIcon, KillIcon, MoreIcon, PinIcon, PhoneCallIcon, PlusIcon, RenameIcon, RestartIcon, SparkIcon, SpeakerIcon } from '../phoneIcons';
import { pinnedMoveOrder } from '@/lib/pinMove';
import { SearchIcon } from '../projectIcons';
import { ManageRoomsSheet, RoomIcon } from '../RoomSheets';
import VoiceCentralSheet from './VoiceCentralSheet';
import { RoomGroupSheets } from './RoomGroupParts';
import SessionGroupSection, { type ProjectFrames, type RoomGrouping } from './SessionGroupSection';
import SessionViewSheet from './SessionViewSheet';
import SessionTagRows from './SessionTagRows';
import { useCollapsedRooms } from './useCollapsedRooms';
import { useProjectOrder } from './useProjectOrder';
import { useSessionRoomDrag } from './useSessionRoomDrag';
import { useIsHostDevice } from '../views/hostAccess';
import ConnectionBanner from './ConnectionBanner';
import CliLoginBanner from './CliLoginBanner';
import CallMemoryBanner from './CallMemoryBanner';
import NewSessionSheet from './NewSessionSheet';
import SessionSheets, { type SessionSheetKind } from './info/SessionSheets';
import { forkBlocker, useSessionActions } from './info/useSessionActions';
import { nativeShellCallUrl } from '@/lib/platform';
import { runningCentralChoices, type VoiceCentralChoices } from '@/lib/voice/voiceCentrals';
import { sessionCallBlocker, sessionCallUrl } from '@/lib/voice/sessionCall';
import { nativeShellSwitchUrl } from '@/lib/chat/thisPhone';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useOpenScreen, useOpenTerminalScreen } from '../app/listPane';
import { useRoomStore } from '@/stores/roomStore';
import { roomsInListOrder } from '@/lib/roomOrder';
import { useMayStartCentral } from './CentralStartSheet';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import { useCentralSessionsShown } from '@/stores/centralFeatureStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { putDownToday } from '@/lib/recentPutDown';
import { isActiveNow } from '@/lib/activeNow';
import { pickFinished } from '@/lib/finishedRoom';
import { useAttentionStore } from '@/stores/attentionStore';
import { isAlerting } from '@/lib/alertNotify';
import { cardEffectOf, stillStopped } from '@/lib/cardEffect';
import { useAlertConfigSync } from '@/hooks/useAlertConfigSync';
import { useCardEffects } from '@/hooks/useCardEffects';
import { useFinishedCleared } from '@/hooks/useFinishedSeen';
import { useFlashingSessions } from '@/hooks/useFlashingSessions';
import StopFlashingButton from '@/components/session/StopFlashingButton';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useOpenSessionBeside } from './useOpenSessionBeside';
import CardRobot from '@/components/session/CardRobot';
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
  type SessionsFilter,
  type SessionsGroupBy,
} from '@/lib/chat/sessionsModel';
import styles from '@/styles/modules/mobile/Sessions.module.css';
import roomStyles from '@/styles/modules/mobile/SessionRooms.module.css';
import viewStyles from '@/styles/modules/mobile/SessionView.module.css';
import ConversationHits, { CONTENT_HITS_SHOWN } from './ConversationHits';
import { searchSessionContent } from '@/lib/sessionContentSearch';
import { useMoreToTheRight } from '@/hooks/useMoreToTheRight';
import { onShellComputers, readShellComputers } from '@/lib/chat/shellComputers';
import KeptSessionsList from './KeptSessionsList';
import { proceedNow } from '@/lib/chat/proceedNow';
import { saveSessionsCache } from '@/lib/phoneSessionsCache';
import { proceedShown } from '@/lib/sessionStatusStyle';
import { numberedSessions } from '@/lib/sessionSort';
import DeviceSwitcher from './DeviceSwitcher';
import { recapAction, recapStale, requestRecap } from '@/hooks/useSessionRecap';
import { typedPrompts } from '@/lib/promptPeek';
import { narrowSessions } from '@/lib/chat/sessionsFilter';
import { projectTagChips, railFilterNames, roomTagChips } from '@/lib/railTags';
import { usePhoneListViewStore } from '@/stores/phoneListViewStore';
import { useCalledSessions } from '@/hooks/useCalledSessions';

// The desktop's hover peek, from the row menu (Nov 27 2026): recent prompts and the AI Summary.
const RecentPromptsSheet = lazy(() => import('./RecentPromptsSheet'));

const GROUP_KEY = 'aasc.phoneSessionsGroup';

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

/** "Move up / down in Pinned" for a pinned row, leaving out a step past either end. */
function pinnedStepItems(
  sessions: Iterable<Session>,
  id: string,
  setPinnedOrder: (ids: readonly string[]) => void,
  rooms: Parameters<typeof pinnedMoveOrder>[3],
): ContextMenuItem[] {
  const list = [...sessions];
  return ([[-1, 'pin-up', 'Move up in Pinned'], [1, 'pin-down', 'Move down in Pinned']] as const).flatMap(([step, itemId, label]) => {
    const order = pinnedMoveOrder(list, id, step, rooms);
    return order ? [{ id: itemId, label, onSelect: () => setPinnedOrder(order) }] : [];
  });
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
  const [viewSheet, setViewSheet] = useState(false);
  const [query, setQuery] = useState('');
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
  /** Several Globals run: Call AASC asks which one (Dec 26 2026). */
  const [callChoices, setCallChoices] = useState<VoiceCentralChoices | null>(null);
  const isHost = useIsHostDevice();
  const isRoomWriter = useIsRoomWriter();
  const { collapsed: collapsedRooms, toggle: toggleRoom } = useCollapsedRooms(rooms);
  const centralCollapsed = useUiStore((s) => s.centralRoomCollapsed);
  const toggleCentral = useUiStore((s) => s.toggleCentralRoomCollapsed);
  const recentCollapsed = useUiStore((s) => s.recentRoomCollapsed);
  const toggleRecent = useUiStore((s) => s.toggleRecentRoomCollapsed);
  const finishedCollapsed = useUiStore((s) => s.finishedRoomCollapsed);
  const toggleFinished = useUiStore((s) => s.toggleFinishedRoomCollapsed);
  const pinnedCollapsed = useUiStore((s) => s.pinnedRoomCollapsed);
  const togglePinned = useUiStore((s) => s.togglePinnedRoomCollapsed);
  const recentOrder = useUiStore((s) => s.recentRoomOrder);
  const toggleRecentOrder = useUiStore((s) => s.toggleRecentRoomOrder);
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
  const keepCentral = useMayStartCentral();
  const pinnedFlat = useUiStore((s) => s.pinnedRoomFlat);
  // Put down (Nov 24 2026): this device's list, the desktop's rules (recentPutDown.ts); the clock brings them back at midnight.
  const putDownState = useRecentPutDownStore((st) => st.putDown);
  const putDownIds = useMemo(() => putDownToday(putDownState, now), [putDownState, now]);
  // The rooms and projects this phone shows (Dec 25 2026; chips on the list since Dec 29): everything below lists only these.
  const roomIds = useUiStore((s) => s.selectedRoomIds);
  const projectKeys = useUiStore((s) => s.selectedProjectKeys);
  const allLive = useMemo(() => [...sessions.values()].filter((s) => s.status !== 'ended' && !s.isFloating), [sessions]);
  const { sessions: listed, active: narrowed } = useMemo(
    () => narrowSessions(allLive, rooms, roomIds, projectKeys),
    [allLive, rooms, roomIds, projectKeys],
  );
  const recentPutDown = useMemo(
    () => putDownIds.flatMap((id) => {
      const s = listed.find((l) => l.sessionId === id);
      return s && isActiveNow(s) ? [s] : [];
    }),
    [putDownIds, listed],
  );
  const showAll = useCallback(() => {
    useUiStore.getState().clearRoomFilter();
    useUiStore.getState().clearProjectFilter();
  }, []);
  const narrowedTo = useMemo(
    () => (narrowed ? railFilterNames(roomTagChips(rooms, allLive, roomIds), projectTagChips(allLive, projectKeys)).join(', ') : ''),
    [narrowed, rooms, allLive, roomIds, projectKeys],
  );
  // The Mac's card numbers: a session's place among all of them, so only known when every one is shared with this phone.
  const numbers = useMemo(
    () => (hiddenCount === 0 ? new Map(numberedSessions(sessions.values()).map((s, i) => [s.sessionId, i + 1])) : undefined),
    [hiddenCount, sessions],
  );
  // Finished and not opened since, by the Mac's record (Jan 2 2027).
  const records = useAttentionStore((s) => s.records);
  const finishedIds = useMemo(() => pickFinished(allLive, records, null, now), [allLive, records, now]);
  const groups = useMemo(
    () => groupSessions({ sessions: listed, groupBy, filter, query, rooms, reads, now, showCentral, keepCentral, projectOrder, recentOrder, putDown: putDownIds, finishedIds, numbers, hideEmptyRooms: narrowed || !!query.trim() }),
    [numbers, listed, narrowed, groupBy, filter, query, rooms, reads, now, showCentral, keepCentral, projectOrder, recentOrder, putDownIds, finishedIds],
  );
  // What the live sessions said and did, for a search (the desktop's ⇧⌘F search, Oct 20 2026).
  const contentHits = useMemo(() => {
    if (!query.trim()) return [];
    return searchSessionContent(listed, query, CONTENT_HITS_SHOWN);
  }, [listed, query]);
  const found = useMemo(() => new Set(groups.flatMap((g) => g.sessions.map((s) => s.sessionId))).size, [groups]);
  const counts = useMemo(() => ({
    all: filterCount(listed, 'all'),
    'needs-you': filterCount(listed, 'needs-you'),
    working: filterCount(listed, 'working'),
  }), [listed]);

  // How the rows are drawn (Dec 25 2026): this phone's View choices, the calls it holds.
  const look = usePhoneListViewStore((s) => s.look);
  const setLook = usePhoneListViewStore((s) => s.setLook);
  const setArranging = usePhoneListViewStore((s) => s.setArranging);
  const arranging = usePhoneListViewStore((s) => s.arranging) && groupBy === 'room';
  const { isTop } = useScreenSlot();
  const called = useCalledSessions(isTop);

  const blocker = !connected ? 'Reconnecting to your Mac…' : null;
  const closeNew = useCallback(() => setNewOpen(false), []);
  const openNew = useCallback(() => { setNewDir(null); setNewOpen(true); }, []);
  const openNewHere = useCallback((dir: string) => { setNewDir(dir); setNewOpen(true); }, []);
  const closeViewSheet = useCallback(() => setViewSheet(false), []);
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
  // What each level does is the Mac's table, not this phone's defaults.
  useAlertConfigSync();
  // Dec 29 2026: a row shakes and its robot jumps out, as on the Mac (a phone paired to a Lite Mac too).
  const effectsOn = useCardEffectStore((s) => s.on);
  const stopped = useCardEffectStore((s) => s.stopped);
  const besideId = useOpenSessionBeside() || null;
  useCardEffects({ openId: besideId, enabled: true });
  // Every row that rings, folded or filtered out too (Dec 30 2026): what ✓✓ stops.
  const flashing = useFlashingSessions(allLive, {
    openId: besideId,
    finishedUnseen: useCallback((s: Session) => isUnreadFinish(s, reads) || finishedIds.includes(s.sessionId), [reads, finishedIds]),
  });
  // Seen on the Mac or another device: read here too.
  useFinishedCleared(null, useCallback((id: string) => {
    const seen = useSessionStore.getState().sessions.get(id);
    if (seen) markSessionRead(id, readStamp(seen));
  }, []));
  const rowProps = useCallback((s: Session, inRecent: boolean) => {
    const id = s.sessionId;
    // A finish stays news after the Mac lets the session go idle (5 min), as on the desktop's card.
    const unread = isUnreadFinish(s, reads) || finishedIds.includes(id);
    // Active now's copy swipes to Put down in Mute's place (Nov 24 2026): still three actions, and Mute stays in the menu.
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
      // Out of Active now until midnight; it stays in its room (the desktop's ACTIVE NOW put-down, Nov 24 2026).
      ...(inRecent ? [{ id: 'put-down', label: 'Put down for today', icon: <PutDownIcon size={20} />, onSelect: () => putDownSession(id) }] : []),
      // The desktop's PINNED frame and respawn (Nov 2 2026; AASC-50 had kept a phone from pinning).
      { id: 'pin', label: s.pinned ? 'Unpin' : 'Pin', icon: <PinIcon />, onSelect: () => void setPinned(s, !s.pinned) },
      // The desktop drags PINNED cards; the phone steps them (Nov 18 2026). Only where a step is possible.
      ...pinnedStepItems(sessions.values(), id, setPinnedOrder, pinnedFlat ? null : roomsInListOrder(rooms)),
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
    const alerting = !stillStopped(stopped.get(id), s) && isAlerting(s, { isCurrent: false, finishedUnseen: unread, glow: cardEffectOf(s, sessionAlertOf(s).outputs, effectsOn, false) !== 'off' });
    return { swipeActions, menuItems, alerting, calling: called.has(id), unread, number: numbers?.get(id) };
  }, [effectsOn, stopped, reads, finishedIds, called, numbers, rooms, pinnedFlat, markRead, setNotifications, setPinned, setPinnedOrder, sessions, openSheet, copy, putDownSession, peekItems]);

  const pull = usePullToRefresh<HTMLDivElement>(refreshOrSay);
  const pullHost = useRef<HTMLDivElement>(null);
  const { scrollerRef: pullScrollerRef } = pull;
  useEffect(() => {
    // The Screen's own scroller is the one the pull reads and writes (--pull).
    const scroller = pullHost.current?.parentElement as HTMLDivElement | null;
    pullScrollerRef.current = scroller;
    // Where a session's robot may stand (CardRobot).
    if (scroller) scroller.dataset.sessionList = 'phone';
  });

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
    finishedCollapsed,
    onToggleFinished: toggleFinished,
    recentPutDown,
    pinnedCollapsed,
    onTogglePinned: togglePinned,
    recentOrder,
    onToggleRecentOrder: toggleRecentOrder,
    onToggleRoom: toggleRoom,
    onRoomMenu: setRoomMenuId,
    onRoomGripDown: frameDrag.onPointerDown,
    liftedRoomId: frameDrag.draggingId,
    roomShifts: frameDrag.shifts,
    registerRoomEl: registerFrameEl,
    registerGroup: sessionDrag.registerGroup,
    arranging,
    gripFor: sessionDrag.gripFor,
    sessionDrag: sessionDrag.drag,
  } : undefined), [byRoom, arranging, collapsedRooms, centralCollapsed, toggleCentral, recentCollapsed, toggleRecent, finishedCollapsed, toggleFinished, recentPutDown, pinnedCollapsed, togglePinned, recentOrder, toggleRecentOrder, toggleRoom, frameDrag.onPointerDown, frameDrag.draggingId, frameDrag.shifts,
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
  const startCall = useCallback(() => { if (callUrl) window.location.assign(callUrl); }, [callUrl]);
  // With one Global running, or none, or a Mac that can't say, it calls at once and the call page says what is wrong.
  const callAasc = useCallback(async () => {
    const several = await runningCentralChoices();
    if (several) setCallChoices(several);
    else startCall();
  }, [startCall]);

  const clearSearch = useCallback(() => {
    setQuery('');
    searchRef.current?.focus();
  }, []);

  // What a tap less often needs, behind one ⋯ (Nov 24 2026). Rooms: grouped by room once the Mac answered (rooms stay
  // manageable with no session shared here).
  const folded: ContextMenuItem[] = [
    // Dec 19 2026 (plan D15): which Global session answers Call AASC.
    ...(callUrl ? [{ id: 'call-who', label: 'Who answers calls', icon: <PhoneCallIcon />, onSelect: () => setPickCentral(true) }] : []),
    // Dec 9 2026: with the devices row on the page, managing them (settings, unpair, pair) is here.
    ...(computers && manageUrl ? [{ id: 'computers', label: 'Manage computers', icon: <ComputersIcon />, onSelect: () => window.location.assign(manageUrl) }] : []),
    ...(snapshotReceived && byRoom ? [{ id: 'rooms', label: 'New or manage rooms', icon: <RoomIcon />, onSelect: () => setManageRooms(true) }] : []),
    // The pull's other way (it was beside the search box until Dec 29 2026).
    { id: 'refresh', label: 'Refresh', icon: <RestartIcon />, onSelect: () => void pull.refresh() },
  ];

  const actions = (
    <>
      <button type="button" className={`${styles.navAction} ${styles.navActionBadged}`} onClick={() => push(morePath('agenda'))} aria-label={agendaButtonLabel(openTasks)}>
        <AgendaIcon />
        {openTasks > 0 && <span className={styles.navActionCount} aria-hidden="true">{openTaskBadge(openTasks)}</span>}
      </button>
      {/* In the app only (callUrl): the page that may use the microphone is the app's. */}
      {callUrl && (
        <button type="button" className={styles.navAction} onClick={() => void callAasc()} aria-label="Call AASC">
          <PhoneCallIcon />
        </button>
      )}
      <MenuButton
        className={styles.navAction}
        label="More actions"
        menuLabel="Session actions"
        items={folded}
        icon={<MoreIcon />}
      />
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
  } else if (allLive.length === 0) {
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
        title={query ? `Nothing matches “${query}”` : counts.all === 0 ? 'Nothing in the rooms and projects shown' : filter === 'needs-you' ? 'Nothing needs you' : 'Nothing is working right now'}
        message={query ? 'Search looks at names, numbers, projects and remarks, and at what each session said and did.' : undefined}
        action={<Button onClick={() => { setQuery(''); setFilter('all'); showAll(); }}>{narrowed ? 'Show all' : 'Show all sessions'}</Button>}
      />
    );
  } else {
    body = groups.map((g) => {
      const foldable = g.section === 'idle' && g.sessions.length > IDLE_FOLD_AT && !query;
      return (
      <SessionGroupSection
        key={g.key}
        group={g}
        foldable={foldable}
        groupBy={groupBy}
        now={now}
        folded={foldable && !idleOpen}
        onToggleFold={() => setIdleOpen((v) => !v)}
        rowProps={rowProps}
        onOpen={open}
        searching={!!query.trim()}
        rooms={roomGrouping}
        projects={projectFrames}
        look={look}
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
    <Screen title="Sessions" banner={<><ConnectionBanner /><CliLoginBanner />{callUrl && <CallMemoryBanner />}</>} actions={actions} leading={computers ? undefined : <ComputerButton />} titleAtStart testId="phone-sessions">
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
        {snapshotReceived && allLive.length > 0 && (
          <div className={styles.searchRow}>
            <div className={styles.searchField} data-typed={query ? '' : undefined}>
              <span className={styles.searchIcon} aria-hidden="true"><SearchIcon width={18} height={18} /></span>
              <input
                ref={searchRef}
                type="search"
                className={styles.search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search sessions"
                aria-label="Search sessions"
                enterKeyHint="search"
              />
              {query.trim() && <span className={styles.searchFound} role="status">{found} found</span>}
              {query && (
                <button type="button" className={styles.searchClose} onClick={clearSearch} aria-label="Clear search">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M3.5 3.5l9 9m0-9l-9 9" />
                  </svg>
                </button>
              )}
            </div>
            <StopFlashingButton flashing={flashing} onSeen={markRead} className={styles.stopFlashing} />
          </div>
        )}
        {computers && <DeviceSwitcher computers={computers} />}
        {snapshotReceived && allLive.length > 0 && <SessionTagRows sessions={allLive} projectOrder={projectOrder} />}
        {snapshotReceived && allLive.length > 0 && (
          <div className={styles.chipsBar}>
            <div ref={chipsRef} className={styles.chips} data-more={moreChips ? '' : undefined} role="group" aria-label="Show">
              {SESSIONS_FILTERS.map((f) => (
                <Chip key={f.value} label={f.label} count={counts[f.value]} selected={filter === f.value} onClick={() => setFilter(f.value)} />
              ))}
            </div>
            {/* Outside the scrolling filters (Oct 20 2026), so a narrow phone never cuts them off. */}
            <button
              type="button"
              className={`${styles.navAction} ${styles.lookButton}`}
              onClick={() => setLook(look === 'card' ? 'list' : 'card')}
              aria-label={look === 'card' ? 'Show as a list' : 'Show as cards'}
            >
              <LookIcon look={look === 'card' ? 'list' : 'card'} width={20} height={20} />
            </button>
            <Chip
              label="View"
              icon={<ViewIcon width={14} height={14} />}
              ariaLabel={`View: ${GROUP_BY_OPTIONS.find((o) => o.value === groupBy)?.chip.toLowerCase()}`}
              onClick={() => setViewSheet(true)}
            />
          </div>
        )}
        {snapshotReceived && arranging && (
          <div className={viewStyles.line} role="status">
            <p className={viewStyles.lineText}>Hold a session’s ≡ and drag it to a room</p>
            <button type="button" className={viewStyles.lineAction} onClick={() => setArranging(false)}>Done</button>
          </div>
        )}
        {snapshotReceived && narrowed && allLive.length > 0 && (
          <div className={viewStyles.line} role="status">
            <p className={viewStyles.lineText}>Showing {narrowedTo} only</p>
            <button type="button" className={viewStyles.lineAction} onClick={showAll}>Show all</button>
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
      <CardRobot onOpen={openHit} />
      <SessionViewSheet open={viewSheet} onClose={closeViewSheet} groupBy={groupBy} onGroupBy={setGroupBy} />
      <RoomGroupSheets menuRoomId={roomMenuId} onCloseMenu={closeRoomMenu} visibleRoomIds={visibleRoomIds} remote={!isHost} />
      <ManageRoomsSheet open={manageRooms} onClose={closeManageRooms} />
      {pickCentral && <VoiceCentralSheet open onClose={() => setPickCentral(false)} />}
      {callChoices && <VoiceCentralSheet open onClose={() => setCallChoices(null)} call={{ choices: callChoices, start: startCall }} />}
    </Screen>
  );
}
