import HostedConnectionMenu from '@/components/hosted/HostedConnectionMenu';
/**
 * SessionSwitcher — bar at the top of the DetailPanel.
 * Top row: current session name + status badge + duration + display toggle + minimize button
 *          + the new-session / recent-directories icons (the app's only launchers while a session exists).
 * Below: always-visible horizontal tab strip showing all other active sessions
 *        as mini robot cards (icon + title + project name + label).
 */
import { useMemo, useCallback, useState, useRef, useEffect, useId } from 'react';
import type { Room, Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore, type SessionSortMode } from '@/stores/uiStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { ancestorsOf, roomPathOf, subtreeSessionIds } from '@/lib/roomTree';
import SessionChipRow from './SessionChipRow';
import { centralsAllQuiet, splitQuiet } from '@/lib/centralChips';
import { roomColor } from '@/lib/roomColor';
import { roomsInListOrder } from '@/lib/roomOrder';
import { foldGroups, groupByRoom, groupIdsOf, groupedOrder, mergeGroupOrder, type FrameCardGroup } from '@/lib/builtinFrameGroups';
import { useT } from '@/stores/languageStore';
import { useLabelStore } from '@/stores/labelStore';
import { useQueueStore } from '@/stores/queueStore';
import { useRoomDragReorder } from '@/hooks/useRoomDragReorder';
import { startSessionDrag, useSessionRoomDrop } from '@/hooks/useSessionRoomDrop';
import { mergeProjectOrder } from '@/lib/projectGroups';
import type { RoomDragRect } from '@/lib/roomDragReorder';
import { RECENT_EXPANDED_LIMIT, RECENT_LIMIT, type RecentOrder } from '@/lib/recentSessions';
import { SESSION_SEARCH_FOCUS_EVENT, stripSessionOrder } from '@/lib/sessionStrip';
import SearchInput from '@/components/ui/SearchInput';
import { useCompletionAttention, useSessionStrip } from '@/hooks/useSessionStrip';
import { LabelChip } from './LabelPicker';
import BuiltinSeats from './BuiltinSeats';
import EmptySubRoomRow from './EmptySubRoomRow';
import CentralBadge from './CentralBadge';
import WorkerBadge from './WorkerBadge';
import HandsOffToggle from './HandsOffToggle';
import PlanUsageChip from './PlanUsageChip';
import DiskChip from './DiskChip';
import { IS_LITE } from '@/lib/edition';
import SessionRuntimeChip from './SessionRuntimeChip';
import { resolveRuntimeDisplay } from '@/lib/sessionRuntime';
import ProjectFrameHeader from './ProjectFrameHeader';
import RailAttentionBell from './RailAttentionBell';
import RailCallsButton from '@/components/voice/RailCallsButton';
import RailCallsFrame from '@/components/voice/RailCallsFrame';
import SessionCallMark from '@/components/voice/SessionCallMark';
import { useCardCallDescription } from '@/hooks/useCardCallDescription';
import SessionViewMenu from './SessionViewMenu';
import RecentLimitToggle from './RecentLimitToggle';
import RecentOrderToggle from './RecentOrderToggle';
import FrameRoomViewToggle from './FrameRoomViewToggle';
import RecentPutDownMenu from './RecentPutDownMenu';
import RoomAlertToggle from './RoomAlertToggle';
import RoomAlertLevelPicker from './RoomAlertLevelPicker';
import { isAlerting } from '@/lib/alertNotify';
import { useSessionAlert } from '@/lib/sessionAlertLevel';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import NewButton from './NewButton';
import BuiltinFrame from './BuiltinFrame';
import { FrameCollapseIcon, PutDownIcon } from './SessionFrameIcons';
import AgendaPanelButton from './AgendaPanelButton';
import IconButton from '@/components/ui/IconButton';
import {
  CollapseRailIcon,
  EditIcon,
  ExpandRailIcon,
  MinimizeIcon,
  MoveRoomDownIcon,
  MoveRoomUpIcon,
  PinIcon,
  QueueBadgeIcon,
  RoomDragHandleIcon,
  SkullIcon,
} from '@/components/ui/icons';
import { KILL_MODAL_ID } from './KillConfirmModal';
import { useShortcutStore } from '@/stores/shortcutStore';
import { keyComboToGlyphs, keyComboToString } from '@/lib/shortcutKeys';
import chipStyles from '@/styles/modules/Chip.module.css';
import Tooltip from '@/components/ui/Tooltip';
import ProjectPathLine from './ProjectPathLine';
import SessionPromptPeek from './SessionPromptPeek';
import { PEEK_HOVER_DELAY_MS } from '@/lib/promptPeek';
import { tooltips } from '@/lib/tooltips';
import { ASLEEP, BACKGROUND, LIMIT, PROCEED, STATUS_COLORS, STATUS_LEGEND, busyMark, isUsageLimited, limitLabel, proceedShown, statusColor, statusLabel as statusWords, statusOrCompacting } from '@/lib/sessionStatusStyle';
import { detectAgentKind } from '@/lib/cliDetect';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import StatusGlyph from './StatusGlyph';
import StatusBadge from './StatusBadge';
import { isPopoutWindow } from '@/lib/windowRole';
import RemoteComputerFrames from './RemoteComputerFrames';
import ComputerScopeRow from './ComputerScopeRow';
import RailTagCloud from './RailTagCloud';
import { projectTagChips, railFilterNames, roomTagChips } from '@/lib/railTags';
import RemoteBuiltinCards, { RemoteBuiltinCard } from './RemoteBuiltinCards';
import { frameSwitchItems, orderSwitchItems, switchItemKey } from '@/lib/sessionSwitchItems';
import { useRemoteStripData } from '@/hooks/useRemoteStripData';
import { useComputerFilterStore } from '@/stores/remoteChecksStore';
import { buildRemoteFrames, resolveComputerFilter, showsLocal } from '@/lib/remoteStrip';
import styles from '@/styles/modules/DetailPanel.module.css';

const RECENT_FRAME_KEY = 'builtin:recent';
/** Where a built-in frame's cards are listed again: their room, or in the Projects view their project. */
const alsoListedIn = (mode: SessionSortMode) => `Each is also listed in its own ${mode === 'project' ? 'project' : 'room'}.`;
const recentFrameTitle = (mode: SessionSortMode, expanded: boolean, order: RecentOrder = 'active') =>
  `Recent: the ${expanded ? RECENT_EXPANDED_LIMIT : RECENT_LIMIT} most recently active sessions${order === 'created' ? ', newest created first' : ''}. ${alsoListedIn(mode)}`;
const PINNED_FRAME_KEY = 'builtin:pinned';
const pinnedFrameTitle = (mode: SessionSortMode) => `Pinned: every pinned session. Drag a card to reorder. ${alsoListedIn(mode)}`;
const CENTRAL_FRAME_KEY = 'builtin:central';
const CENTRAL_FRAME_TITLE = 'Central: every central session (it reaches other sessions over MCP). Each is also listed in its own room.';

/** Detect CLI tool from session command */
function getCliBadge(session: Session): string | null {
  const cmd = (session.sshCommand || session.sshConfig?.command || '').toLowerCase();
  if (cmd.startsWith('claude') || cmd.includes('/claude')) return 'CLAUDE';
  if (cmd.startsWith('codex') || cmd.includes('/codex')) return 'CODEX';
  if (cmd.startsWith('aider') || cmd.includes('/aider')) return 'AIDER';
  if (session.backendType) {
    const bt = session.backendType.toLowerCase();
    if (bt.includes('claude')) return 'CLAUDE';
    if (bt.includes('codex')) return 'CODEX';
    if (bt.includes('aider')) return 'AIDER';
  }
  return null;
}

interface Props {
  currentSession: Session;
  sessions: Map<string, Session>;
  onSwitch: (sessionId: string) => void;
  statusLabel?: string;
  duration?: string;
  isDisconnected?: boolean;
  onClose?: () => void;
  controls?: React.ReactNode;
  model?: string;
}

