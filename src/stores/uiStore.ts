import { create } from 'zustand';
import type { RecentOrder } from '@/lib/recentSessions';
import { LIVE_HINT_STORAGE_KEY } from '@/lib/liveHint';
import {
  loadCallFocusExpanded, loadCallFocusOpen, loadCallFocusView, saveCallFocusExpanded, saveCallFocusOpen, saveCallFocusView,
  loadRailCallsExpanded, saveRailCallsExpanded,
  type CallFocusView,
} from '@/lib/voice/callFocusPrefs';

/** Modal id for the room "kill all sessions" confirm dialog. Defined here (not
 *  in the modal component) so `openRoomKill` can reference it without a store↔
 *  component import cycle; the modal and DetailPanel import it from the store. */
export const ROOM_KILL_MODAL_ID = 'room-kill-confirm';
/** The header memory chip's "Sessions to close" list (CloseSuggestionsModal). */
export const CLOSE_SUGGESTIONS_MODAL_ID = 'close-suggestions';

/** Modal id for the kill confirm a LIVE board card opens. Its own id, not the
 *  panel's `KILL_MODAL_ID`: the board names its session in
 *  `sessionKillTargetId`, and it stays mounted under an open panel, so on one
 *  id the panel's skull would draw the dialog twice (the panel's and the board's). */
export const SESSION_KILL_MODAL_ID = 'session-kill-confirm';

/** Where `queuePanelCollapsed` persists: the key QueueTab used while the flag was
 *  its own local state, so a stored choice survives the move. */
export const QUEUE_PANEL_COLLAPSED_KEY = 'queue-panel-collapsed';

interface PendingFileOpen {
  filePath: string;
  projectPath: string;
  /** An absolute path outside the session's folder (linkTarget): the session folder whose PROJECT tab opens it. */
  hostProjectPath?: string;
  /** The target is a folder (Nov 18 2026): the PROJECT tab opens at it, no file. */
  kind?: 'dir';
}

export interface PendingFileChooser {
  filePath: string;
  projectPath: string;
  /** Viewport coordinates the chooser popover anchors to (click position). */
  anchor: { x: number; y: number };
  /** See PendingFileOpen.hostProjectPath. */
  hostProjectPath?: string;
  /** See PendingFileOpen.kind. */
  kind?: 'dir';
}

/** The left rail's look (Dec 27 2026; three card sizes before): one line per session, or a two-line card. The top bar always draws cards. */
export type CardDisplayMode = 'card' | 'list';

/** Prompt Queue (QueueTab) layout: 'list' (the original row layout) or 'card'
 *  (a wrapping grid, the default since Aug 2026). Both drag to reorder with the
 *  same grip; a carried card moves both ways (Oct 22 2026) and ▲/▼ remain. */
export type QueueViewMode = 'list' | 'card';

/** RESOURCES → Projects layout (Oct 29 2026): a wrapping grid of cards (the
 *  default) or the original rows. The same facts and one action either way. */
export type ProjectViewMode = 'list' | 'card';

/** Where the DetailPanel session-navigation bar sits: a horizontal strip on top
 *  (default) or a vertical rail down the left side (reclaims vertical space). */
export type NavPosition = 'top' | 'left';

/** How the session strip is grouped and ordered:
 *  - 'room'     (default) — room-coloured frames, sessions ordered by status.
 *  - 'activity'           — no room frames at all; one flat list, most recently
 *                           active first. Answers "what did I touch last?".
 *  - 'project'            — one frame per project directory instead of per room,
 *                           each with buttons to start a new Claude / Codex
 *                           session there. Answers "what is running in X?". */
export type SessionSortMode = 'room' | 'activity' | 'project';

/** How the LIVE board orders its cards: 'status' (default; the rail's order),
 *  or grouped under a heading per 'room' or per 'project'. The board's own
 *  choice, apart from the strip's SessionSortMode, so changing one never moves
 *  the other. */
export type LiveBoardSort = 'status' | 'room' | 'project';

