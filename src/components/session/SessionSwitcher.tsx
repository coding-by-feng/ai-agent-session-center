/**
 * SessionSwitcher — the session list: the left rail, or the bar across the top of the DetailPanel.
 * It chooses which sessions are listed (search, filters, other computers) and holds the list's own buttons.
 * SessionHeading draws the open session's row, RailFrames the frames, SessionTabCard a card, useRailDrag the moves.
 */
import { useMemo, useCallback, useState, useRef, useEffect } from 'react';
import type { Session } from '@/types';
import { useUiStore } from '@/stores/uiStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { roomsInListOrder } from '@/lib/roomOrder';
import { useT } from '@/stores/languageStore';
import { RECENT_LIMIT } from '@/lib/recentSessions';
import { SESSION_SEARCH_FOCUS_EVENT, stripSessionOrder } from '@/lib/sessionStrip';
import SearchInput from '@/components/ui/SearchInput';
import { useCompletionAttention, useSessionStrip } from '@/hooks/useSessionStrip';
import { IS_LITE } from '@/lib/edition';
import RailAttentionBell from './RailAttentionBell';
import RailCallsButton from '@/components/voice/RailCallsButton';
import RailCallsFrame from '@/components/voice/RailCallsFrame';
import SessionViewMenu from './SessionViewMenu';
import NewButton from './NewButton';
import IconButton from '@/components/ui/IconButton';
import { ExpandRailIcon } from '@/components/ui/icons';
import { useShortcutStore } from '@/stores/shortcutStore';
import { keyComboToGlyphs } from '@/lib/shortcutKeys';
import chipStyles from '@/styles/modules/Chip.module.css';
import { isPopoutWindow } from '@/lib/windowRole';
import RemoteComputerFrames from './RemoteComputerFrames';
import ComputerScopeRow from './ComputerScopeRow';
import RailTagCloud from './RailTagCloud';
import { projectTagChips, railFilterNames, roomTagChips } from '@/lib/railTags';
import { frameSwitchItems, orderSwitchItems } from '@/lib/sessionSwitchItems';
import { useRemoteStripData } from '@/hooks/useRemoteStripData';
import { useComputerFilterStore } from '@/stores/remoteChecksStore';
import { buildRemoteFrames, resolveComputerFilter, showsLocal } from '@/lib/remoteStrip';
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

  // Dec 19 2026: in the rail PINNED and RECENT show their cards under their room (builtinFrameGroups.ts).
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

  return (
    <div className={`${styles.switcherBar}${isVertical ? ` ${styles.switcherBarVertical}` : ''}`}>
      <SessionHeading
        session={currentSession}
        index={currentIndex}
        isVertical={isVertical}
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
        <div className={`${styles.sessionTabStrip}${drag.rooms.draggingId || drag.pinned.draggingId ? ` ${styles.roomDragActive}` : ''}`}>
          {!isVertical && stripSearchBox}
          {searching && matchedSessions.length === 0 && (
            <p className={styles.stripSearchEmpty}>
              No session matches “{stripQuery.trim()}”{noMatchScope}.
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
              roomsListed={roomsListed}
              mixedRecent={mixedRecent}
              recentHasMore={recentHasMore}
              recentPutDown={recentPutDown}
              computerFilter={computerFilter}
              searching={searching}
              isVertical={isVertical}
              drag={drag}
              onSwitch={handleSwitch}
            />
          )}
          <RemoteComputerFrames frames={remoteFrames} vertical={isVertical} divider={showLocalSessions} />
        </div>
      )}
      </div>
    </div>
  );
}