export default function SessionSwitcher({
  currentSession, sessions, onSwitch,
  statusLabel, duration, isDisconnected,
  onClose,
  controls, model,
}: Props) {
  // Sessions that finished work (transitioned to "waiting") but haven't been viewed
  const t = useT();
  const [attentionIds, acknowledgeAttention] = useCompletionAttention(sessions, currentSession.sessionId);

  const handleSwitch = useCallback((id: string) => {
    // The current session is listed too. Re-selecting it would record it as
    // its own "previous session" (selectSession stores the outgoing id), which
    // silently breaks the switch-to-previous shortcut — so it is a no-op.
    if (id === currentSession.sessionId) {
      // …but it does leave another computer's session shown in its place (selectSession would have).
      useRemoteViewStore.getState().clear();
      return;
    }
    acknowledgeAttention(id);
    onSwitch(id);
  }, [onSwitch, currentSession.sessionId, acknowledgeAttention]);
  const cardDisplayMode = useUiStore((s) => s.cardDisplayMode);
  const setCardDisplayMode = useUiStore((s) => s.setCardDisplayMode);
  const navPosition = useUiStore((s) => s.navPosition);
  const toggleNavPosition = useUiStore((s) => s.toggleNavPosition);
  const maximized = useUiStore((s) => s.maximized);
  const toggleMaximized = useUiStore((s) => s.toggleMaximized);
  const navRailCollapsed = useUiStore((s) => s.navRailCollapsed);
  const toggleNavRailCollapsed = useUiStore((s) => s.toggleNavRailCollapsed);
  const sessionSortMode = useUiStore((s) => s.sessionSortMode);
  const setSessionSortMode = useUiStore((s) => s.setSessionSortMode);
  const collapsedProjects = useUiStore((s) => s.collapsedProjects);
  const toggleProjectCollapsed = useUiStore((s) => s.toggleProjectCollapsed);
  const recentRoomCollapsed = useUiStore((s) => s.recentRoomCollapsed);
  const toggleRecentRoomCollapsed = useUiStore((s) => s.toggleRecentRoomCollapsed);
  const recentRoomExpanded = useUiStore((s) => s.recentRoomExpanded);
  const recentRoomOrder = useUiStore((s) => s.recentRoomOrder);
  const pinnedRoomCollapsed = useUiStore((s) => s.pinnedRoomCollapsed);
  // Dec 22 2026: each frame's header icon can show its cards as one flat list instead (no room rows).
  const pinnedRoomFlat = useUiStore((s) => s.pinnedRoomFlat);
  const recentRoomFlat = useUiStore((s) => s.recentRoomFlat);
  const togglePinnedRoomCollapsed = useUiStore((s) => s.togglePinnedRoomCollapsed);
  const centralRoomCollapsed = useUiStore((s) => s.centralRoomCollapsed);
  const toggleCentralRoomCollapsed = useUiStore((s) => s.toggleCentralRoomCollapsed);
  const openRoomKill = useUiStore((s) => s.openRoomKill);
  // Vertical rail only when docked-left AND not maximized
  // (maximizing always collapses the nav to the slim top bar).
  const isVertical = navPosition === 'left' && !maximized;
  // Folded-to-a-sliver state only applies to the left rail.
  const isRailCollapsed = isVertical && navRailCollapsed;
  const toggleRoomCollapse = useRoomStore((s) => s.toggleCollapse);
  const frameGroupFolds = useUiStore((s) => s.frameGroupFolds);
  const toggleFrameGroupFold = useUiStore((s) => s.toggleFrameGroupFold);
  const allRooms = useRoomStore((s) => s.rooms);
  const setRoomListOrder = useRoomStore((s) => s.setListOrder);

  const selectedRoomIds = useUiStore((s) => s.selectedRoomIds);
  const toggleRoomFilter = useUiStore((s) => s.toggleRoomFilter);
  const clearRoomFilter = useUiStore((s) => s.clearRoomFilter);
  // The rail tag cloud's project filter (Dec 24 2026); Full only, as the cloud is.
  const selectedProjectKeys = useUiStore((s) => s.selectedProjectKeys);
  const projectFilterCount = IS_LITE ? 0 : selectedProjectKeys.size;
  // The room filter, the view switch, the status legend, density, dock and
  // maximize live in one labelled View menu (SessionViewMenu, AASC-11).

  // The list itself (numbers, room filter, RECENT, the view's frames) is
  // useSessionStrip.
  // The search box above the list (Nov 9 2026): narrows the cards as you type.
  const [stripQuery, setStripQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const {
    sortedSessions,
    sessionIndexMap,
    currentIndex,
    activeSessionIds,
    availableRooms,
    filteredSessions,
    matchedSessions,
    searching,
    items: localItems,
    recentHasMore: localHasMore,
    recentPutDown,
  } = useSessionStrip(sessions, currentSession.sessionId, stripQuery);

  // Other computers' shared sessions, after this computer's frames (Nov 29 2026). Full only, main window only, and
  // asked only while the list is on screen.
  const remote = useRemoteStripData(!IS_LITE && !maximized && !isPopoutWindow());
  const storedComputerFilter = useComputerFilterStore((s) => s.filter);
  const setComputerFilter = useComputerFilterStore((s) => s.setFilter);
  const remoteComputers = useMemo(() => remote.computers.filter((c) => c.status === 'active'), [remote.computers]);
  const computerFilter = resolveComputerFilter(storedComputerFilter, remoteComputers.map((c) => c.id));
  const remoteFrames = useMemo(
    () => buildRemoteFrames(remoteComputers, remote.checks, computerFilter, stripQuery),
    [remoteComputers, remote.checks, computerFilter, stripQuery],
  );
  const showLocalSessions = showsLocal(computerFilter);

  // In the default activity order a computer is part of the row, not a separate group.
  // Keep the explicit Created view: a remote summary has no creation timestamp.
  const mixedRecent = useMemo(() => {
    if (computerFilter !== 'all' || searching || recentRoomOrder !== 'active') return null;
    const peers = frameSwitchItems(remoteFrames).filter(({ session }) =>
      session.status !== 'ended' && (session.lastActivityAt || ['working', 'prompting', 'input', 'approval'].includes(session.status)));
    if (!peers.length) return null;
    const local = localItems.find((item) => item.type === 'recent')?.sessions ?? [];
    return orderSwitchItems([...local.map((session) => ({ kind: 'local' as const, session })), ...peers], Number.MAX_SAFE_INTEGER);
  }, [computerFilter, searching, recentRoomOrder, remoteFrames, localItems]);
  const recentHasMore = localHasMore || (mixedRecent?.length ?? 0) > RECENT_LIMIT;
  const tabRenderItems = useMemo(() => {
    if (!mixedRecent || localItems.some((item) => item.type === 'recent')) return localItems;
    const items = [...localItems];
    const pos = items.findIndex((item) => item.type !== 'pinned' && item.type !== 'central');
    items.splice(pos < 0 ? items.length : pos, 0, { type: 'recent', sessions: [] });
    return items;
  }, [localItems, mixedRecent]);

  // The `searchSessions` shortcut (`/`): bring the list back if it is folded or
  // hidden behind a maximized panel, then focus the box once it is drawn.
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  useEffect(() => {
    const onFocusSearch = () => {
      const ui = useUiStore.getState();
      if (ui.maximized) ui.toggleMaximized();
      if (ui.navPosition === 'left' && ui.navRailCollapsed) ui.toggleNavRailCollapsed();
      setSearchFocusRequest((n) => n + 1);
    };
    document.addEventListener(SESSION_SEARCH_FOCUS_EVENT, onFocusSearch);
    return () => document.removeEventListener(SESSION_SEARCH_FOCUS_EVENT, onFocusSearch);
  }, []);
  useEffect(() => {
    if (searchFocusRequest === 0) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [searchFocusRequest]);

  // How to get back here from the keyboard: the user's own binding for "Switch to
  // session N" (1–9), else "Go to session by number". A string, so the selector is stable.
  const jumpHint = useShortcutStore((st) => {
    const id = currentIndex >= 1 && currentIndex <= 9 ? `switchSession${currentIndex}` : 'jumpToSession';
    const combo = st.bindings.find((b) => b.actionId === id)?.combo ?? null;
    if (!combo) return 'The number its card carries in the list';
    return currentIndex <= 9
      ? `${keyComboToString(combo)} switches here`
      : `${keyComboToString(combo)}, then ${currentIndex}, switches here`;
  });

  // ---- Room reorder (drag + ▲/▼) — writes ONLY listOrder, never roomIndex ----
  // Scoped to rooms that actually render a frame right now (a room with no
  // sessions passing the active filter has nothing to grab or drop onto) —
  // "adjacent" must mean visually adjacent, not adjacent in the full rooms
  // array, or a click on ▼ could jump over an invisible room with no
  // observable effect.
  const visibleRoomIds = useMemo(
    // Sub-room frames follow their parent (Dec 14 2026): they take no part in room reordering.
    () => tabRenderItems.filter((i) => i.type === 'room' && !i.sub).map((i) => (i.type === 'room' ? i.room.id : '')),
    [tabRenderItems],
  );

  const roomElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const registerRoomEl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) roomElsRef.current.set(id, el);
    else roomElsRef.current.delete(id);
  }, []);
  const getRoomDragRects = useCallback((): RoomDragRect[] => {
    const out: RoomDragRect[] = [];
    for (const id of visibleRoomIds) {
      const el = roomElsRef.current.get(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      out.push({ id, top: r.top, bottom: r.bottom });
    }
    return out;
  }, [visibleRoomIds]);

  /** Stamp a dense 0..N-1 listOrder across every visible room in `nextIds`'
   *  order. Re-normalizing on every commit (not just patching the two that
   *  moved) means a room's listOrder never depends on a borrowed roomIndex or
   *  MAX_SAFE_INTEGER value from before its first-ever reorder. */
  const commitRoomOrder = useCallback((nextIds: string[]) => {
    nextIds.forEach((id, i) => setRoomListOrder(id, i));
  }, [setRoomListOrder]);

  // The frame the hook writes the carry offset onto and settles on drop.
  const getRoomEl = useCallback((id: string) => roomElsRef.current.get(id), []);

  // A card dragged onto a room's frame or an empty sub-room's row moves there (Dec 15 2026).
  const sessionDrop = useSessionRoomDrop();
  const roomDrag = useRoomDragReorder(visibleRoomIds, getRoomDragRects, commitRoomOrder, getRoomEl);

  // ---- Drag to reorder the PINNED frame (Nov 18 2026) ----
  // The whole card is the handle (card mode: a click that never travels is still a click). Rail
  // only, like rooms: the drop maths compares Y. Not while a search or a room filter hides some
  // pinned cards, or the order sent would skip them.
  const pinnedIdsKey = useMemo(() => {
    const frame = tabRenderItems.find((i) => i.type === 'pinned');
    return frame && frame.type === 'pinned' ? frame.sessions.map((s) => s.sessionId).join('\n') : '';
  }, [tabRenderItems]);
  const pinnedIds = useMemo(() => (pinnedIdsKey ? pinnedIdsKey.split('\n') : []), [pinnedIdsKey]);
  // Dec 19 2026: in the rail PINNED and RECENT show their cards under their room (builtinFrameGroups.ts).
  const roomsListed = useMemo(() => roomsInListOrder(allRooms), [allRooms]);
  const pinnedGroups = useMemo(() => {
    // Flat: no groups, so cards name their room and a drag reorders the whole list.
    if (!isVertical || pinnedRoomFlat) return null;
    const frame = tabRenderItems.find((i) => i.type === 'pinned');
    return frame && frame.type === 'pinned' ? groupByRoom(frame.sessions, roomsListed, 'rooms') : null;
  }, [isVertical, pinnedRoomFlat, tabRenderItems, roomsListed]);
  // A drag moves a card within its own group only: the hook sees just that group's cards (set on press).
  const [pinnedDragGroup, setPinnedDragGroup] = useState<string[] | null>(null);
  const pinnedDragIds = useMemo(
    () => (pinnedGroups && pinnedDragGroup ? pinnedDragGroup : pinnedIds),
    [pinnedGroups, pinnedDragGroup, pinnedIds],
  );
  const pinnedDragOn = isVertical && !searching && selectedRoomIds.size === 0 && pinnedIds.length > 1;
  const pinnedElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const registerPinnedEl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) pinnedElsRef.current.set(id, el);
    else pinnedElsRef.current.delete(id);
  }, []);
  const getPinnedRects = useCallback((): RoomDragRect[] => pinnedDragIds.flatMap((id) => {
    const el = pinnedElsRef.current.get(id);
    if (!el) return [];
    const r = el.getBoundingClientRect();
    return [{ id, top: r.top, bottom: r.bottom }];
  }), [pinnedDragIds]);
  const commitPinnedOrder = useCallback((ids: string[]) => {
    // Grouped: `ids` is one group's new order; every other pinned card keeps its place.
    const all = pinnedGroups && pinnedDragGroup ? mergeGroupOrder(groupedOrder(pinnedGroups), pinnedDragGroup, ids) : ids;
    useSessionStore.getState().setPinnedOrder(all);
  }, [pinnedGroups, pinnedDragGroup]);
  const getPinnedEl = useCallback((id: string) => pinnedElsRef.current.get(id), []);
  const pinnedDrag = useRoomDragReorder(pinnedDragIds, getPinnedRects, commitPinnedOrder, getPinnedEl);

  // ---- Drag / ▲▼ to reorder PROJECT frames (Dec 3 2026) ----
  // The room gesture and carry preview, on the project frames. The order is this device's
  // (uiStore `projectOrder`); a move saves every shown frame's key, keeping hidden ones' slots.
  const projectOrder = useUiStore((s) => s.projectOrder);
  const setProjectOrder = useUiStore((s) => s.setProjectOrder);
  const visibleProjectKeys = useMemo(
    () => tabRenderItems.flatMap((i) => (i.type === 'project' ? [i.group.key] : [])),
    [tabRenderItems],
  );
  const projectElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const registerProjectEl = useCallback((key: string, el: HTMLElement | null) => {
    if (el) projectElsRef.current.set(key, el);
    else projectElsRef.current.delete(key);
  }, []);
  const getProjectRects = useCallback((): RoomDragRect[] => visibleProjectKeys.flatMap((id) => {
    const el = projectElsRef.current.get(id);
    if (!el) return [];
    const r = el.getBoundingClientRect();
    return [{ id, top: r.top, bottom: r.bottom }];
  }), [visibleProjectKeys]);
  const commitProjectOrder = useCallback((keys: string[]) => {
    setProjectOrder(mergeProjectOrder(keys, projectOrder));
  }, [setProjectOrder, projectOrder]);
  const getProjectEl = useCallback((key: string) => projectElsRef.current.get(key), []);
  const projectDrag = useRoomDragReorder(visibleProjectKeys, getProjectRects, commitProjectOrder, getProjectEl);
  const moveProject = useCallback((key: string, direction: -1 | 1) => {
    const idx = visibleProjectKeys.indexOf(key);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= visibleProjectKeys.length) return;
    const next = [...visibleProjectKeys];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    commitProjectOrder(next);
  }, [visibleProjectKeys, commitProjectOrder]);

  const moveRoom = useCallback((roomId: string, direction: -1 | 1) => {
    const idx = visibleRoomIds.indexOf(roomId);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= visibleRoomIds.length) return;
    const next = [...visibleRoomIds];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    commitRoomOrder(next);
  }, [visibleRoomIds, commitRoomOrder]);

  const toggleRoom = useCallback((roomId: string) => {
    toggleRoomFilter(roomId);
  }, [toggleRoomFilter]);

  const primaryName = currentSession.title || currentSession.projectName || '(untitled)';
  const secondaryName = currentSession.title && currentSession.projectName && currentSession.title !== currentSession.projectName
    ? currentSession.projectName
    : null;
  const hasRuntimeChip = resolveRuntimeDisplay(currentSession) !== null;
  const isCompact = cardDisplayMode !== 'detailed';
  // Chips mode (Dec 23 2026), left rail only: a frame's quiet sessions sit after its cards as one row of chips.
  const queues = useQueueStore((s) => s.queues);
  const queuedIds = useMemo(
    () => new Set([...queues].flatMap(([id, items]) => (items.length > 0 ? [id] : []))),
    [queues],
  );
  const chipsOn = isVertical && cardDisplayMode === 'chips';
  const withChips = (list: Session[], cards: (list: Session[]) => React.ReactNode, testId = 'session-chip-row') => {
    if (!chipsOn) return cards(list);
    const split = splitQuiet(list, { currentId: currentSession.sessionId, attentionIds, queuedIds });
    return (
      <>
        {split.cards.length > 0 && cards(split.cards)}
        {split.chips.length > 0 && <SessionChipRow sessions={split.chips} onSwitch={handleSwitch} actions testId={testId} />}
      </>
    );
  };

  // The built-in frames (CENTRAL, PINNED, RECENT) list second copies of cards that are
  // also in their own rooms (see BuiltinFrame).
  // RECENT's copies also carry Put down (Nov 23 2026, recentPutDown.ts): out of RECENT for the rest of today.
  // Dec 16 2026: a built-in frame's copy (RECENT, PINNED) says which room, and parent room, the session sits in.
  // Under a room group (Dec 19 2026) the card leaves the path out: the group row says it.
  const copyCards = (list: Session[], { putDown = false, canDrag = true, showPath = true } = {}) =>
    list.map((s) => (
      <SessionTabCard
        key={s.sessionId}
        session={s}
        isCurrent={s.sessionId === currentSession.sessionId}
        roomPath={showPath ? shownRoomPath(roomPathOf(allRooms, s.sessionId)) : null}
        isCopy
        canPutDown={putDown}
        canDrag={canDrag}
        onSwitch={handleSwitch}
        isCompact={isCompact}
        index={sessionIndexMap.get(s.sessionId) ?? 0}
        needsAttention={s.sessionId !== currentSession.sessionId && attentionIds.has(s.sessionId)}
      />
    ));

  // PINNED's cards, each in a slot the drag lifts and slides (the carry preview, as for rooms).
  const pinnedCards = (list: Session[]) =>
    list.map((s) => {
      const shift = pinnedDrag.shifts.get(s.sessionId);
      return (
        <div
          key={s.sessionId}
          ref={(el) => registerPinnedEl(s.sessionId, el)}
          data-pinned-slot={s.sessionId}
          className={`${styles.pinnedCardSlot}${pinnedDrag.draggingId === s.sessionId ? ` ${styles.pinnedCardDragging}` : ''}`}
          style={shift ? ({ '--pin-shift': `${shift}px` } as React.CSSProperties) : undefined}
          onPointerDown={pinnedDragOn ? (e) => {
            if (pinnedGroups) setPinnedDragGroup(groupIdsOf(pinnedGroups, s.sessionId));
            pinnedDrag.onPointerDown(e, s.sessionId, { card: true });
          } : undefined}
        >
          {/* A native drag would cancel the pointer drag that reorders these. */}
          {copyCards([s], { canDrag: !pinnedDragOn, showPath: !pinnedGroups })}
        </div>
      );
    });

  /** A built-in frame's cards under their room rows (Dec 19 2026, left rail only). */
  // Each room / sub-room row folds (Dec 19 2026), per frame, apart from the room's own frame. A search opens them all.
  const roomGroupRows = (frame: string, groups: FrameCardGroup<Session, Room>[], cards: (list: Session[]) => React.ReactNode) =>
    foldGroups(groups, (key) => !searching && frameGroupFolds.has(`${frame.toLowerCase()}:${key}`)).map((g) => (
      <div
        key={g.key}
        className={styles.frameRoomGroup}
        style={{ '--room-depth': g.depth, ...(g.color ? { '--room-color': g.color } : {}) } as React.CSSProperties}
        role="group"
        aria-label={`${frame}: ${g.label}`}
      >
        <button
          type="button"
          className={styles.frameRoomLabel}
          title={g.folded ? `Show ${g.label}` : `Fold ${g.label}`}
          aria-expanded={!g.folded}
          onClick={() => toggleFrameGroupFold(`${frame.toLowerCase()}:${g.key}`)}
        >
          <FrameCollapseIcon collapsed={g.folded} />
          <span className={g.room ? styles.sessionTabRoomDot : styles.frameRoomDotHollow} aria-hidden="true" />
          <span className={styles.frameRoomName}>{g.label}</span>
          {g.folded && <span className={styles.frameRoomCount}>{g.total}</span>}
        </button>
        {!g.folded && cards(g.sessions)}
      </div>
    ));

  // ---- Inline rename for the header title (currentSession) ----
  const [headerEditing, setHeaderEditing] = useState(false);
  const [headerDraft, setHeaderDraft] = useState(primaryName);
  const headerInputRef = useRef<HTMLInputElement | null>(null);

  /** What the rename box was pre-filled with. An untitled session pre-fills
   *  its project name, and saving that untouched would be a manual rename —
   *  which permanently suppresses the automatic title from the first prompt.
   *  So only text the user actually changed is ever saved. */
  const headerEditFrom = useRef('');

  const beginHeaderEdit = useCallback(() => {
    const initial = currentSession.title || currentSession.projectName || '';
    headerEditFrom.current = initial.trim();
    setHeaderDraft(initial);
    setHeaderEditing(true);
  }, [currentSession.title, currentSession.projectName]);

  const commitHeaderEdit = useCallback(() => {
    const trimmed = headerDraft.trim();
    if (trimmed && trimmed !== headerEditFrom.current && trimmed !== currentSession.title) {
      useSessionStore.getState().setSessionTitle(currentSession.sessionId, trimmed);
    }
    setHeaderEditing(false);
  }, [headerDraft, currentSession.sessionId, currentSession.title]);

  const cancelHeaderEdit = useCallback(() => {
    setHeaderEditing(false);
  }, []);

  // ---- Progress remark (inline, under the title) ----
  const [remarkEditing, setRemarkEditing] = useState(false);
  const [remarkDraft, setRemarkDraft] = useState('');
  const remarkInputRef = useRef<HTMLInputElement | null>(null);
  const currentRemark = currentSession.remark ?? '';

  const beginRemarkEdit = useCallback(() => {
    setRemarkDraft(currentSession.remark ?? '');
    setRemarkEditing(true);
  }, [currentSession.remark]);

  const commitRemarkEdit = useCallback(() => {
    // No trimmed-truthy guard: clearing the remark is a legitimate edit.
    useSessionStore.getState().setSessionRemark(currentSession.sessionId, remarkDraft);
    setRemarkEditing(false);
  }, [remarkDraft, currentSession.sessionId]);

  const cancelRemarkEdit = useCallback(() => {
    setRemarkEditing(false);
  }, []);

  useEffect(() => {
    if (remarkEditing && remarkInputRef.current) {
      remarkInputRef.current.focus();
      remarkInputRef.current.select();
    }
  }, [remarkEditing]);

  useEffect(() => {
    if (headerEditing && headerInputRef.current) {
      headerInputRef.current.focus();
      headerInputRef.current.select();
    }
  }, [headerEditing]);

  // ---- Label picker (client-only session labels) ----
  const currentLabel = useLabelStore((s) => s.labels[currentSession.sessionId]);
  const labelColor = useLabelStore((s) => s.labelColor);
  // A switch to another session abandons the open title and remark editors
  // (session A's draft would otherwise commit onto session B). Adjusted while rendering, from the session last rendered: an
  // effect per field did the same one render late.
  const [shownSessionId, setShownSessionId] = useState(currentSession.sessionId);
  if (shownSessionId !== currentSession.sessionId) {
    setShownSessionId(currentSession.sessionId);
    setRemarkEditing(false);
    setHeaderEditing(false);
  }

  // Fold the left rail to a thin strip (left dock only).
  const collapseRail = isVertical ? (
    <span className={styles.switcherCollapseBtn}>
      <IconButton size="sm" label="Collapse session panel" onClick={toggleNavRailCollapsed}>
        <CollapseRailIcon />
      </IconButton>
    </span>
  ) : null;
  // Only where useAgendaToggle answers the button: no AGENDA in Lite or in a pop-out window.
  const showAgendaButton = !IS_LITE && !isPopoutWindow();

  // Enter opens the first match that is not already open (so Enter again goes
  // back: two matches toggle); Escape clears the box, then leaves it.
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // An IME's Enter commits a candidate and its Escape cancels one (pinyin, kana):
    // Chromium flags it isComposing, WebKit only keyCode 229. Same guard as TerminalSearchBar.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      if (!searching) return;
      e.preventDefault();
      const target = stripSessionOrder(tabRenderItems).find((id) => id !== currentSession.sessionId);
      if (target) handleSwitch(target);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (stripQuery) setStripQuery('');
      else e.currentTarget.blur();
    }
  };
  const searchShortcut = useShortcutStore((st) => {
    const combo = st.bindings.find((b) => b.actionId === 'searchSessions')?.combo ?? null;
    return combo ? keyComboToGlyphs(combo) : '';
  });
  // What the no-match line says the search was inside: the chips that are on (rooms, then projects).
  const noMatchScope = useMemo(() => {
    if (!searching || matchedSessions.length > 0) return '';
    if (selectedRoomIds.size === 0 && projectFilterCount === 0) return '';
    const names = railFilterNames(
      roomTagChips(allRooms, sortedSessions, selectedRoomIds),
      projectFilterCount > 0 ? projectTagChips(sortedSessions, selectedProjectKeys) : [],
    );
    return names.length > 0 ? ` in ${names.join(', ')}` : ' in the rooms shown';
  }, [searching, matchedSessions.length, selectedRoomIds, projectFilterCount, allRooms, sortedSessions, selectedProjectKeys]);
  const stripSearchBox = (
    <div className={styles.stripSearch} role="search">
      <SearchInput
        variant="field"
        className={styles.stripSearchField}
        value={stripQuery}
        onChange={setStripQuery}
        debounceMs={0}
        placeholder={searchShortcut ? `Search sessions (${searchShortcut})` : 'Search sessions'}
        ariaLabel="Search sessions by name, project, remark, label or #number"
        inputRef={searchInputRef}
        onKeyDown={handleSearchKeyDown}
      />
      {searching && (
        <span className={styles.stripSearchCount} aria-live="polite">
          <span aria-hidden="true">{matchedSessions.length}/{filteredSessions.length}</span>
          <span className={chipStyles.srOnly}>
            {matchedSessions.length} of {filteredSessions.length} sessions match
          </span>
        </span>
      )}
    </div>
  );

  // ── Folded left rail: a thin strip with just the expand affordance + count ──
  if (isRailCollapsed) {
    const activeCount = activeSessionIds.size;
    return (
      <div className={`${styles.switcherBar} ${styles.switcherBarVertical} ${styles.switcherBarCollapsed}`}>
        <IconButton size="sm" label="Expand session panel" tooltipPlacement="right" onClick={toggleNavRailCollapsed}>
          <ExpandRailIcon />
        </IconButton>
        {activeCount > 0 && (
          <span
            className={styles.railCollapsedCount}
            title={`${activeCount} active session${activeCount === 1 ? '' : 's'}`}
            aria-label={`${activeCount} active session${activeCount === 1 ? '' : 's'}`}
          >
            {activeCount}
          </span>
        )}
      </div>
    );
  }

  const minimizeButton = onClose ? (
    // switcherMinimizeBtn: the phone breakpoint pulls it to the FRONT of the
    // wrap order (it is how you get back to the session list). On the wrapper:
    // Tooltip wraps the button in a span, and that span is the flex item.
    <span className={styles.switcherMinimizeBtn}>
      <IconButton size="sm" label="Minimize" ariaLabel="Minimize session panel" onClick={onClose}>
        <MinimizeIcon />
      </IconButton>
    </span>
  ) : null;

  // ✎ Rename and ☠ Kill (Dec 16 2026): beside the name in the top bar; in the rail, on the usage line before the
  // panel's own buttons (Dec 17 2026). Kill is set apart from Rename by a fixed gap, never pushed to an edge.
  const railBell = isVertical && !IS_LITE && !isPopoutWindow();
  const listActions = (
    <>
      {/* A copy of the header's bell (Dec 23 2026): in the left rail only, main window, Full. */}
      {/* 📞N (Dec 24 2026): the calls focus panel; Sessions 📞N 🔔 +. */}
      {railBell && <RailCallsButton />}
      {railBell && <RailAttentionBell />}
      <SessionViewMenu
        className={styles.switcherViewMenu}
        mode={sessionSortMode}
        onModeChange={setSessionSortMode}
        rooms={availableRooms}
        selectedRoomIds={selectedRoomIds}
        onToggleRoom={toggleRoom}
        onClearRooms={clearRoomFilter}
        selectedProjectCount={projectFilterCount}
        computers={remoteComputers}
        computerFilter={computerFilter}
        onComputerFilterChange={setComputerFilter}
        cardMode={cardDisplayMode}
        onCardModeChange={setCardDisplayMode}
        navPosition={navPosition}
        onToggleNavPosition={toggleNavPosition}
        maximized={maximized}
        onToggleMaximized={toggleMaximized}
      />
      {/* Start a session: ＋ New (its menu starts one by project, so the recent-directories
          folder that sat here was removed Nov 18 2026). In the left rail the collapse «
          sits in the folder's old slot, so it no longer wraps onto a line of its own.
          Main window only: a popped-out session window does not mount NewSessionModal. */}
      {!isPopoutWindow() && (
        <div className={styles.switcherLaunch}>
          {/* Beside the rail bell, ＋ New is the + alone, so the row stays one line at the rail's 230px. */}
          <NewButton compact={railBell} className={railBell ? styles.newCompact : undefined} />
        </div>
      )}
    </>
  );

  const sessionIcons = (
    <>
      <IconButton size="sm" label="Rename session" className={styles.switcherRenameBtn} onClick={beginHeaderEdit}>
        <EditIcon />
      </IconButton>
      {/* Pin (Dec 19 2026): the open session pins from its own header again, not only from its card in the list. */}
      <IconButton
        size="sm"
        label={currentSession.pinned ? 'Unpin session' : 'Pin session'}
        pressed={currentSession.pinned === true}
        className={styles.switcherRenameBtn}
        onClick={() => useSessionStore.getState().togglePin(currentSession.sessionId)}
      >
        <PinIcon filled={currentSession.pinned === true} />
      </IconButton>
      {currentSession.status !== 'ended' && (
        <IconButton
          size="sm"
          tone="danger"
          label={tooltips.ctrlKill.label}
          description={tooltips.ctrlKill.description}
          className={styles.switcherKillBtn}
          onClick={() => useUiStore.getState().openModal(KILL_MODAL_ID)}
        >
          <SkullIcon />
        </IconButton>
      )}
    </>
  );

  return (
    <div className={`${styles.switcherBar}${isVertical ? ` ${styles.switcherBarVertical}` : ''}`}>
      {/* ── Top row: current session name + meta controls ── */}
      {/* The rail asks the kit for roomy touch icons (Button.module.css): 16px glyphs in the 44px target. */}
      <div className={styles.switcherToggle} data-touch-icons={isVertical ? 'roomy' : undefined}>
        <div className={styles.switcherNameDisplay}>
          {/* The rail stacks these groups on small screens. Wide panels align the
              readings with the project and the panel buttons with the title. */}
          {isVertical ? (
            <div className={styles.switcherUsageLine}>
              <PlanUsageChip session={currentSession} />
              {/* The disk this session works on (Nov 26 2026): room left, amber when low, red near full. */}
              {!IS_LITE && <DiskChip sessionId={currentSession.sessionId} compact />}
              <span className={styles.switcherPanelButtons}>
                {/* Agenda (Dec 5 2026): app-level, so it sits with the panel's own buttons, not the session's. */}
                {showAgendaButton && <AgendaPanelButton />}
                {collapseRail}
                {minimizeButton}
              </span>
            </div>
          ) : (
            <>
              <PlanUsageChip session={currentSession} />
              {!IS_LITE && <DiskChip sessionId={currentSession.sessionId} />}
            </>
          )}
          <div className={styles.switcherIdentity}>
            {/* The session's number — the badge its card carries, and what the switch
                shortcuts use. The status dot that sat beside it repeated the status
                badge below, so it is gone (AASC-11); the number now says what it is. */}
            {currentIndex > 0 && (
              <Tooltip label={`Session #${currentIndex}`} description={jumpHint} placement="bottom">
                <span className={styles.switcherIndex}>
                  <span className={chipStyles.srOnly}>Session number </span>
                  {currentIndex}
                </span>
              </Tooltip>
            )}
            {headerEditing ? (
              <input
                ref={headerInputRef}
                className={styles.switcherNameInput}
                value={headerDraft}
                onChange={(e) => setHeaderDraft(e.target.value)}
                onBlur={commitHeaderEdit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitHeaderEdit();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelHeaderEdit();
                  }
                }}
                aria-label="Session title"
                maxLength={200}
              />
            ) : (
              <>
                <span
                  className={styles.switcherName}
                  onDoubleClick={beginHeaderEdit}
                >
                  {/* Hover peeks at the session (Oct 23 2026): where it runs, your remark and
                      the last prompts you typed, each in full (Oct 29), so the pointer may move
                      in to scroll a long one. Its first line is the full name, which the
                      native title used to give when the rail clamps a long one. */}
                  <Tooltip
                    label={primaryName}
                    content={<SessionPromptPeek session={currentSession} />}
                    wide
                    interactive
                    delay={PEEK_HOVER_DELAY_MS}
                    placement={isVertical ? 'right' : 'bottom'}
                    triggerClassName={styles.switcherNameTrigger}
                  >
                    <span className={styles.switcherNameText}>{primaryName}</span>
                  </Tooltip>
                  {/* Rename sits by the name it renames (Nov 18 2026), not in the actions row below. In the rail both
                      icons moved up to the usage line (Dec 17 2026), so the title has its row to itself. */}
                  {!isVertical && sessionIcons}
                </span>
                {/* Dec 15 2026: the title's icon row (Pin, Automation, Label, Remark, Pop out, Kill) is gone; Kill
                    moved to each card in the list below. Only Hands off stays, and only on a session that is hands
                    off: it is the one control that turns the flag off. */}
                {currentSession.handsOff === true && (
                  <span className={styles.switcherTitleActions}>
                    <HandsOffToggle key={currentSession.sessionId} session={currentSession} />
                  </span>
                )}
              </>
            )}
            {currentLabel && (
              <LabelChip name={currentLabel} color={labelColor(currentLabel)} className={styles.switcherLabelChip} />
            )}
            {/* A central session (server/mcp): after the actions, never between them and the name. */}
            {currentSession.central && (
              <CentralBadge central={currentSession.central} className={styles.switcherCentral} />
            )}
          </div>
          {/* The project folder (Dec 3 2026): hover or focus shows its full path, a click shows it here. Keyed by
              session, so switching session shows the name again. */}
          {secondaryName && (currentSession.projectPath ? (
            <ProjectPathLine key={currentSession.sessionId} name={secondaryName} path={currentSession.projectPath} />
          ) : (
            <span className={styles.switcherProject}>{secondaryName}</span>
          ))}
        </div>

        {/* ── Progress remark — under the title, above the controls ──
            Rendered only when there is something to show: an existing remark, or
            an open editor (no empty placeholder row since the note icon went, Dec 15 2026), so the 38px bar never grows a second line for
            the sessions (most of them) that carry no remark. `flex-basis:100%`
            gives it its own line in the top bar; the rail stacks it naturally. */}
        {remarkEditing ? (
          <input
            ref={remarkInputRef}
            className={styles.switcherRemarkInput}
            value={remarkDraft}
            onChange={(e) => setRemarkDraft(e.target.value)}
            onBlur={commitRemarkEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRemarkEdit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelRemarkEdit();
              }
            }}
            placeholder="What's happening in this session?"
            aria-label="Session remark"
            maxLength={200}
          />
        ) : currentRemark ? (
          <button
            type="button"
            className={styles.switcherRemark}
            onClick={beginRemarkEdit}
            title={currentRemark}
            aria-label={`Remark: ${currentRemark}. Click to edit.`}
          >
            {currentRemark}
          </button>
        ) : null}

        {/* Right side: status + duration + display toggle + minimize */}
        <div className={styles.switcherMeta}>
          <div className={styles.switcherState}>
            {/* The shared status mark — the same glyph and words as the LIVE card (AASC-11). */}
            {statusLabel && (
              <StatusBadge
                status={currentSession.asleepAt ? ASLEEP : isDisconnected ? 'ended' : statusOrCompacting(currentSession)}
                className={styles.switcherStatus}
              />
            )}
            {duration && (
              <span className={styles.detailDuration}>{duration}</span>
            )}
            {/* The rail's ✎ Rename, 📍 Pin and ☠ Kill (Dec 20 2026): on the status line, after "Working · 39s". A line of
                their own under the usage chips (Dec 19) cost a row; beside those chips (Dec 17–19) they squeezed the
                disk chip to "3…". The top bar keeps them beside the name. */}
            {isVertical && (
              <div className={styles.switcherSessionButtons} role="group" aria-label="Session actions">{sessionIcons}</div>
            )}
          </div>
          <div className={styles.switcherSettings}>
            {/* Claude: the model · effort it runs on NOW, following /model and /effort live.
                Others (Codex) report neither, so they keep the launch model as plain text. */}
            {hasRuntimeChip ? (
              <SessionRuntimeChip session={currentSession} />
            ) : model && (
              /* title: the badge is clamped to one ellipsised line (see
                 .detailModel), so hover is the only way to read a long id. */
              <span className={styles.detailModel} title={model}>{model}</span>
            )}
            <HostedConnectionMenu />
            {controls && (
              <span className={styles.switcherControls}>{controls}</span>
            )}
          </div>
          {!isVertical && listActions}
          {!isVertical && minimizeButton}
        </div>
      </div>

      <div className={styles.sessionRail}>
      {isVertical && (
        <div className={styles.railHeading}>
          <strong>{t('phone.tab.sessions')}</strong>
          {listActions}
        </div>
      )}
      {/* ── Search box ── the rail's own row, above the scrolling list. The top
          bar has no row to spare: there it leads the strip (stickily). */}
      {!maximized && filteredSessions.length > 0 && isVertical && stripSearchBox}

      {/* ── Computers shown ── All · This Mac · each other computer (plan Part B, Dec 19 2026). */}
      {!maximized && remoteComputers.length > 0 && (
        <ComputerScopeRow computers={remoteComputers} checks={remote.checks} filter={computerFilter} onChange={setComputerFilter} />
      )}

      {/* ── Rail tag cloud ── a chip per room and per project, with counts (Dec 24 2026). Left rail, Full only (the
          component draws nothing in Lite). Remote sessions carry no room or project, so it counts this computer's
          sessions and steps aside while another computer alone is shown. */}
      {!maximized && isVertical && showLocalSessions && <RailTagCloud sessions={sortedSessions} />}

      {/* ── Session tab strip ── (hidden when the panel is maximized) */}
      {!maximized && (filteredSessions.length > 0 || remoteFrames.length > 0) && (
        <div className={`${styles.sessionTabStrip}${roomDrag.draggingId || pinnedDrag.draggingId ? ` ${styles.roomDragActive}` : ''}`}>
          {!isVertical && stripSearchBox}
          {searching && matchedSessions.length === 0 && (
            <p className={styles.stripSearchEmpty}>
              No session matches “{stripQuery.trim()}”{noMatchScope}.
            </p>
          )}
          {/* CALLS (Dec 24 2026): this window's voice calls, at the top while there is one (it hides itself otherwise). */}
          {railBell && <RailCallsFrame />}
          {showLocalSessions && tabRenderItems.map((item) => {
            if (item.type === 'central') {
              return (
                <BuiltinFrame
                  key={CENTRAL_FRAME_KEY}
                  label="Central"
                  title={CENTRAL_FRAME_TITLE}
                  className={styles.centralRoomGroup}
                  collapsed={centralRoomCollapsed}
                  onToggleCollapse={toggleCentralRoomCollapsed}
                  count={item.sessions.length}
                  headerControl={<BuiltinSeats onOpen={handleSwitch} />}
                >
                  {item.sessions.length === 0 && <p className={styles.centralEmpty}>No central yet. + starts a Global.</p>}
                  {/* Dec 22 2026: no room line on a central's card; all quiet in the rail, one row of chips. */}
                  {isVertical && centralsAllQuiet(item.sessions, { currentId: currentSession.sessionId, attentionIds })
                    ? <SessionChipRow sessions={item.sessions} onSwitch={handleSwitch} />
                    : copyCards(item.sessions, { showPath: false })}
                </BuiltinFrame>
              );
            }
            if (item.type === 'pinned') {
              return (
                <BuiltinFrame
                  key={PINNED_FRAME_KEY}
                  label="Pinned"
                  title={pinnedFrameTitle(sessionSortMode)}
                  className={styles.pinnedRoomGroup}
                  collapsed={pinnedRoomCollapsed}
                  onToggleCollapse={togglePinnedRoomCollapsed}
                  count={item.sessions.length}
                  headerControl={isVertical ? <FrameRoomViewToggle frame="pinned" /> : undefined}
                >
                  {pinnedGroups
                    ? roomGroupRows('Pinned', pinnedGroups, (list) => withChips(list, pinnedCards))
                    : withChips(item.sessions, pinnedCards)}
                  {computerFilter === 'all' && <RemoteBuiltinCards kind="pinned" vertical={isVertical} />}
                </BuiltinFrame>
              );
            }
            if (item.type === 'recent') {
              const mixed = mixedRecent?.slice(0, recentRoomExpanded ? RECENT_EXPANDED_LIMIT : RECENT_LIMIT);
              const count = mixed?.length ?? item.sessions.length;
              // Only the rail's local-only list is grouped by room; a list mixed with other computers is flat already.
              const canGroupRecent = isVertical && !mixed && item.sessions.length > 0;
              return (
                <BuiltinFrame
                  key={RECENT_FRAME_KEY}
                  label="Recent"
                  title={recentFrameTitle(sessionSortMode, recentRoomExpanded && recentHasMore, recentRoomOrder)}
                  className={styles.recentRoomGroup}
                  collapsed={recentRoomCollapsed}
                  onToggleCollapse={toggleRecentRoomCollapsed}
                  count={count}
                  headerControl={(count > 1 || recentHasMore || recentPutDown.length > 0 || canGroupRecent) ? (
                    <>
                      {canGroupRecent && <FrameRoomViewToggle frame="recent" />}
                      {/* Order only means something with two cards or more (Dec 18 2026). */}
                      {count > 1 && <RecentOrderToggle />}
                      {recentHasMore && <RecentLimitToggle />}
                      <RecentPutDownMenu sessions={recentPutDown} />
                    </>
                  ) : undefined}
                >
                  {mixed ? mixed.map((entry) => entry.kind === 'local'
                    ? copyCards([entry.session], { putDown: true })[0]
                    : <RemoteBuiltinCard key={switchItemKey(entry)} kind="recent" vertical={isVertical}
                        card={{ computerId: entry.computerId, computerName: entry.computerName, sessionId: entry.session.id,
                          title: entry.session.title, status: entry.session.status }} />)
                    : canGroupRecent && !recentRoomFlat
                      ? roomGroupRows('Recent', groupByRoom(item.sessions, roomsListed, 'first'),
                          (list) => withChips(list, (l) => copyCards(l, { putDown: true, showPath: false })))
                      : withChips(item.sessions, (l) => copyCards(l, { putDown: true }))}
                  {computerFilter === 'all' && recentRoomOrder === 'created' && <RemoteBuiltinCards kind="recent" vertical={isVertical} />}
                </BuiltinFrame>
              );
            }
            if (item.type === 'project') {
              const { group } = item;
              // A search opens every frame: a match must not hide in a folded one.
              const collapsed = collapsedProjects.has(group.key) && !searching;
              const projectIdx = visibleProjectKeys.indexOf(group.key);
              const projectShift = projectDrag.shifts.get(group.key);
              return (
                <div
                  key={group.key}
                  ref={(el) => registerProjectEl(group.key, el)}
                  className={`${styles.sessionTabRoomGroup} ${styles.projectGroup}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}${projectDrag.draggingId === group.key ? ` ${styles.roomGroupDragging}` : ''}`}
                  style={{
                    '--room-color': item.color,
                    '--room-shift': projectShift ? `${projectShift}px` : undefined,
                  } as React.CSSProperties}
                  title={group.local ? group.path : `${group.host}:${group.path}`}
                  role="group"
                  aria-label={`Project ${group.label}`}
                >
                  <span className={styles.sessionTabRoomGroupLabel}>{group.label}</span>
                  <ProjectFrameHeader
                    group={group}
                    collapsed={collapsed}
                    onToggleCollapse={() => toggleProjectCollapsed(group.key)}
                    foldable={!searching}
                    reorder={searching ? undefined : {
                      // Rail only, as for rooms: the drop maths compares Y.
                      onDragPointerDown: isVertical ? (e) => projectDrag.onPointerDown(e, group.key) : undefined,
                      canMoveUp: projectIdx > 0,
                      canMoveDown: projectIdx >= 0 && projectIdx < visibleProjectKeys.length - 1,
                      onMove: (direction) => moveProject(group.key, direction),
                    }}
                  />
                  {!collapsed && withChips(group.sessions, (list) => list.map((s) => (
                      <SessionTabCard
                        key={s.sessionId}
                        session={s}
                        isCurrent={s.sessionId === currentSession.sessionId}
                        onSwitch={handleSwitch}
                        isCompact={isCompact}
                        index={sessionIndexMap.get(s.sessionId) ?? 0}
                        needsAttention={s.sessionId !== currentSession.sessionId && attentionIds.has(s.sessionId)}
                      />
                    )))}
                </div>
              );
            }
            if (item.type === 'room') {
              const collapsed = item.room.collapsed && !searching;
              // A sub-room's frame (Dec 14 2026) folds away with any room above it (any depth, Dec 17 2026).
              const isSub = item.sub === true;
              if (isSub && !searching && ancestorsOf(allRooms, item.room).some((r) => r.collapsed)) return null;
              if (isSub && (item.subtreeCount ?? item.sessions.length) === 0) {
                return (
                  <EmptySubRoomRow
                    key={item.room.id}
                    room={item.room}
                    color={item.color}
                    depth={item.depth}
                    onAdd={() => sessionDrop.moveTo(currentSession.sessionId, item.room.id)}
                    dropProps={sessionDrop.dropProps(item.room.id)}
                  />
                );
              }
              // Live (killable) sessions in this room and its sub-rooms, independent of the
              // room filter — ended cards and dropped ids don't count. The kill icon
              // is hidden when there's nothing to kill.
              const roomLiveCount = [...subtreeSessionIds(allRooms, item.room.id)].reduce((n, id) => {
                const s = sessions.get(id);
                return s && s.status !== 'ended' ? n + 1 : n;
              }, 0);
              const roomVisualIndex = visibleRoomIds.indexOf(item.room.id);
              const isFirstRoom = roomVisualIndex <= 0;
              const isLastRoom = roomVisualIndex === visibleRoomIds.length - 1;
              // How far this frame slides aside while another room is carried
              // past it (the opened slot is the drop indicator — there is no
              // separate caret). Unset outside a drag and for unpassed rooms.
              const roomShift = roomDrag.shifts.get(item.room.id);
              return (
                <div
                  key={item.room.id}
                  ref={(el) => registerRoomEl(item.room.id, el)}
                  className={`${styles.sessionTabRoomGroup}${isSub ? ` ${styles.subRoomGroup}` : ''}${collapsed ? ` ${styles.sessionTabRoomGroupCollapsed}` : ''}${roomDrag.draggingId === item.room.id ? ` ${styles.roomGroupDragging}` : ''}`}
                  style={{
                    '--room-color': item.color,
                    '--room-shift': roomShift ? `${roomShift}px` : undefined,
                    ...(isSub ? { '--room-depth': Math.min(item.depth ?? 1, 3) } : {}),
                  } as React.CSSProperties}
                  title={item.room.name}
                  role="group"
                  aria-label={isSub ? `Sub-room ${item.room.name}` : `Room ${item.room.name}`}
                  {...sessionDrop.dropProps(item.room.id)}
                >
                  {/* Header controls live in one flex row so the drag handle,
                      collapse chevron, ▲▼ reorder buttons and the kill-all
                      skull all stay on the SAME line — in the vertical rail
                      the group itself is a column, which would otherwise
                      stack each icon onto its own row. The session cards
                      render as siblings below and keep their column stacking.
                      Order is deliberate: grab (drag) → structural (collapse)
                      → reorder (▲▼) → room Alert (bell) → destructive (skull) LAST, so the two
                      reorder buttons never sit immediately next to the
                      one-click "kill all" action.
                      The hairline dividers are load-bearing, not decoration:
                      collapse and "move down" were previously two near-
                      identical down-chevrons two slots apart. The glyphs now
                      differ by family (filled triangle vs arrow-with-shaft)
                      AND the dividers separate them into clusters, so the
                      distinction survives even if one of the two is ever
                      restyled back toward the other. */}
                  <div className={styles.roomHeaderRow}>
                    {/* Rail only. In the top bar the rooms sit side by side,
                        but the drop math (computeRoomInsertIndex) compares Y
                        only, so a drag there could never land where it was
                        released — and the carry preview's vertical slides
                        would visibly break the row. ▲▼ still reorder there. */}
                    {/* No reordering while a search hides rooms: ▲▼ would hop over
                        the hidden ones and renumber only the rooms shown. */}
                    {isVertical && !searching && !isSub && (
                      <span
                        className={styles.roomDragHandle}
                        title="Drag to reorder this room"
                        aria-hidden="true"
                        onPointerDown={(e) => roomDrag.onPointerDown(e, item.room.id)}
                      >
                        <RoomDragHandleIcon />
                      </span>
                    )}
                    {/* A search draws every frame open, so the fold would only flip the
                        hidden stored state (seen once the box is cleared): no fold then. */}
                    {!searching && (
                    <button
                      type="button"
                      className={styles.roomCollapseToggle}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleRoomCollapse(item.room.id);
                      }}
                      title={collapsed ? `Expand ${item.room.name}` : `Collapse ${item.room.name}`}
                      aria-label={collapsed ? `Expand room ${item.room.name}` : `Collapse room ${item.room.name}`}
                      aria-expanded={!collapsed}
                    >
                      <FrameCollapseIcon collapsed={collapsed} />
                    </button>
                    )}
                    {/* In the row, so the rail shows name and controls on one line (Dec 23 2026); the top bar still
                        floats it on the frame's border. */}
                    <span className={styles.sessionTabRoomGroupLabel}>{item.room.name}</span>
                    {/* The rail shows these while the row is hovered or focused, so the name has the row at rest. */}
                    <span className={styles.roomHeaderActions}>
                    {!searching && !isSub && (
                    <>
                    <span className={styles.roomHeaderDivider} aria-hidden="true" />
                    <button
                      type="button"
                      className={styles.roomMoveToggle}
                      disabled={isFirstRoom}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveRoom(item.room.id, -1);
                      }}
                      title={`Move ${item.room.name} up`}
                      aria-label={`Move room ${item.room.name} up`}
                    >
                      <MoveRoomUpIcon />
                    </button>
                    <button
                      type="button"
                      className={styles.roomMoveToggle}
                      disabled={isLastRoom}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveRoom(item.room.id, 1);
                      }}
                      title={`Move ${item.room.name} down`}
                      aria-label={`Move room ${item.room.name} down`}
                    >
                      <MoveRoomDownIcon />
                    </button>
                    </>
                    )}
                    {roomLiveCount > 0 && (
                      <>
                      {/* The room's alert level (Full, RoomAlertLevelPicker, Nov 25 2026); Lite keeps the one-shot
                          room Alert (roomAlert.ts). Its own cluster, before the skull, which stays last behind its
                          own divider. */}
                      <span className={styles.roomHeaderDivider} aria-hidden="true" />
                      {IS_LITE ? (
                        <RoomAlertToggle roomName={item.room.name} sessionIds={item.room.sessionIds} sessions={sessions} />
                      ) : (
                        <RoomAlertLevelPicker
                          roomId={item.room.id}
                          roomName={item.room.name}
                          sessionIds={item.room.sessionIds}
                          sessions={sessions}
                        />
                      )}
                      <span className={styles.roomHeaderDivider} aria-hidden="true" />
                      <button
                        type="button"
                        className={styles.roomKillToggle}
                        onClick={(e) => {
                          e.stopPropagation();
                          openRoomKill(item.room.id);
                        }}
                        title={`Kill all ${roomLiveCount} session${roomLiveCount === 1 ? '' : 's'} in ${item.room.name}`}
                        aria-label={`Kill all ${roomLiveCount} session${roomLiveCount === 1 ? '' : 's'} in room ${item.room.name}`}
                      >
                        <SkullIcon />
                      </button>
                      </>
                    )}
                    </span>
                    {collapsed && (
                      <span className={styles.roomCollapsedCount}>{item.subtreeCount ?? item.sessions.length}</span>
                    )}
                  </div>
                  {!collapsed && withChips(item.sessions, (list) => list.map((s) => (
                      <SessionTabCard
                        key={s.sessionId}
                        session={s}
                        isCurrent={s.sessionId === currentSession.sessionId}
                        onSwitch={handleSwitch}
                        isCompact={isCompact}
                        index={sessionIndexMap.get(s.sessionId) ?? 0}
                        needsAttention={s.sessionId !== currentSession.sessionId && attentionIds.has(s.sessionId)}
                      />
                    )))}
                </div>
              );
            }
            return (
              <SessionTabCard
                key={item.session.sessionId}
                session={item.session}
                isCurrent={item.session.sessionId === currentSession.sessionId}
                onSwitch={handleSwitch}
                isCompact={isCompact}
                index={sessionIndexMap.get(item.session.sessionId) ?? 0}
                needsAttention={item.session.sessionId !== currentSession.sessionId && attentionIds.has(item.session.sessionId)}
              />
            );
          })}
          <RemoteComputerFrames frames={remoteFrames} vertical={isVertical} divider={showLocalSessions} />
        </div>
      )}
      </div>
    </div>
  );
}