export type SettingsTab = 'account' | 'appearance' | 'sound' | 'hooks' | 'central' | 'translation' | 'shortcuts' | 'advanced';
/** The User Center's pages: its overview, and what a row or "Add a device" opens. */
export type UserCenterView = 'home' | 'computer' | 'teams' | 'sync' | 'add';

export interface WorkspaceLoadState {
  active: boolean;
  total: number;
  done: number;
  currentTitle: string;
}

/** The rail tag cloud's rows (RailTagCloud): open past the two-line fold or not. */
export interface RailTagsOpen {
  rooms: boolean;
  projects: boolean;
}

interface UiState {
  activeModal: string | null;
  /** Room whose sessions the room-kill confirm modal targets. Set alongside
   *  activeModal by openRoomKill; cleared by closeModal. `openModal` carries no
   *  payload, so the target rides here rather than in activeModal. */
  roomKillTargetId: string | null;
  /** The session a LIVE board card's kill confirm targets. Set alongside
   *  activeModal by openSessionKill; cleared by closeModal. */
  sessionKillTargetId: string | null;
  /** The folder the new-session form opens with (the phone's folder browser, AASC-54).
   *  Set by openNewSession; cleared by closeModal. */
  newSessionDir: string | null;
  detailPanelOpen: boolean;
  detailPanelMinimized: boolean;
  pendingFileOpen: PendingFileOpen | null;
  pendingFileChooser: PendingFileChooser | null;
  cardDisplayMode: CardDisplayMode;
  /** Prompt Queue layout. Persisted to localStorage['queue-view-mode']. */
  queueViewMode: QueueViewMode;
  /** RESOURCES → Projects layout. Persisted to localStorage['projects-view-mode']. */
  projectViewMode: ProjectViewMode;
  /** DetailPanel nav-bar position: 'top' (default) or 'left' rail. Persisted. */
  navPosition: NavPosition;
  /** Maximize mode: hide the detail panel's own session-chip strip for more
   *  terminal space (the global Header + NavBar are already hidden whenever a
   *  detail panel is in view — see AppLayout `hideTopBars`). Ephemeral (not
   *  persisted) so a reload returns to the normal panel layout. */
  maximized: boolean;
  /** Collapse the left-docked session rail to a thin strip (showing only an
   *  expand affordance + active-session count), reclaiming horizontal space for
   *  the content. Only takes effect when navPosition === 'left' && !maximized.
   *  Persisted to localStorage['nav-rail-collapsed']. */
  navRailCollapsed: boolean;
  /** Is the rail's built-in ACTIVE NOW frame folded? That frame is not a Room, so
   *  this cannot live on room.collapsed. Persisted to
   *  localStorage['recent-room-collapsed']. */
  recentRoomCollapsed: boolean;
  /** Is the built-in FINISHED frame folded (Jan 2 2027)? Persisted to localStorage['finished-room-collapsed']. */
  finishedRoomCollapsed: boolean;
  /** ACTIVE NOW's order (Dec 18 2026): last work first, or newest created first. Same sessions either way. */
  recentRoomOrder: RecentOrder;
  /** Is the PINNED frame folded? Persisted to localStorage['pinned-room-collapsed']. */
  pinnedRoomCollapsed: boolean;
  /** The rail's PINNED as one flat list (the default) instead of cards under room rows (Dec 22 2026). Persisted to
   *  localStorage['pinned-room-flat'] as '1' / '0'. */
  pinnedRoomFlat: boolean;
  /** Is the CENTRAL frame (every central session, server/mcp) folded?
   *  Persisted to localStorage['central-room-collapsed']. */
  centralRoomCollapsed: boolean;
  /** The "go to session #" box (SessionJumpOverlay) is open. Not persisted. */
  sessionJumpOpen: boolean;
  /** Session strip grouping/ordering. Persisted to localStorage['session-sort-mode'].
   *  'activity' flattens the room frames away, 'project' swaps them for project
   *  frames — see SessionSortMode. */
  sessionSortMode: SessionSortMode;
  /** LIVE board card order. Persisted to localStorage['live-board-sort']. */
  liveBoardSort: LiveBoardSort;
  /** Project frames the user has folded, by `projectKey` (host|path). Project
   *  frames are not Rooms, so there is no room.collapsed to keep this on.
   *  Persisted to localStorage['collapsed-projects'] as a JSON array. */
  collapsedProjects: Set<string>;
  /** Folded room / sub-room rows inside the PINNED frame (Dec 19 2026), as `pinned:<roomId>`
   *  (`ungrouped` for that row). Apart from the rooms' own frame folds. This device only:
   *  localStorage['frame-group-folds'] as a JSON array. */
  frameGroupFolds: Set<string>;
  /** Project frames' order, by `projectKey`, once one was dragged or ▲▼-moved (Dec 3 2026);
   *  unmoved ones follow alphabetically (`orderProjectGroups`). This device only:
   *  localStorage['project-order']. */
  projectOrder: string[];
  workspaceLoad: WorkspaceLoadState;
  /** Room filter: persisted across session switches */
  selectedRoomIds: Set<string>;
  /** Project filter (the rail tag cloud, Dec 24 2026), by `projectKey` (host|path). Several = any of them; with a
   *  room filter both must match. Persisted to localStorage['project-filter'] as a JSON array. */
  selectedProjectKeys: Set<string>;
  /** Which rail tag cloud rows are open past their one-line fold. This device only (RAIL_TAGS_OPEN_KEY). */
  railTagsOpen: RailTagsOpen;
  /** The LIVE board's one-time tip has been retired on this device (lib/liveHint.ts).
   *  Persisted to localStorage['live-hint-dismissed']. */
  liveHintDismissed: boolean;
  /** The workspace auto-load has not decided yet whether to restore. Mirrors
   *  workspaceSnapshot's module flag (`setRestorePending`) for React: true from
   *  boot until useWorkspaceAutoLoad resolves, so the LIVE page does not say
   *  "No agent sessions yet" just before a restore re-creates them. */
  workspaceRestorePending: boolean;
  /** The docked queue (the strip under the terminal, and the QUEUE tab) is folded
   *  to its header. Shared, not local, because DetailPanel's TerminalContent sizes
   *  the strip's row from it — collapsed, the row drops to the header and the
   *  terminal gets the height — and both QueueTab mounts must agree. The float
   *  window ignores it. Persisted to localStorage['queue-panel-collapsed'];
   *  collapsed when nothing is stored. */
  queuePanelCollapsed: boolean;
  /** Lite's click on the queue strip, for one session. Never stored: Full reads the flag above on the
   *  same port, so Lite must not write it. See useQueueStripCollapsed. */
  queueStripChoice: { sessionId: string; collapsed: boolean; hadQueued: boolean } | null;
  /** The AI popup record a saved highlight or ✦ Explain asked this session's AI POPUPS tab to open.
   *  `fresh` until the tab has opened it, once per click: the tab remounts on every visit. */
  focusedAiPopup: { sessionId: string; uuid: string; fresh: boolean } | null;
  /** The calls focus panel fills the window (Dec 24 2026, Full only; voice-ui-spec Part 5). Kept across reloads. */
  callFocusOpen: boolean;
  /** Its view: call avatars (2D, the default), the 3D scene, or a list. Kept across reloads. */
  callFocusView: CallFocusView;
  /** Level-3 sessions whose "+N more" was opened in it. Kept across reloads. */
  callFocusExpanded: ReadonlySet<string>;
  /** The rail CALLS frame's "+N paused" is open. Kept across reloads. */
  railCallsExpanded: boolean;

