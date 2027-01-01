/**
 * SessionSwitcher — the session list: the left rail, or the bar across the top of the DetailPanel.
 * It chooses which sessions are listed (search, filters, other computers) and holds the list's own buttons.
 * SessionHeading draws the open session's row, RailFrames the frames, SessionTabCard a card, useRailDrag the moves.
 */
import { useMemo, useCallback, useState, useRef, useEffect } from 'react';
import type { Session } from '@/types';
import type { RemoteSessionSummary } from '@/types/electron';
import { useSessionOnScreen } from '@/hooks/useSessionOnScreen';
import { useUiStore } from '@/stores/uiStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { roomsInListOrder } from '@/lib/roomOrder';
import { useT } from '@/stores/languageStore';
import { isActiveStatus } from '@/lib/activeNow';
import { SESSION_SEARCH_FOCUS_EVENT, stripSessionOrder } from '@/lib/sessionStrip';
import SearchInput from '@/components/ui/SearchInput';
import { useCompletionAttention, useSessionStrip } from '@/hooks/useSessionStrip';
import { useFinishedCleared } from '@/hooks/useFinishedSeen';
import { useFlashingSessions } from '@/hooks/useFlashingSessions';
import { isListedSession } from '@/lib/sessionSort';
import { unseenFinishIds } from '@/lib/attentionInbox';
import { useAttentionStore } from '@/stores/attentionStore';
import { IS_LITE } from '@/lib/edition';
import PanelButtons from './PanelButtons';
import RailAttentionBell from './RailAttentionBell';
import StopFlashingButton from './StopFlashingButton';
import RailCallsButton from '@/components/voice/RailCallsButton';
import RailCallsFrame from '@/components/voice/RailCallsFrame';
import SessionViewMenu from './SessionViewMenu';
import RailViewSwitch from './RailViewSwitch';
import NewButton from './NewButton';
import IconButton from '@/components/ui/IconButton';
import { ExpandRailIcon } from '@/components/ui/icons';
import { useShortcutStore } from '@/stores/shortcutStore';
import { keyComboToGlyphs } from '@/lib/shortcutKeys';
import { isPopoutWindow } from '@/lib/windowRole';
import RemoteComputerFrames from './RemoteComputerFrames';
import ComputerScopeRow from './ComputerScopeRow';
import RailTagCloud from './RailTagCloud';
import RemoteTagCloud from './RemoteTagCloud';
import { showRemoteSession } from './showRemoteSession';
import { useComputerControlStore, type ComputerControl } from '@/stores/computerControlStore';
import { useRemoteTagFilter } from '@/stores/remoteRailStore';
import { remoteRooms, remoteSession, remoteTags } from '@/lib/remoteSessions';
import { remoteStripItems } from '@/lib/remoteStripItems';
import { projectTagChips, railFilterNames, roomTagChips } from '@/lib/railTags';
import { frameSwitchItems, orderSwitchItems } from '@/lib/sessionSwitchItems';
import { useRemoteStripData } from '@/hooks/useRemoteStripData';
import { useComputerFilterStore } from '@/stores/remoteChecksStore';
import { buildRemoteFrames, resolveComputerFilter, showsLocal, type RemoteFrame } from '@/lib/remoteStrip';
import chipStyles from '@/styles/modules/Chip.module.css';
import styles from '@/styles/modules/DetailPanel.module.css';
import SessionHeading from './SessionHeading';
import RailFrames from './RailFrames';
import { useRailDrag } from './useRailDrag';

interface Props {
  currentSession: Session;
  sessions: Map<string, Session>;
  onSwitch: (sessionId: string) => void;
  statusLabel?: string;
  duration?: string;
  isDisconnected?: boolean;
  onClose?: () => void;
  /** The list has its own column beside the open session (DetailPanel): the panel's buttons lead its heading. */
  wideRail?: boolean;
  controls?: React.ReactNode;
  model?: string;
}

const NO_SUMMARIES: readonly RemoteSessionSummary[] = [];
const NO_CONTROL: Readonly<Record<string, ComputerControl>> = {};