/** The rail P's name (Oct 23 2026): what is owed, and since when. */
function proceedTitle(at: number | null | undefined, shellsRunning = false): string {
  const since = at ? ` (since ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})` : '';
  // The P hides the background ↻ (Dec 2 2026), so its name keeps that fact.
  return `Asks you to proceed${since}${shellsRunning ? ' · background shells still running' : ''}. Click to send “proceed”`;
}

/** A copy card's room: its own line on a card, inline after the status on a rail card. */
function roomPathNode(roomPath: { room: Room; label: string }, className: string) {
  return (
    <span
      className={className}
      data-testid="session-room-path"
      title={`Room: ${roomPath.label}`}
      style={{ '--room-color': roomColor(roomPath.room) } as React.CSSProperties}
    >
      <span className={styles.sessionTabRoomDot} aria-hidden="true" />
      <span className={styles.sessionTabRoomName}>{roomPath.label}</span>
    </span>
  );
}

/** A copy card's room line, or none for the "Ungrouped" room a workspace restore files strays under (Dec 22 2026): it says nothing. */
function shownRoomPath<T extends { label: string; parent?: unknown }>(path: T | null): T | null {
  return path && !path.parent && path.label === 'Ungrouped' ? null : path;
}

function SessionTabCard({
  session,
  isCurrent = false,
  isCopy = false,
  canPutDown = false,
  canDrag = true,
  onSwitch,
  isCompact,
  index,
  needsAttention,
  roomPath = null,
}: {
  session: Session;
  /** A built-in frame's copy: the room (and parent room) the session sits in, drawn under the title (Dec 16 2026). */
  roomPath?: { room: Room; parent?: Room; label: string } | null;
  /** The session this panel is showing — listed like the rest, marked apart. */
  isCurrent?: boolean;
  /** This card is a built-in frame's (PINNED, RECENT) second listing of the
   *  session. It looks the same, but leaves aria-current to the copy in the
   *  session's own room: one list should announce one current item. */
  isCopy?: boolean;
  /** A RECENT copy: shows Put down (hides it from RECENT for the rest of today). */
  canPutDown?: boolean;
  /** May be dragged into a room's frame (useSessionRoomDrop). */
  canDrag?: boolean;
  onSwitch: (id: string) => void;
  isCompact: boolean;
  index: number;
  needsAttention?: boolean;
}) {
  // The call's state for a screen reader (Dec 24 2026): the 📞 mark in the title is aria-hidden.
  const callId = useId();
  const callText = useCardCallDescription(session);
  // A compaction, or background shells still running, is busy whatever the status says, so it
  // shows over the P and the ✓ below.
  const busy = busyMark(session);
  // Stopped on the plan's usage limit (Nov 18 2026): the hourglass outranks the busy marks, the P and the ✓.
  const limited = isUsageLimited(session);
  // The P outranks background shells, not a compaction (Dec 2 2026): the reply is what is owed.
  const proceed = !limited && !session.asleepAt && proceedShown(session);
  const color = limited ? statusColor(LIMIT) : busy ? statusColor(busy) : STATUS_COLORS[session.status] ?? 'var(--text-dim)';
  const railStatus = session.asleepAt ? ASLEEP : limited ? LIMIT : busy ?? session.status;
  const statusTitle = session.asleepAt
    ? `${statusWords(ASLEEP)} — open to resume`
    : limited
      ? limitLabel(session.interruption)
      : busy
      ? statusWords(busy)
      : STATUS_LEGEND.find((s) => s.status === session.status)?.label ?? session.status;
  const title = session.title || session.projectName || '(untitled)';
  const showProject = session.projectName && session.projectName !== session.title;
  const badge = getCliBadge(session);
  const cliMark = launcherForKind(detectAgentKind(session));
  const label = useLabelStore((s) => s.labels[session.sessionId]);
  const labelColor = useLabelStore((s) => s.labelColor);
  // Client queueStore is the source of truth for pending prompts — `session.queueCount`
  // is never synced from the client (the update_queue_count WS message is unused).
  const queueLen = useQueueStore((s) => s.queues.get(session.sessionId)?.length ?? 0);

  const handlePinClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    useSessionStore.getState().togglePin(session.sessionId);
  }, [session.sessionId]);

  // The amber P sends "proceed" at once (Nov 17 2026), without switching cards. Its sender lives
  // with the prompt route's client in lib/chat, loaded on click to stay out of the entry chunk.
  const handlePutDownClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    useRecentPutDownStore.getState().putDownSession(session.sessionId);
  }, [session.sessionId]);

  // The panel's own session goes through the panel's confirm (it steps back to the session opened before);
  // any other card's through the per-session one, which leaves the panel where it is (KillConfirmModal).
  const handleKillClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const ui = useUiStore.getState();
    if (isCurrent) ui.openModal(KILL_MODAL_ID);
    else ui.openSessionKill(session.sessionId);
  }, [isCurrent, session.sessionId]);

  const handleProceedClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const sessionId = session.sessionId;
    void import('@/lib/chat/sendProceed').then(({ sendProceed }) => sendProceed(sessionId));
  }, [session.sessionId]);

  // ---- Inline rename state ----
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** Pre-fill of the rename box — see headerEditFrom in SessionSwitcher. */
  const editFrom = useRef('');
  /** Was this card already the current one when the click sequence began?
   *  Its first click switches to it and the card now stays put (the current
   *  session is listed), so the second click's dblclick lands here: that
   *  double-click means "open", not "rename". */
  const currentAtPress = useRef(false);

  const beginEdit = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentAtPress.current) return;
    const initial = session.title || session.projectName || '';
    editFrom.current = initial.trim();
    setDraft(initial);
    setEditing(true);
  }, [session.title, session.projectName]);

  const commitEdit = useCallback(() => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== editFrom.current && trimmed !== session.title) {
      useSessionStore.getState().setSessionTitle(session.sessionId, trimmed);
    }
    setEditing(false);
  }, [draft, session.sessionId, session.title]);

  const cancelEdit = useCallback(() => {
    setEditing(false);
  }, []);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  // The rail runs down the left, so the peek opens beside it; the top strip's opens below.
  const peekPlacement = useUiStore((s) => (s.navPosition === 'left' && !s.maximized ? 'right' : 'bottom'));
  // Alert on (Nov 23 2026, lib/alertNotify.ts): the card rings while it finished unseen or needs you, when its alert
  // level glows (Nov 25 2026, lib/sessionAlertLevel.ts).
  const { outputs: alertOutputs } = useSessionAlert(session);
  const alerting = isAlerting(session, { isCurrent, finishedUnseen: !!needsAttention, glow: alertOutputs.glow });

  // Hover peeks at the session (Oct 23 2026): its name, where it runs, your remark and
  // the last prompts you typed, in place of the native "title · project · status" title.
  // The prompts are whole (Oct 29), so the pointer may move in to scroll a long one.
  const showSummary = peekPlacement === 'right' && isCompact;
  const summary = proceed ? statusWords(PROCEED)
    : !busy && !limited && needsAttention ? 'Ready for review' : statusTitle;
  const titleNode = editing ? (
    <input
      ref={inputRef}
      className={styles.sessionTabTitleInput}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={commitEdit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitEdit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelEdit();
        }
      }}
      aria-label="Session title"
      maxLength={200}
    />
  ) : (
    <div
      className={styles.sessionTabTitle}
      onDoubleClick={beginEdit}
      title={isCurrent ? 'Double-click to rename' : undefined}
    >
      {/* The agent's mark (Claude, Codex, OpenCode, Antigravity), always first: on a compact card the marks form one column to scan. */}
      {cliMark && (
        <span className={styles.sessionTabCli} role="img" aria-label={cliMark.label} title={cliMark.label}>
          <cliMark.Icon size={11} />
        </span>
      )}
      {/* A central session (server/mcp): the star next, before the queue chip; the card's hover names its scope. */}
      {session.central && <CentralBadge central={session.central} bare className={styles.sessionTabCentral} />}
      {/* 📞 while this session owns a voice call (Dec 24 2026): in the title's line, so it covers no corner control. */}
      <SessionCallMark session={session} />
      {queueLen > 0 && (
        <span
          className={styles.sessionTabQueueBadge}
          title={`${queueLen} prompt${queueLen === 1 ? '' : 's'} queued`}
          aria-label={`${queueLen} queued prompt${queueLen === 1 ? '' : 's'}`}
        >
          <QueueBadgeIcon />
          {queueLen}
        </span>
      )}
      {session.isExternal && (
        <span
          className={styles.sessionTabExternalBadge}
          title="External session — running outside the dashboard (limited tracking)"
          aria-label="External session"
        >
          ⌁
        </span>
      )}
      {title}
    </div>
  );
  const card = (
    <Tooltip
      label={title}
      content={<SessionPromptPeek session={session} />}
      wide
      interactive
      delay={PEEK_HOVER_DELAY_MS}
      placement={peekPlacement}
      triggerClassName={styles.sessionTabTrigger}
    >
    <button
      className={`${styles.sessionTabCard}${isCompact ? ` ${styles.sessionTabCardCompact}` : ''}${isCurrent ? ` ${styles.sessionTabCardCurrent}` : ''}${alerting ? ` ${styles.sessionTabCardAlerting}` : ''}`}
      data-alerting={alerting ? 'true' : undefined}
      aria-current={isCurrent && !isCopy ? 'true' : undefined}
      data-status={session.status}
      onMouseDown={(e) => {
        if (e.detail === 1) currentAtPress.current = isCurrent;
      }}
      style={{ '--robot-color': color } as React.CSSProperties}
      onClick={() => onSwitch(session.sessionId)}
      // Into a room's frame (useSessionRoomDrop); off while renaming, when a drag selects text.
      draggable={canDrag && !editing}
      onDragStart={(e) => startSessionDrag(e, session.sessionId)}
      // Empty, not absent: without a title of its own the card shows its room's, project's or
      // frame's native title (the nearest ancestor's) over the peek.
      title=""
      type="button"
      aria-describedby={callText ? callId : undefined}
    >
      {callText && <span id={callId} hidden>{callText}</span>}
      {/* Top-right corner badge. When the session has just finished work it
          shows the green ✓ "completed" badge; otherwise it shows a distinct
          per-status glyph (approval "!", input "?", working spinner, etc.) so
          statuses are tellable apart by icon, not colour alone. */}
      {proceed ? (
        // Its last answer asks you to reply "proceed" (Oct 23 2026): outranks the ✓, and shows on
        // the current card too, since looking at it is not the reply.
        <span
          className={styles.sessionTabProceedBadge}
          onClick={handleProceedClick}
          data-testid="session-tab-proceed"
          role="img"
          aria-label={proceedTitle(session.pendingProceedAt, busy === BACKGROUND)}
          title={proceedTitle(session.pendingProceedAt, busy === BACKGROUND)}
        >
          <StatusGlyph status={PROCEED} />
        </span>
      ) : !busy && !limited && needsAttention ? (
        <span
          className={styles.sessionTabAttentionBadge}
          role="img"
          aria-label="Completed — ready for review"
          title="Completed — ready for review"
        >
          ✓
        </span>
      ) : (
        <span
          className={styles.sessionTabStatusBadge}
          role="img"
          aria-label={statusTitle}
          title={statusTitle}
        >
          <StatusGlyph status={railStatus} />
        </span>
      )}

      {!isCompact && (
        <>
          {/* Mini robot face */}
          <div className={styles.switcherMiniRobotFace}>
            <div className={styles.switcherMiniRobotEyes}>
              <div className={styles.switcherMiniRobotEye} />
              <div className={styles.switcherMiniRobotEye} />
            </div>
            <div className={styles.switcherMiniRobotMouth} />
          </div>
          {/* Status dot */}
          <div className={styles.switcherMiniRobotDot} />
        </>
      )}

      {/* Sequence badge: the rail puts it at the head of the title's line (Dec 22 2026), elsewhere it is a corner ring. */}
      {index > 0 && !showSummary && <span className={styles.sessionTabIndex}>{index}</span>}

      {/* Text info. The rail is two lines (Dec 22 2026): number and a one-line title, then status · room · time. */}
      {showSummary ? (
        <div className={styles.railHead}>
          {index > 0 && <span className={`${styles.sessionTabIndex} ${styles.railIndex}`}>{index}</span>}
          {titleNode}
        </div>
      ) : titleNode}
      {showSummary && (
        <div className={styles.railSummary}>
          {/* The badge carries the status's name; these words are for the eye. */}
          <span className={styles.railStatus} aria-hidden="true">{summary}</span>
          {roomPath && roomPathNode(roomPath, styles.railRoom)}
          {session.lastActivityAt > 0 && (
            <time className={styles.railTime}>
              {new Date(session.lastActivityAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
            </time>
          )}
        </div>
      )}
      {roomPath && !showSummary && roomPathNode(roomPath, styles.sessionTabRoomPath)}
      {/* A task a central handed this session that is not over (server/mcp): the task id alone in a compact card. */}
      <WorkerBadge sessionId={session.sessionId} compact={isCompact} className={styles.sessionTabWorker} />
      {label && isCompact && (
        <span
          className={styles.sessionTabLabelDot}
          style={{ background: labelColor(label), boxShadow: `0 0 4px ${labelColor(label)}` }}
          title={`Label: ${label}`}
          aria-label={`Label: ${label}`}
        />
      )}
      {label && !isCompact && (
        <LabelChip name={label} color={labelColor(label)} small />
      )}
      {!isCompact && showProject && (
        <div className={styles.sessionTabProject}>{session.projectName}</div>
      )}
      {!isCompact && badge && (
        <div className={styles.sessionTabBadge}>{badge}</div>
      )}
    </button>
    </Tooltip>
  );
  // Kill (Dec 15 2026): moved here from the title's icon row, on every card that still runs.
  const canKill = session.status !== 'ended';
  const pinLabel = session.pinned ? 'Unpin session' : 'Pin session';

  // RECENT's Put down (Nov 24 2026) and Kill: their own buttons BESIDE the card's, never inside it (a button may not
  // hold a button, and the card's peek would open over this hint). The host is the card's box: absolute, so showing
  // a control on hover or focus moves nothing in the row before a click lands.
  return (
    <div className={`${styles.sessionTabPutDownHost}${isCurrent ? ` ${styles.sessionTabHostCurrent}` : ''}${canPutDown ? ` ${styles.sessionTabHostPutDown}` : ''}`}>
      {card}
      <Tooltip label={pinLabel} placement="top" triggerClassName={styles.sessionTabPinSlot}>
        <button type="button" aria-label={pinLabel} aria-pressed={!!session.pinned}
          className={`${styles.sessionTabPin}${session.pinned ? ` ${styles.pinned}` : ''}`}
          onClick={handlePinClick}>
          <PinIcon filled={!!session.pinned} />
        </button>
      </Tooltip>
      {canPutDown && (
        <Tooltip {...tooltips.recentPutDown} placement="top" triggerClassName={styles.sessionTabPutDownSlot}>
          <button
            type="button"
            className={styles.sessionTabPutDown}
            onClick={handlePutDownClick}
            aria-label="Put down from Recent for today"
          >
            <PutDownIcon />
          </button>
        </Tooltip>
      )}
      {canKill && (
        <Tooltip {...tooltips.ctrlKill} placement="top" triggerClassName={styles.sessionTabKillSlot}>
          <button
            type="button"
            className={styles.sessionTabKill}
            onClick={handleKillClick}
            // Not the title in the name: a card is found by its title, and this button sits right after it.
            aria-label={tooltips.ctrlKill.label}
            data-testid="session-tab-kill"
            data-session-id={session.sessionId}
          >
            <SkullIcon />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