  openModal: (modalId: string) => void;
  /** The Settings tab in view: the one last used opens again. */
  settingsTab: SettingsTab;
  setSettingsTab: (tab: SettingsTab) => void;
  /** Which page of the User Center (Settings › Account) shows. */
  userCenterView: UserCenterView;
  setUserCenterView: (view: UserCenterView) => void;
  /** Opens Settings on the User Center: the ☁ buttons, the header panel and old Machines links (Dec 28 2026). */
  openUserCenter: (view?: UserCenterView) => void;
  /** Open the room-kill confirm modal targeting a specific room. */
  openRoomKill: (roomId: string) => void;
  /** Open the kill confirm for one session, from its LIVE board card. */
  openSessionKill: (sessionId: string) => void;
  /** Open the new-session form, with `workingDir` in its folder field when given. */
  openNewSession: (workingDir?: string | null) => void;
  closeModal: () => void;
  setDetailPanelOpen: (open: boolean) => void;
  minimizeDetailPanel: () => void;
  restoreDetailPanel: () => void;
  openFileInProject: (filePath: string, projectPath: string, hostProjectPath?: string, kind?: 'dir') => void;
  clearPendingFileOpen: () => void;
  openFileChooser: (
    filePath: string,
    projectPath: string,
    anchor: { x: number; y: number },
    hostProjectPath?: string,
    kind?: 'dir',
  ) => void;
  clearFileChooser: () => void;
  setCardDisplayMode: (mode: CardDisplayMode) => void;
  setQueueViewMode: (mode: QueueViewMode) => void;
  setProjectViewMode: (mode: ProjectViewMode) => void;
  setNavPosition: (pos: NavPosition) => void;
  toggleNavPosition: () => void;
  setMaximized: (on: boolean) => void;
  toggleMaximized: () => void;
  setNavRailCollapsed: (on: boolean) => void;
  toggleNavRailCollapsed: () => void;
  toggleRecentRoomOrder: () => void;
  toggleRecentRoomCollapsed: () => void;
  toggleFinishedRoomCollapsed: () => void;
  togglePinnedRoomCollapsed: () => void;
  togglePinnedRoomFlat: () => void;
  toggleCentralRoomCollapsed: () => void;
  openSessionJump: () => void;
  closeSessionJump: () => void;
  setSessionSortMode: (mode: SessionSortMode) => void;
  setLiveBoardSort: (sort: LiveBoardSort) => void;
  toggleProjectCollapsed: (projectKey: string) => void;
  toggleFrameGroupFold: (key: string) => void;
  setProjectOrder: (keys: string[]) => void;
  startWorkspaceLoad: (total: number) => void;
  advanceWorkspaceLoad: (done: number, currentTitle: string) => void;
  finishWorkspaceLoad: () => void;
  toggleRoomFilter: (roomId: string) => void;
  clearRoomFilter: () => void;
  toggleProjectFilter: (key: string) => void;
  clearProjectFilter: () => void;
  setRailTagsOpen: (row: keyof RailTagsOpen, open: boolean) => void;
  dismissLiveHint: () => void;
  setQueuePanelCollapsed: (collapsed: boolean) => void;
  setQueueStripChoice: (choice: { sessionId: string; collapsed: boolean; hadQueued: boolean } | null) => void;
  setFocusedAiPopup: (focus: { sessionId: string; uuid: string } | null) => void;
  markFocusedAiPopupOpened: () => void;
  setCallFocusOpen: (open: boolean) => void;
  setCallFocusView: (view: CallFocusView) => void;
  toggleCallFocusExpanded: (sessionId: string) => void;
  setRailCallsExpanded: (open: boolean) => void;
}