/** Enter in the search box while another computer is shown: its first match, in drawn order, that is not already open. */
function openRemoteMatch(frame: RemoteFrame | undefined, control: ComputerControl | undefined, vertical: boolean): void {
  if (!frame) return;
  const now = Date.now();
  const rows = control?.rows ?? {};
  const ui = useUiStore.getState();
  const items = remoteStripItems({
    sessions: frame.sessions.map((s) => remoteSession(s, rows[s.id] ?? null, now)),
    rooms: vertical ? remoteRooms(rows, control?.rooms) : [],
    mode: vertical ? ui.sessionSortMode : 'activity',
    projectOrder: ui.projectOrder, recentOrder: ui.recentRoomOrder, builtins: false, now,
  });
  const { shown } = useRemoteViewStore.getState();
  const openId = shown?.computerId === frame.id ? shown.sessionId : null;
  const target = stripSessionOrder(items).find((id) => id !== openId);
  if (target) showRemoteSession(frame.id, frame.name, target);
}

export default function SessionSwitcher({
  currentSession, sessions, onSwitch,
  statusLabel, duration, isDisconnected,
  onClose, wideRail = false,
  controls, model,
}: Props) {
  // Sessions that finished work (transitioned to "waiting") but haven't been viewed
  const t = useT();
  const [finishedHere, acknowledgeAttention] = useCompletionAttention(sessions, currentSession.sessionId);
  // And those the Mac's record says nobody has looked at (Dec 29 2026): the bell's Finished list and the cards agree,
  // also after a reload, when this window saw none of them finish.
  const records = useAttentionStore((s) => s.records);
  const seenId = useSessionOnScreen(currentSession.sessionId);
  const attentionIds = useMemo(
    () => new Set([...finishedHere, ...unseenFinishIds(records)].filter((id) => id !== seenId)),
    [finishedHere, records, seenId],
  );

  // Seen or cleared on another device, or from the bell: its ✓ goes here too.
  useFinishedCleared(null, acknowledgeAttention);

  // Every card of this computer that glows, folded or filtered out too (Dec 30 2026): what ✓✓ stops.
  const listed = useMemo(() => [...sessions.values()].filter(isListedSession), [sessions]);
  const flashing = useFlashingSessions(listed, {
    openId: currentSession.sessionId,
    finishedUnseen: useCallback((s: Session) => attentionIds.has(s.sessionId), [attentionIds]),
  });
  const seenHere = useCallback((s: Session) => acknowledgeAttention(s.sessionId), [acknowledgeAttention]);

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
  const cardsInRail = useUiStore((s) => s.cardDisplayMode === 'card');
  const navPosition = useUiStore((s) => s.navPosition);
  const toggleNavPosition = useUiStore((s) => s.toggleNavPosition);
  const maximized = useUiStore((s) => s.maximized);
  const toggleMaximized = useUiStore((s) => s.toggleMaximized);
  const navRailCollapsed = useUiStore((s) => s.navRailCollapsed);
  const toggleNavRailCollapsed = useUiStore((s) => s.toggleNavRailCollapsed);
  const sessionSortMode = useUiStore((s) => s.sessionSortMode);
  const setSessionSortMode = useUiStore((s) => s.setSessionSortMode);
  const recentRoomOrder = useUiStore((s) => s.recentRoomOrder);
  // Vertical rail only when docked-left AND not maximized
  // (maximizing always collapses the nav to the slim top bar).
  const isVertical = navPosition === 'left' && !maximized;
  // Folded-to-a-sliver state only applies to the left rail.
  const isRailCollapsed = isVertical && navRailCollapsed;
  const allRooms = useRoomStore((s) => s.rooms);

  const selectedRoomIds = useUiStore((s) => s.selectedRoomIds);
  const toggleRoomFilter = useUiStore((s) => s.toggleRoomFilter);
  const clearRoomFilter = useUiStore((s) => s.clearRoomFilter);
  // The rail tag cloud's project filter (Dec 24 2026); Full only, as the cloud is.
  const selectedProjectKeys = useUiStore((s) => s.selectedProjectKeys);
  const projectFilterCount = IS_LITE ? 0 : selectedProjectKeys.size;
  // The room filter, the view switch, the status legend, density, dock and
  // maximize live in one labelled View menu (SessionViewMenu, AASC-11).

  // The list itself (numbers, room filter, ACTIVE NOW, the view's frames) is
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
    recentPutDown,
  } = useSessionStrip(sessions, currentSession.sessionId, stripQuery);

  // Other computers' shared sessions, after this computer's frames (Nov 29 2026). Full only, main window only, and
  // asked only while the list is on screen.
  const remote = useRemoteStripData(!IS_LITE && !maximized && !isPopoutWindow());
  const storedComputerFilter = useComputerFilterStore((s) => s.filter);
  const setComputerFilter = useComputerFilterStore((s) => s.setFilter);
  const remoteComputers = useMemo(() => remote.computers.filter((c) => c.status === 'active'), [remote.computers]);
  const computerFilter = resolveComputerFilter(storedComputerFilter, remoteComputers.map((c) => c.id));
  const showLocalSessions = showsLocal(computerFilter);
  // The one other computer shown alone. Its rows are read here for its chips; the others' only while a search reads them.
  const aloneId = showLocalSessions ? null : computerFilter.slice('computer:'.length);
  const remoteControl = useComputerControlStore((s) => (aloneId !== null || searching ? s.byComputer : NO_CONTROL));
  const aloneChosen = useRemoteTagFilter(aloneId ?? '');
  const railProjectOrder = useUiStore((s) => s.projectOrder);
  const aloneChecked = aloneId === null ? undefined : remote.checks[aloneId]?.sessions;
  const aloneControl = aloneId === null ? undefined : remoteControl[aloneId];
  const aloneTags = useMemo(
    // No chips in the top bar, so nothing filters there.
    () => remoteTags(aloneChecked ?? NO_SUMMARIES, isVertical ? aloneControl : undefined, aloneChosen, railProjectOrder, aloneControl?.at ?? 0),
    [aloneChecked, isVertical, aloneControl, aloneChosen, railProjectOrder],
  );
  const remoteFrames = useMemo(() => {
    const frames = buildRemoteFrames(remoteComputers, remote.checks, computerFilter, stripQuery, (id) => remoteControl[id]?.rows);
    if (aloneId === null) return frames;
    const shown = new Set(aloneTags.shown.map((s) => s.id));
    return frames.map((f) => ({ ...f, sessions: f.sessions.filter((s) => shown.has(s.id)) }));
  }, [remoteComputers, remote.checks, computerFilter, stripQuery, remoteControl, aloneId, aloneTags]);

  // Active now lists other computers' sessions too, each naming its computer. By created, they follow this computer's: a
  // remote summary has no creation time.
  const mixedRecent = useMemo(() => {
    if (computerFilter !== 'all' || searching) return null;
    const peers = frameSwitchItems(remoteFrames).filter(({ session }) => isActiveStatus(session.status));
    if (!peers.length) return null;
    const own = (localItems.find((item) => item.type === 'recent')?.sessions ?? [])
      .map((session) => ({ kind: 'local' as const, session }));
    return recentRoomOrder === 'created'
      ? [...own, ...orderSwitchItems(peers, Number.MAX_SAFE_INTEGER)]
      : orderSwitchItems([...own, ...peers], Number.MAX_SAFE_INTEGER);
  }, [computerFilter, searching, recentRoomOrder, remoteFrames, localItems]);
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

  // Dec 19 2026: in the rail PINNED and ACTIVE NOW show their cards under their room (builtinFrameGroups.ts).
  const roomsListed = useMemo(() => roomsInListOrder(allRooms), [allRooms]);
  const drag = useRailDrag({ items: tabRenderItems, rooms: roomsListed, isVertical, searching });

  const toggleRoom = useCallback((roomId: string) => {
    toggleRoomFilter(roomId);
  }, [toggleRoomFilter]);

  // Enter opens the first match that is not already open (so Enter again goes
  // back: two matches toggle); Escape clears the box, then leaves it.
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // An IME's Enter commits a candidate and its Escape cancels one (pinyin, kana):
    // Chromium flags it isComposing, WebKit only keyCode 229. Same guard as TerminalSearchBar.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      if (!searching) return;
      e.preventDefault();
      if (aloneId !== null) {
        openRemoteMatch(remoteFrames[0], remoteControl[aloneId], isVertical);
        return;
      }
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
  const matchCount = aloneId === null ? matchedSessions.length : remoteFrames[0]?.sessions.length ?? 0;
  const searchedCount = aloneId === null ? filteredSessions.length : aloneTags.shown.length;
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
          <span aria-hidden="true">{matchCount}/{searchedCount}</span>
          <span className={chipStyles.srOnly}>
            {matchCount} of {searchedCount} sessions match
          </span>
        </span>
      )}
      {!IS_LITE && showLocalSessions && (
        <StopFlashingButton flashing={flashing} onSeen={seenHere} onDone={() => searchInputRef.current?.focus()} />
      )}
    </div>
  );

  // ── Folded left rail: a thin strip with just the expand affordance + count ──
  if (isRailCollapsed) {
    const activeCount = activeSessionIds.size;
    return (
      <div className={`${styles.switcherBar} ${styles.switcherBarVertical} ${styles.switcherBarCollapsed}`} data-session-list="rail">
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

  // ✎ Rename and ☠ Kill (Dec 16 2026): beside the name in the top bar; in the rail, on the usage line before the
  // panel's own buttons (Dec 17 2026). Kill is set apart from Rename by a fixed gap, never pushed to an edge.
  const railBell = isVertical && !IS_LITE && !isPopoutWindow();
  const listActions = (
    <>
      {/* List or Card (Dec 27 2026): the rail only; the top bar always draws cards. */}
      {isVertical && <RailViewSwitch />}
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

  return (
    <div className={`${styles.switcherBar}${isVertical ? ` ${styles.switcherBarVertical}` : ''}`}>
      <SessionHeading
        session={currentSession}
        index={currentIndex}
        isVertical={isVertical}
        wideRail={wideRail}
        statusLabel={statusLabel}
        duration={duration}
        isDisconnected={isDisconnected}
        onClose={onClose}
        controls={controls}
        model={model}
        listActions={listActions}
      />

      <div className={styles.sessionRail}>
      {isVertical && (
        <div className={styles.railHeading}>
          <strong className={chipStyles.srOnly}>{t('phone.tab.sessions')}</strong>
          {wideRail && <PanelButtons onMinimize={onClose} />}
          {listActions}
        </div>
      )}
      {/* ── Search box ── the rail's own row, above the scrolling list. The top
          bar has no row to spare: there it leads the strip (stickily). */}
      {!maximized && (filteredSessions.length > 0 || aloneId !== null) && isVertical && stripSearchBox}

      {/* ── Computers shown ── All · This Mac · each other computer (plan Part B, Dec 19 2026). */}
      {!maximized && remoteComputers.length > 0 && (
        <ComputerScopeRow computers={remoteComputers} checks={remote.checks} filter={computerFilter} onChange={setComputerFilter} />
      )}

      {/* ── Rail tag cloud ── a chip per room and per project, with counts (Dec 24 2026). Left rail, Full only (the
          component draws nothing in Lite). It counts this computer's sessions; while another computer alone is
          shown, that computer's (Dec 25 2026). */}
      {!maximized && isVertical && (aloneId === null
        ? <RailTagCloud sessions={sortedSessions} />
        : <RemoteTagCloud computerId={aloneId} roomChips={aloneTags.roomChips} projectChips={aloneTags.projectChips} />)}

      {/* ── Session tab strip ── (hidden when the panel is maximized) */}
      {!maximized && (filteredSessions.length > 0 || remoteFrames.length > 0 || aloneId !== null) && (
        <div data-session-list="rail" className={`${styles.sessionTabStrip}${isVertical && cardsInRail ? ` ${styles.railCards}` : ''}${drag.rooms.draggingId || drag.pinned.draggingId ? ` ${styles.roomDragActive}` : ''}`}>
          {!isVertical && stripSearchBox}
          {searching && matchCount === 0 && (aloneId !== null || remoteFrames.length === 0) && (
            <p className={styles.stripSearchEmpty}>
              No session matches “{stripQuery.trim()}”{aloneId === null ? noMatchScope : ` on ${remoteComputers.find((c) => c.id === aloneId)?.name ?? 'that computer'}`}.
            </p>
          )}
          {/* CALLS (Dec 24 2026): this window's voice calls, at the top while there is one (it hides itself otherwise). */}
          {railBell && <RailCallsFrame />}
          {showLocalSessions && (
            <RailFrames
              items={tabRenderItems}
              sessions={sessions}
              currentId={currentSession.sessionId}
              indexOf={sessionIndexMap}
              attentionIds={attentionIds}
              mixedRecent={mixedRecent}
              recentPutDown={recentPutDown}
              computerFilter={computerFilter}
              searching={searching}
              isVertical={isVertical}
              drag={drag}
              onSwitch={handleSwitch}
            />
          )}
          <RemoteComputerFrames frames={remoteFrames} vertical={isVertical} divider={showLocalSessions} searching={searching} />
        </div>
      )}
      </div>
    </div>
  );
}