/** Starts as List. A choice saved before Dec 27 2026 carries over: Detailed and Compact are Card, Chips is List. */
function loadCardDisplayMode(): CardDisplayMode {
  try {
    const saved = localStorage.getItem('card-display-mode');
    return saved === 'card' || saved === 'detailed' || saved === 'compact' ? 'card' : 'list';
  } catch {
    return 'list';
  }
}

/**
 * Prompt Queue layout, defaulting to CARD (changed Aug 2026 — was 'list').
 *
 * Written as "explicitly 'list' wins, everything else is card" rather than
 * "'card' wins, else list", so the three cases stay distinct:
 *
 *   absent      → card   (the new default: never toggled, or a fresh install)
 *   'card'      → card
 *   'list'      → list   (an explicit choice, preserved — NOT overridden)
 *
 * `setQueueViewMode` persists both values, so a stored 'list' really does
 * mean the user picked it. Defaulting by flipping the comparison keeps that
 * distinction; special-casing only 'card' would have silently forced everyone
 * who deliberately chose list back onto the new default.
 */
function loadQueueViewMode(): QueueViewMode {
  try {
    return localStorage.getItem('queue-view-mode') === 'list' ? 'list' : 'card';
  } catch {
    // localStorage unavailable (private mode / disabled site data) — fall back
    // to the same default an unset key gets, not the old one.
    return 'card';
  }
}

/** Projects layout: cards unless 'list' was picked (the queue's rule above). */
function loadProjectViewMode(): ProjectViewMode {
  try {
    return localStorage.getItem('projects-view-mode') === 'list' ? 'list' : 'card';
  } catch {
    return 'card';
  }
}

// The session list starts as the left rail (Nov 10 2026); only a saved 'top' puts it on top.
function loadNavPosition(): NavPosition {
  try {
    return localStorage.getItem('nav-position') === 'top' ? 'top' : 'left';
  } catch {
    return 'left';
  }
}

function loadNavRailCollapsed(): boolean {
  try {
    return localStorage.getItem('nav-rail-collapsed') === '1';
  } catch {
    return false;
  }
}

/** An on/off flag stored as '1' / '0'; anything else is off. */
function loadFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** A flag that is on unless the user turned it off (a stored '0'). */
function loadFlagOn(key: string): boolean {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

function saveFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** ACTIVE NOW's order: anything but a stored 'created' is Active. */
const RECENT_ROOM_ORDER_KEY = 'recent-room-order';

function loadRecentRoomOrder(): RecentOrder {
  try {
    return localStorage.getItem(RECENT_ROOM_ORDER_KEY) === 'created' ? 'created' : 'active';
  } catch {
    return 'active';
  }
}

function saveRecentRoomOrder(order: RecentOrder): void {
  try {
    localStorage.setItem(RECENT_ROOM_ORDER_KEY, order);
  } catch {
    /* ignore */
  }
}

function loadQueuePanelCollapsed(): boolean {
  try {
    const stored = localStorage.getItem(QUEUE_PANEL_COLLAPSED_KEY);
    return stored === null ? true : stored === '1';
  } catch {
    return true;
  }
}

function loadSessionSortMode(): SessionSortMode {
  try {
    const stored = localStorage.getItem('session-sort-mode');
    return stored === 'activity' || stored === 'project' ? stored : 'room';
  } catch {
    return 'room';
  }
}

function loadLiveBoardSort(): LiveBoardSort {
  try {
    const stored = localStorage.getItem('live-board-sort');
    return stored === 'room' || stored === 'project' ? stored : 'status';
  } catch {
    return 'status';
  }
}

function loadFrameGroupFolds(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('frame-group-folds') ?? '[]');
    if (Array.isArray(parsed)) return new Set(parsed.filter((key): key is string => typeof key === 'string'));
  } catch {
    /* ignore */
  }
  return new Set();
}

function loadCollapsedProjects(): Set<string> {
  try {
    const raw = localStorage.getItem('collapsed-projects');
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((key): key is string => typeof key === 'string'));
      }
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function saveCollapsedProjects(keys: Set<string>): void {
  try {
    if (keys.size === 0) {
      localStorage.removeItem('collapsed-projects');
    } else {
      localStorage.setItem('collapsed-projects', JSON.stringify([...keys]));
    }
  } catch {
    /* ignore */
  }
}

function loadProjectOrder(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('project-order') ?? '[]');
    if (Array.isArray(parsed)) return parsed.filter((key): key is string => typeof key === 'string');
  } catch {
    /* ignore */
  }
  return [];
}

function saveProjectOrder(keys: string[]): void {
  try {
    if (keys.length === 0) localStorage.removeItem('project-order');
    else localStorage.setItem('project-order', JSON.stringify(keys));
  } catch {
    /* ignore */
  }
}

function loadRoomFilter(): Set<string> {
  try {
    const raw = localStorage.getItem('room-filter');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function saveRoomFilter(ids: Set<string>): void {
  try {
    if (ids.size === 0) {
      localStorage.removeItem('room-filter');
    } else {
      localStorage.setItem('room-filter', JSON.stringify([...ids]));
    }
  } catch {
    /* ignore */
  }
}

function loadProjectFilter(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('project-filter') ?? '[]');
    return Array.isArray(parsed) ? new Set(parsed.filter((k): k is string => typeof k === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveProjectFilter(keys: Set<string>): void {
  try {
    if (keys.size === 0) localStorage.removeItem('project-filter');
    else localStorage.setItem('project-filter', JSON.stringify([...keys]));
  } catch {
    /* ignore — still applies for this visit */
  }
}

/** A new key on Dec 27 2026, when a row went from two lines to one: every row starts folded once. */
const RAIL_TAGS_OPEN_KEY = 'rail-tags-open-1line';

function loadRailTagsOpen(): RailTagsOpen {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RAIL_TAGS_OPEN_KEY) ?? '{}');
    const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    return { rooms: o.rooms === true, projects: o.projects === true };
  } catch {
    return { rooms: false, projects: false };
  }
}

function loadLiveHintDismissed(): boolean {
  try {
    return localStorage.getItem(LIVE_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export const useUiStore = create<UiState>((set) => ({
  activeModal: null,
  settingsTab: 'appearance',
  userCenterView: 'home',
  roomKillTargetId: null,
  sessionKillTargetId: null,
  newSessionDir: null,
  detailPanelOpen: false,
  detailPanelMinimized: false,
  pendingFileOpen: null,
  pendingFileChooser: null,
  cardDisplayMode: loadCardDisplayMode(),
  queueViewMode: loadQueueViewMode(),
  projectViewMode: loadProjectViewMode(),
  navPosition: loadNavPosition(),
  maximized: false,
  navRailCollapsed: loadNavRailCollapsed(),
  recentRoomCollapsed: loadFlag('recent-room-collapsed'),
  finishedRoomCollapsed: loadFlag('finished-room-collapsed'),
  recentRoomOrder: loadRecentRoomOrder(),
  pinnedRoomCollapsed: loadFlag('pinned-room-collapsed'),
  pinnedRoomFlat: loadFlagOn('pinned-room-flat'),
  centralRoomCollapsed: loadFlag('central-room-collapsed'),
  sessionJumpOpen: false,
  sessionSortMode: loadSessionSortMode(),
  liveBoardSort: loadLiveBoardSort(),
  collapsedProjects: loadCollapsedProjects(),
  frameGroupFolds: loadFrameGroupFolds(),
  projectOrder: loadProjectOrder(),
  workspaceLoad: { active: false, total: 0, done: 0, currentTitle: '' },
  selectedRoomIds: loadRoomFilter(),
  selectedProjectKeys: loadProjectFilter(),
  railTagsOpen: loadRailTagsOpen(),
  liveHintDismissed: loadLiveHintDismissed(),
  workspaceRestorePending: true,
  queuePanelCollapsed: loadQueuePanelCollapsed(),
  queueStripChoice: null,
  focusedAiPopup: null,
  callFocusOpen: loadCallFocusOpen(),
  callFocusView: loadCallFocusView(),
  callFocusExpanded: loadCallFocusExpanded(),
  railCallsExpanded: loadRailCallsExpanded(),

  // The gear opens Settings where it was left, and the User Center on its first page.
  openModal: (modalId) => set(modalId === 'settings' ? { activeModal: modalId, userCenterView: 'home' } : { activeModal: modalId }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setUserCenterView: (userCenterView) => set({ userCenterView }),
  openUserCenter: (userCenterView = 'home') => set({ activeModal: 'settings', settingsTab: 'account', userCenterView }),
  openRoomKill: (roomId) => set({ activeModal: ROOM_KILL_MODAL_ID, roomKillTargetId: roomId }),
  openSessionKill: (sessionId) => set({ activeModal: SESSION_KILL_MODAL_ID, sessionKillTargetId: sessionId }),
  // Clear both kill targets too, so a stale id can't leak into the next open.
  openNewSession: (workingDir) => set({ activeModal: 'new-session', newSessionDir: workingDir || null }),
  // Clear the new-session folder too: the next plain open keeps the form's own.
  closeModal: () => set({ activeModal: null, roomKillTargetId: null, sessionKillTargetId: null, newSessionDir: null }),
  setDetailPanelOpen: (open) => set({ detailPanelOpen: open }),
  minimizeDetailPanel: () => set({ detailPanelMinimized: true }),
  restoreDetailPanel: () => set({ detailPanelMinimized: false }),
  openFileInProject: (filePath, projectPath, hostProjectPath, kind) =>
    set({ pendingFileOpen: { filePath, projectPath, ...(hostProjectPath !== undefined ? { hostProjectPath } : {}), ...(kind ? { kind } : {}) } }),
  clearPendingFileOpen: () => set({ pendingFileOpen: null }),
  openFileChooser: (filePath, projectPath, anchor, hostProjectPath, kind) =>
    set({ pendingFileChooser: { filePath, projectPath, anchor, ...(hostProjectPath !== undefined ? { hostProjectPath } : {}), ...(kind ? { kind } : {}) } }),
  clearFileChooser: () => set({ pendingFileChooser: null }),
  setCardDisplayMode: (mode) => {
    try {
      localStorage.setItem('card-display-mode', mode);
    } catch {
      /* ignore */
    }
    set({ cardDisplayMode: mode });
  },
  setQueueViewMode: (mode) =>
    set(() => {
      try {
        localStorage.setItem('queue-view-mode', mode);
      } catch {
        /* ignore */
      }
      return { queueViewMode: mode };
    }),
  setProjectViewMode: (mode) =>
    set(() => {
      try {
        localStorage.setItem('projects-view-mode', mode);
      } catch {
        /* ignore */
      }
      return { projectViewMode: mode };
    }),
  setNavPosition: (pos) =>
    set(() => {
      try {
        localStorage.setItem('nav-position', pos);
      } catch {
        /* ignore */
      }
      return { navPosition: pos };
    }),
  toggleNavPosition: () =>
    set((s) => {
      const next: NavPosition = s.navPosition === 'left' ? 'top' : 'left';
      try {
        localStorage.setItem('nav-position', next);
      } catch {
        /* ignore */
      }
      return { navPosition: next };
    }),
  setMaximized: (on) => set({ maximized: on }),
  toggleMaximized: () => set((s) => ({ maximized: !s.maximized })),
  setNavRailCollapsed: (on) =>
    set(() => {
      try {
        localStorage.setItem('nav-rail-collapsed', on ? '1' : '0');
      } catch {
        /* ignore */
      }
      return { navRailCollapsed: on };
    }),
  toggleNavRailCollapsed: () =>
    set((s) => {
      const next = !s.navRailCollapsed;
      try {
        localStorage.setItem('nav-rail-collapsed', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return { navRailCollapsed: next };
    }),
  toggleRecentRoomCollapsed: () =>
    set((s) => {
      const next = !s.recentRoomCollapsed;
      saveFlag('recent-room-collapsed', next);
      return { recentRoomCollapsed: next };
    }),
  toggleFinishedRoomCollapsed: () =>
    set((s) => {
      const next = !s.finishedRoomCollapsed;
      saveFlag('finished-room-collapsed', next);
      return { finishedRoomCollapsed: next };
    }),
  toggleRecentRoomOrder: () =>
    set((s) => {
      const next: RecentOrder = s.recentRoomOrder === 'created' ? 'active' : 'created';
      saveRecentRoomOrder(next);
      return { recentRoomOrder: next };
    }),
  togglePinnedRoomCollapsed: () =>
    set((s) => {
      const next = !s.pinnedRoomCollapsed;
      saveFlag('pinned-room-collapsed', next);
      return { pinnedRoomCollapsed: next };
    }),
  togglePinnedRoomFlat: () =>
    set((s) => {
      const next = !s.pinnedRoomFlat;
      saveFlag('pinned-room-flat', next);
      return { pinnedRoomFlat: next };
    }),
  toggleCentralRoomCollapsed: () =>
    set((s) => {
      const next = !s.centralRoomCollapsed;
      saveFlag('central-room-collapsed', next);
      return { centralRoomCollapsed: next };
    }),
  openSessionJump: () => set({ sessionJumpOpen: true }),
  closeSessionJump: () => set({ sessionJumpOpen: false }),
  setSessionSortMode: (mode) =>
    set(() => {
      try {
        localStorage.setItem('session-sort-mode', mode);
      } catch {
        /* ignore */
      }
      return { sessionSortMode: mode };
    }),
  setLiveBoardSort: (sort) =>
    set(() => {
      try {
        localStorage.setItem('live-board-sort', sort);
      } catch {
        /* ignore */
      }
      return { liveBoardSort: sort };
    }),
  toggleFrameGroupFold: (key) =>
    set((s) => {
      const next = new Set(s.frameGroupFolds);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem('frame-group-folds', JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return { frameGroupFolds: next };
    }),
  toggleProjectCollapsed: (projectKey) =>
    set((s) => {
      const next = new Set(s.collapsedProjects);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      saveCollapsedProjects(next);
      return { collapsedProjects: next };
    }),
  setProjectOrder: (keys) => {
    const next = [...new Set(keys)];
    saveProjectOrder(next);
    set({ projectOrder: next });
  },
  startWorkspaceLoad: (total) =>
    set({ workspaceLoad: { active: true, total, done: 0, currentTitle: '' } }),
  advanceWorkspaceLoad: (done, currentTitle) =>
    set((s) => ({ workspaceLoad: { ...s.workspaceLoad, done, currentTitle } })),
  finishWorkspaceLoad: () =>
    set({ workspaceLoad: { active: false, total: 0, done: 0, currentTitle: '' } }),
  toggleRoomFilter: (roomId) =>
    set((s) => {
      const next = new Set(s.selectedRoomIds);
      if (next.has(roomId)) next.delete(roomId);
      else next.add(roomId);
      saveRoomFilter(next);
      return { selectedRoomIds: next };
    }),
  clearRoomFilter: () => {
    saveRoomFilter(new Set());
    set({ selectedRoomIds: new Set() });
  },
  toggleProjectFilter: (key) =>
    set((s) => {
      const next = new Set(s.selectedProjectKeys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveProjectFilter(next);
      return { selectedProjectKeys: next };
    }),
  clearProjectFilter: () => {
    saveProjectFilter(new Set());
    set({ selectedProjectKeys: new Set() });
  },
  setRailTagsOpen: (row, open) =>
    set((s) => {
      const next = { ...s.railTagsOpen, [row]: open };
      try {
        localStorage.setItem(RAIL_TAGS_OPEN_KEY, JSON.stringify(next));
      } catch {
        /* ignore — still applies for this visit */
      }
      return { railTagsOpen: next };
    }),
  dismissLiveHint: () => {
    try {
      localStorage.setItem(LIVE_HINT_STORAGE_KEY, '1');
    } catch {
      /* ignore — still retired for this visit */
    }
    set({ liveHintDismissed: true });
  },
  setQueuePanelCollapsed: (collapsed) => {
    try {
      localStorage.setItem(QUEUE_PANEL_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      /* ignore — still applies for this visit */
    }
    set({ queuePanelCollapsed: collapsed });
  },
  setQueueStripChoice: (queueStripChoice) => set({ queueStripChoice }),
  setFocusedAiPopup: (focus) => set({ focusedAiPopup: focus && { ...focus, fresh: true } }),
  markFocusedAiPopupOpened: () => set((s) => (
    s.focusedAiPopup?.fresh ? { focusedAiPopup: { ...s.focusedAiPopup, fresh: false } } : s
  )),
  setCallFocusOpen: (open) => {
    saveCallFocusOpen(open);
    set({ callFocusOpen: open });
  },
  setCallFocusView: (view) => {
    saveCallFocusView(view);
    set({ callFocusView: view });
  },
  toggleCallFocusExpanded: (sessionId) => set((s) => {
    const next = new Set(s.callFocusExpanded);
    if (next.has(sessionId)) next.delete(sessionId);
    else next.add(sessionId);
    saveCallFocusExpanded(next);
    return { callFocusExpanded: next };
  }),
  setRailCallsExpanded: (open) => {
    saveRailCallsExpanded(open);
    set({ railCallsExpanded: open });
  },
}));
