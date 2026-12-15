import { hostedUiPath } from '@/lib/hosted';
/**
 * DetailTabs manages the tab bar and content switching for the detail panel.
 * Tabs: Project | Terminal | Commands | Conversation | AI Popups | Agents
 * (QUEUE left Dec 2 2026: the queue is the area under the terminal.)
 * (NOTES left the desktop tabs Nov 18 2026; the phone's Info › Notes still shows a session's notes.)
 * (+ Activity, last, for a central session only: the panel passes `activityContent` for one)
 * (+ Call, after it, only on the session in a desktop voice call: the panel passes `callContent` (Dec 3 2026))
 * (+ Browser, after Terminal, when the panel passes `browserContent` (Dec 8 2026, Full desktop/browser only). The
 *  split and stacked views pair Terminal with whichever of Project or Browser was opened last (`split-pair:<id>`).)
 *
 * Split-view: On wide screens the PROJECT tab has a merge icon that shows
 * Terminal (left) + Project (right) side-by-side with a draggable divider.
 */
import { useState, useCallback, useRef, useEffect, useLayoutEffect, type ReactNode } from 'react';
import { isNativeMobileApp } from '@/lib/platform';
import { createPortal } from 'react-dom';
import styles from '@/styles/modules/DetailPanel.module.css';
import Tooltip from '@/components/ui/Tooltip';
import Menu from '@/components/ui/Menu';
import DetachIcon from '@/components/ui/DetachIcon';
import { loadBrowserUrl } from '@/lib/browserUrl';
import { tooltips } from '@/lib/tooltips';
import { activeProjectFile, postOpenFile } from '@/lib/projectPopoutFile';
import { useSessionStore } from '@/stores/sessionStore';
import { IS_LITE, liteSessionTabs } from '@/lib/edition';
import { countLiveAgents } from '@/lib/agentFlow';

const STORAGE_KEY = 'active-tab';
const SPLIT_KEY = 'split-terminal-project';
const SPLIT_RATIO_KEY = 'split-ratio';
const STACKED_KEY = 'split-stacked-terminal-project';
const STACKED_RATIO_KEY = 'split-stacked-ratio';
/** Which tab shares the split with TERMINAL, per session: 'project' (default) or 'browser'. */
const PAIR_KEY = 'split-pair';
type PairTab = 'project' | 'browser';

function loadPair(sessionId?: string): PairTab {
  try {
    return sessionId && localStorage.getItem(`${PAIR_KEY}:${sessionId}`) === 'browser' ? 'browser' : 'project';
  } catch {
    return 'project';
  }
}

/** Minimum panel width (px) at which the split icon is shown. */
const SPLIT_MIN_WIDTH = 700;

interface DetailTabsProps {
  terminalContent: ReactNode;
  promptsContent: ReactNode;
  aiPopupsContent?: ReactNode;
  agentsContent?: ReactNode;
  /** A central session's log of what it did (server/mcp). Only a central has the ACTIVITY tab: leave it out for any other session. */
  activityContent?: ReactNode;
  /** A voice call with this session, or its saved calls (Dec 15 2026). Leave it out when it has neither. */
  callContent?: ReactNode;
  /** The call is live: the CALL tab shows a green dot. */
  callLive?: boolean;
  /** Saved calls not reviewed yet (Dec 15 2026): a count on the CALL tab. */
  callUnreviewed?: number;
  /** The session's embedded web page (BrowserTab). Leave it out where there is no BROWSER tab (Lite, the phone). */
  browserContent?: ReactNode;
  projectContent: ReactNode;
  commandsContent?: ReactNode;
  onTabChange?: (tabId: string) => void;
  /** Session ID used to persist split-ratio per session */
  sessionId?: string;
  /** False for a session with no terminal: Lite then adds CONVERSATION (edition.ts) */
  hasTerminal?: boolean;
  /** When set, programmatically switches to this tab */
  externalActiveTab?: string | null;
  /** Search bar props */
  searchQuery?: string;
  searchOpen?: boolean;
  searchMatchCount?: number;
  searchMatchIndex?: number;
  onSearchChange?: (query: string) => void;
  onSearchClose?: () => void;
  onSearchPrev?: () => void;
  onSearchNext?: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

// Dec 11 2026: the order of use. TERMINAL, CONVERSATION, PROJECT (BROWSER after it), then the rarely-opened ones,
// which sit behind the strip's ⋯ menu (OVERFLOW_TAB_IDS) unless open.
const BASE_TABS = [
  { id: 'terminal', label: 'TERMINAL' },
  { id: 'conversation', label: 'CONVERSATION' },
  { id: 'project', label: 'PROJECT' },
  { id: 'commands', label: 'COMMANDS' },
  { id: 'aiPopups', label: 'AI POPUPS' },
  { id: 'agents', label: 'AGENTS' },
] as const;

/** The tab only a central session has (DetailTabs shows it when it is given `activityContent`). */
const ACTIVITY_TAB = { id: 'activity', label: 'ACTIVITY' } as const;

/** The tab only the session in a voice call has (Dec 3 2026). Never saved as the remembered tab: it goes with the call. */
const CALL_TAB = { id: 'call', label: 'CALL' } as const;

/** The session's embedded web page (Dec 8 2026), right after TERMINAL. */
const BROWSER_TAB = { id: 'browser', label: 'BROWSER' } as const;
/** Tabs behind the ⋯ menu (Dec 11 2026) unless open; AGENTS stays out while it has agents running. */
const OVERFLOW_TAB_IDS: ReadonlySet<string> = new Set(['commands', 'aiPopups', 'agents']);

/** The CALL tab's count: saved calls not reviewed yet (Dec 15 2026). */
function callCountTitle(count: number): string {
  return `${count} call${count === 1 ? '' : 's'} not reviewed yet`;
}

/** Hover/screen-reader text for a tab's count badge (the digit alone is mute). */
function countTitle(count: number): string {
  return `${count} agent${count === 1 ? '' : 's'} working or waiting on you`;
}

// ---------------------------------------------------------------------------
// Split / merge SVG icons (inline to avoid extra asset files)
// ---------------------------------------------------------------------------

/** Two-columns icon – shown when tabs are separate; click to merge */
function MergeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="5" height="12" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="1" width="5" height="12" rx="1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** Single-column icon – shown when merged; click to split back */
function SplitIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="12" height="12" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <line x1="7" y1="1" x2="7" y2="13" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.5" />
    </svg>
  );
}

/** Two-rows icon – shown when tabs are separate; click to stack vertically */
function StackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="12" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="8" width="12" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** Single-box, horizontal divider – shown when stacked; click to unstack */
function UnstackIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="12" height="12" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <line x1="1" y1="7" x2="13" y2="7" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.5" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Draggable split view
// ---------------------------------------------------------------------------

function DraggableSplitView({
  left,
  right,
  ratioKey,
}: {
  left: ReactNode;
  right: ReactNode;
  /** localStorage key for persisting the split ratio */
  ratioKey: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ratioKeyRef = useRef(ratioKey);
  ratioKeyRef.current = ratioKey;

  const [ratio, setRatio] = useState<number>(() => {
    try {
      // Try session-specific key first, then fall back to global
      const stored = localStorage.getItem(ratioKey) ?? localStorage.getItem(SPLIT_RATIO_KEY);
      return stored ? parseFloat(stored) : 0.5;
    } catch {
      return 0.5;
    }
  });

  // Restore ratio when the session (ratioKey) changes
  useEffect(() => {
    try {
      const stored = localStorage.getItem(ratioKey);
      setRatio(stored ? parseFloat(stored) : 0.5);
    } catch { /* ignore */ }
  }, [ratioKey]);

  // Track latest ratio in a ref so onMouseUp always reads the current value
  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const startX = e.clientX;
    const startRatio = ratioRef.current;
    const containerWidth = container.offsetWidth;

    const onMouseMove = (ev: MouseEvent) => {
      const delta = ev.clientX - startX;
      const newRatio = Math.max(0.15, Math.min(0.85, startRatio + delta / containerWidth));
      setRatio(newRatio);
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      // Persist ratio (both session-specific and global fallback)
      const finalRatio = ratioRef.current;
      try {
        localStorage.setItem(ratioKeyRef.current, String(finalRatio));
        localStorage.setItem(SPLIT_RATIO_KEY, String(finalRatio));
      } catch { /* ignore */ }
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, []);

  return (
    <div className={styles.splitView} ref={containerRef}>
      <div className={styles.splitLeft} style={{ flex: `0 0 ${ratio * 100}%` }}>
        {left}
      </div>
      <div
        className={styles.splitDivider}
        onMouseDown={handleMouseDown}
      />
      <div className={styles.splitRight} style={{ flex: 1 }}>
        {right}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Draggable stacked view (Terminal top + Project bottom) — vertical sibling of
// DraggableSplitView. Divides the panel along a horizontal divider so each pane
// keeps the full panel width (fits the ~480px detail panel better than the
// side-by-side split, which needs a wide window).
// ---------------------------------------------------------------------------

function StackedSplitView({
  top,
  bottom,
  ratioKey,
}: {
  top: ReactNode;
  bottom: ReactNode;
  ratioKey: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ratioKeyRef = useRef(ratioKey);
  ratioKeyRef.current = ratioKey;

  const [ratio, setRatio] = useState<number>(() => {
    try {
      const stored = localStorage.getItem(ratioKey) ?? localStorage.getItem(STACKED_RATIO_KEY);
      return stored ? parseFloat(stored) : 0.5;
    } catch {
      return 0.5;
    }
  });

  useEffect(() => {
    try {
      const stored = localStorage.getItem(ratioKey);
      setRatio(stored ? parseFloat(stored) : 0.5);
    } catch { /* ignore */ }
  }, [ratioKey]);

  const ratioRef = useRef(ratio);
  ratioRef.current = ratio;

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const startY = e.clientY;
    const startRatio = ratioRef.current;
    const containerHeight = container.offsetHeight;

    const onMouseMove = (ev: MouseEvent) => {
      const delta = ev.clientY - startY;
      // Clamp tighter than side-by-side (0.2..0.8) so neither pane collapses to
      // an unusable sliver at the panel's typical height.
      const newRatio = Math.max(0.2, Math.min(0.8, startRatio + delta / containerHeight));
      setRatio(newRatio);
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      const finalRatio = ratioRef.current;
      try {
        localStorage.setItem(ratioKeyRef.current, String(finalRatio));
        localStorage.setItem(STACKED_RATIO_KEY, String(finalRatio));
      } catch { /* ignore */ }
    };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, []);

  return (
    <div className={styles.stackedView} ref={containerRef}>
      <div className={styles.stackedTop} style={{ flex: `0 0 ${ratio * 100}%` }}>
        {top}
      </div>
      <div className={styles.stackedDivider} onMouseDown={handleMouseDown} />
      <div className={styles.stackedBottom} style={{ flex: 1 }}>
        {bottom}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function DetailTabs({
  terminalContent,
  promptsContent,
  aiPopupsContent,
  agentsContent,
  activityContent,
  callContent,
  callLive = false,
  callUnreviewed = 0,
  browserContent,
  projectContent,
  commandsContent,
  onTabChange,
  sessionId,
  hasTerminal = true,
  externalActiveTab,
  searchQuery,
  searchOpen,
  searchMatchCount,
  searchMatchIndex,
  onSearchChange,
  onSearchClose,
  onSearchPrev,
  onSearchNext,
  searchInputRef,
}: DetailTabsProps) {
  const [activeTab, setActiveTab] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || 'terminal';
    } catch {
      return 'terminal';
    }
  });

  // The open tab is remembered across sessions (one key for them all), so it may be ACTIVITY while the selected
  // session is no central and has no such tab: it shows the terminal then, and the choice is kept for the next
  // central rather than rewritten.
  const allTabs: ReadonlyArray<{ id: string; label: string }> = [
    ...BASE_TABS.flatMap((tab): Array<{ id: string; label: string }> => (tab.id === 'project' && browserContent ? [tab, BROWSER_TAB] : [tab])),
    ...(activityContent ? [ACTIVITY_TAB] : []),
    ...(callContent ? [CALL_TAB] : []),
  ];
  const tabs = IS_LITE ? liteSessionTabs(allTabs, hasTerminal) : allTabs;
  // Same rule for a tab Lite doesn't show: a saved choice or a deep link may name one.
  const shownTab = tabs.some((tab) => tab.id === activeTab) ? activeTab : 'terminal';

  // Which of PROJECT / BROWSER shares the split with TERMINAL: the one opened last.
  // Kept with the session it belongs to and read during render, so the first render after a session switch never
  // uses the previous session's pair (which would mount and drop a BrowserTab for nothing).
  const [pairState, setPairState] = useState<{ sessionId?: string; pair: PairTab }>(() => ({ sessionId, pair: loadPair(sessionId) }));
  const pairTab: PairTab = pairState.sessionId === sessionId ? pairState.pair : loadPair(sessionId);
  const pair: PairTab = browserContent ? pairTab : 'project';
  const choosePair = useCallback((tabId: string) => {
    if (tabId !== 'project' && tabId !== 'browser') return;
    setPairState({ sessionId, pair: tabId });
    try { if (sessionId) localStorage.setItem(`${PAIR_KEY}:${sessionId}`, tabId); } catch { /* ignore */ }
  }, [sessionId]);

  // Allow external callers to switch tabs programmatically
  useEffect(() => {
    if (externalActiveTab) {
      setActiveTab(externalActiveTab);
      choosePair(externalActiveTab);
      try { if (externalActiveTab !== CALL_TAB.id) localStorage.setItem(STORAGE_KEY, externalActiveTab); } catch { /* ignore */ }
    }
  }, [externalActiveTab, choosePair]);

  const [splitView, setSplitView] = useState<boolean>(() => {
    try {
      // Per-session key first, then global fallback
      const key = sessionId ? `${SPLIT_KEY}:${sessionId}` : SPLIT_KEY;
      const stored = localStorage.getItem(key);
      if (stored !== null) return stored === '1';
      return localStorage.getItem(SPLIT_KEY) === '1';
    } catch {
      return false;
    }
  });

  const [stackedView, setStackedView] = useState<boolean>(() => {
    try {
      const key = sessionId ? `${STACKED_KEY}:${sessionId}` : STACKED_KEY;
      const stored = localStorage.getItem(key);
      if (stored !== null) return stored === '1';
      return localStorage.getItem(STACKED_KEY) === '1';
    } catch {
      return false;
    }
  });

  // Project path drives the "open Project in a window" action.
  const projectPath = useSessionStore((s) =>
    sessionId ? s.sessions.get(sessionId)?.projectPath : undefined);

  // Subagents working now plus teammates working or waiting on the user.
  const agentsCount = useSessionStore((s) =>
    sessionId ? countLiveAgents(s.sessions.get(sessionId), s.sessions) : 0);

  // The strip scrolls sideways with its scrollbar hidden, so on a narrow
  // panel the active tab (AGENTS, last) can sit past the edge with nothing
  // showing it is open. Scroll just enough to bring it into view — never
  // scrollIntoView, which would also scroll the panel's ancestors.
  const tabStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const strip = tabStripRef.current;
    const btn = strip?.querySelector<HTMLElement>(`[data-tab="${activeTab}"]`);
    if (!strip || !btn) return;
    const s = strip.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    if (b.right > s.right) strip.scrollLeft += b.right - s.right;
    else if (b.left < s.left) strip.scrollLeft -= s.left - b.left;
  }, [activeTab]);

  // Restore per-session split state when switching sessions.
  // If the session has no stored preference, default to off so the previous
  // session's state doesn't leak.
  useEffect(() => {
    if (!sessionId) return;
    try {
      const key = `${SPLIT_KEY}:${sessionId}`;
      const stored = localStorage.getItem(key);
      setSplitView(stored === '1');
    } catch { /* ignore */ }
  }, [sessionId]);

  // Restore per-session stacked state when switching sessions.
  useEffect(() => {
    if (!sessionId) return;
    try {
      const key = `${STACKED_KEY}:${sessionId}`;
      setStackedView(localStorage.getItem(key) === '1');
    } catch { /* ignore */ }
  }, [sessionId]);

  // Only offer split on wide panels (uses CSS too, but this prevents stale state)
  // Never in the phone app, on any screen size: split, stacked and the project
  // window are desktop layouts (AASC-17).
  const panelWideEnough =
    typeof window !== 'undefined' && window.innerWidth >= SPLIT_MIN_WIDTH && !isNativeMobileApp();

  const handleTabClick = useCallback(
    (tabId: string) => {
      setActiveTab(tabId);
      choosePair(tabId);
      try {
        if (tabId !== CALL_TAB.id) localStorage.setItem(STORAGE_KEY, tabId);
      } catch {
        // ignore
      }
      onTabChange?.(tabId);
    },
    [onTabChange, choosePair],
  );

  // Persist a per-session layout flag and return the value (helper for toggles).
  const persistFlag = useCallback((key: string, val: boolean) => {
    try {
      if (sessionId) localStorage.setItem(`${key}:${sessionId}`, val ? '1' : '0');
    } catch { /* ignore */ }
  }, [sessionId]);

  // The three layout modes (side-by-side split, stacked, float) are mutually
  // exclusive — turning one ON turns the other two OFF.
  const turnOff = useCallback(
    (setter: React.Dispatch<React.SetStateAction<boolean>>, key: string) => {
      setter((prev) => {
        if (!prev) return prev;
        persistFlag(key, false);
        return false;
      });
    },
    [persistFlag],
  );

  const toggleSplit = useCallback(() => {
    setSplitView((prev) => {
      const next = !prev;
      persistFlag(SPLIT_KEY, next);
      return next;
    });
    turnOff(setStackedView, STACKED_KEY);
  }, [persistFlag, turnOff]);

  const toggleStacked = useCallback(() => {
    setStackedView((prev) => {
      const next = !prev;
      persistFlag(STACKED_KEY, next);
      return next;
    });
    turnOff(setSplitView, SPLIT_KEY);
  }, [persistFlag, turnOff]);

  // Open the PROJECT tab in its own native OS window (draggable to another
  // monitor). A DOM panel can't leave the app window, so this hands off to a
  // real window: Electron opens a native BrowserWindow on the second monitor;
  // the browser falls back to window.open on the standalone route. De-duped by
  // path (a second click focuses the existing window).
  // BROWSER's detach (Dec 14 2026): the session's page (BrowserTab saves it on every navigation) in the
  // hardened pop-out (electron/browserPane.ts). Desktop app only; with no page yet, it shows the BROWSER tab.
  const canDetachBrowser = typeof window !== 'undefined' && typeof window.electronAPI?.openBrowserWindow === 'function';
  const openBrowserWindow = useCallback(() => {
    const page = sessionId ? loadBrowserUrl(sessionId) : null;
    if (!page) {
      handleTabClick('browser');
      return;
    }
    void window.electronAPI?.openBrowserWindow?.({ url: page });
  }, [sessionId, handleTabClick]);

  const openProjectWindow = useCallback(() => {
    if (!projectPath) return;
    // The file open in the docked tab goes with it: a new window gets it as
    // ?file=, one already open (Electron only focuses it) over the channel.
    const file = activeProjectFile(sessionId, projectPath);
    if (file) postOpenFile({ projectPath, file });
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.openProjectWindow) {
      void api.openProjectWindow({ path: projectPath, file, label: 'Project' });
      return;
    }
    // Under Electron the window.open fallback below is NOT a fallback: the
    // shell's window-open policy sends anything it can't place to the system
    // browser, so a preload missing openProjectWindow would silently pop Chrome
    // open on localhost. Do nothing instead — a stale preload is a build
    // problem, not something to paper over by leaving the app.
    if (api) return;
    const name = `aasc-project-${projectPath.replace(/[^a-zA-Z0-9]/g, '_')}`;
    // A features string (esp. width/height) forces the browser to open a real
    // separate WINDOW — draggable to another monitor — instead of a new tab.
    // Centered on the current screen; a second click reuses the named window.
    const w = Math.min(1280, window.screen.availWidth);
    const h = Math.min(860, window.screen.availHeight);
    const left = Math.round((window.screen.availWidth - w) / 2);
    const top = Math.round((window.screen.availHeight - h) / 2);
    const features = `popup,noopener=no,width=${w},height=${h},left=${left},top=${top}`;
    const fileQs = file ? `&file=${encodeURIComponent(file)}` : '';
    window.open(hostedUiPath(`/project-browser?path=${encodeURIComponent(projectPath)}${fileQs}`), name, features);
  }, [projectPath, sessionId]);

  const isSplit = splitView && panelWideEnough && !stackedView;
  const isStacked = stackedView && panelWideEnough && !splitView;

  // When split or stacked is active on the project or terminal tab, show the
  // combined view instead of the individual tab content.
  const isTermOrProj = shownTab === 'terminal' || shownTab === pair;
  let effectiveTab: string;
  if (isSplit && isTermOrProj) {
    effectiveTab = 'split';
  } else if (isStacked && isTermOrProj) {
    effectiveTab = 'stacked';
  } else {
    effectiveTab = shownTab;
  }

  // projectContent is portaled into ONE box for the panel's life, and the box itself is moved between the hidden
  // always-mounted host and the split/stacked pane. A portal whose container changes is remounted by React, so
  // portaling to the host and rendering inline in the split lost the file tree and unsaved drafts on every split
  // toggle, and (with BROWSER) on every pair change (review, Dec 8 2026).
  const [projectBox] = useState<HTMLDivElement>(() => {
    const box = document.createElement('div');
    box.className = styles.alwaysTabActive;
    return box;
  });
  const [projectHostEl, setProjectHostEl] = useState<HTMLDivElement | null>(null);
  const setProjectHostRef = useCallback((el: HTMLDivElement | null) => {
    setProjectHostEl(el);
  }, []);
  const [projectPaneEl, setProjectPaneEl] = useState<HTMLDivElement | null>(null);
  const setProjectPaneRef = useCallback((el: HTMLDivElement | null) => {
    setProjectPaneEl(el);
  }, []);
  const projectInPane = (isSplit || isStacked) && isTermOrProj && pair === 'project';
  useLayoutEffect(() => {
    const target = projectInPane ? projectPaneEl : projectHostEl;
    if (target && projectBox.parentNode !== target) target.appendChild(projectBox);
  }, [projectInPane, projectPaneEl, projectHostEl, projectBox]);
  const projectPane = <div ref={setProjectPaneRef} className={styles.alwaysTabActive} />;
  // BROWSER stays mounted once opened, hidden on other tabs, so going back to it keeps the page (scroll, form
  // input). In the split it renders inside the pane instead: a moved <webview> would reload its first `src`.
  // Per session: switching sessions doesn't load the next one's page in the background until its BROWSER is opened.
  const [browserVisitedFor, setBrowserVisitedFor] = useState<string | undefined>(undefined);
  const browserVisited = browserVisitedFor === (sessionId ?? '');
  const browserInPane = (isSplit || isStacked) && isTermOrProj && pair === 'browser';
  if (browserContent && !browserVisited && (shownTab === 'browser' || browserInPane)) setBrowserVisitedFor(sessionId ?? '');

  // Each scrollable tab gets a unique key so React creates a separate DOM node per tab.
  // Without this, all text tabs share the same div.tabScroll DOM node, meaning scroll
  // position bleeds across tabs (e.g. scrolled-down activity bleeds into conversation).
  // NOTE: terminal, commands, and project are NOT in this map — they're always-mounted above.
  // In split/stacked view, projectContent must NOT also be portaled into the host;
  // shouldPortalProject is false in those modes — the combined view renders its own copy.
  const contentMap: Record<string, ReactNode> = {
    conversation: <div key="scroll-conversation" className={styles.tabScroll}>{promptsContent}</div>,
    aiPopups: <div key="scroll-aiPopups" className={styles.tabScroll}>{aiPopupsContent}</div>,
    agents: <div key="scroll-agents" className={styles.tabScroll}>{agentsContent}</div>,
    ...(activityContent
      ? { activity: <div key="scroll-activity" className={styles.tabScroll}>{activityContent}</div> }
      : {}),
    ...(callContent
      ? { call: <div key="scroll-call" className={styles.tabScroll}>{callContent}</div> }
      : {}),
    split: (
      <DraggableSplitView
        left={terminalContent}
        right={pair === 'browser' ? browserContent : projectPane}
        ratioKey={sessionId ? `${SPLIT_RATIO_KEY}:${sessionId}` : SPLIT_RATIO_KEY}
      />
    ),
    stacked: (
      <StackedSplitView
        top={terminalContent}
        bottom={pair === 'browser' ? browserContent : projectPane}
        ratioKey={sessionId ? `${STACKED_RATIO_KEY}:${sessionId}` : STACKED_RATIO_KEY}
      />
    ),
  };


  const hasMatches = (searchMatchCount ?? 0) > 0;
  const countLabel = searchQuery
    ? hasMatches
      ? `${(searchMatchIndex ?? 0) + 1}/${searchMatchCount}`
      : '0 results'
    : '';

  const tucked = (id: string) => !IS_LITE && OVERFLOW_TAB_IDS.has(id) && id !== shownTab && !(id === 'agents' && agentsCount > 0);
  const stripTabs = tabs.filter((tab) => !tucked(tab.id));
  const moreTabs = tabs.filter((tab) => tucked(tab.id));

  return (
    <>
      <div
        className={styles.tabs}
        ref={tabStripRef}
        data-tab-strip
      >
        {stripTabs.map((tab) => {
          const tabIsTermOrProj = tab.id === 'terminal' || tab.id === pair;
          const combinedTermProj = (isSplit || isStacked) && tabIsTermOrProj;
          const isActive = combinedTermProj
            ? shownTab === 'terminal' || shownTab === pair
            : shownTab === tab.id;
          const count = tab.id === 'agents' ? agentsCount : tab.id === CALL_TAB.id ? callUnreviewed : 0;

          return (
            <button
              key={tab.id}
              className={`${styles.tab}${isActive ? ` ${styles.active}` : ''}${
                combinedTermProj ? ` ${styles.tabSplit}` : ''
              }`}
              onClick={() => handleTabClick(tab.id)}
              data-tab={tab.id}
            >
              {tab.id === CALL_TAB.id && callLive && (
                <span className={styles.tabLiveDot} aria-label="Call live" />
              )}
              {tab.label}
              {/* Count badge — hidden entirely at 0 so an empty tab shows no chip */}
              {count > 0 && (
                <span
                  className={styles.tabCount}
                  title={tab.id === CALL_TAB.id ? callCountTitle(count) : countTitle(count)}
                  aria-label={tab.id === CALL_TAB.id ? callCountTitle(count) : countTitle(count)}
                >
                  {count > 99 ? '99+' : count}
                </span>
              )}
              {/* Merge/split + stack toggles on PROJECT and BROWSER (wide screens only): each pairs its own tab with
                  TERMINAL. On the tab not in the split, the icon moves the split to it rather than ending it. */}
              {(tab.id === 'project' || tab.id === 'browser') && panelWideEnough && (() => {
                const here = tab.id === pair;
                const splitHere = splitView && here;
                const stackedHere = stackedView && here;
                const tip = tab.id === 'browser'
                  ? { split: tooltips.splitBrowserTerminal, merge: tooltips.mergeBrowserTerminal, unstack: tooltips.unstackBrowserTerminal, stack: tooltips.stackBrowserTerminal }
                  : { split: tooltips.splitProjectTerminal, merge: tooltips.mergeProjectTerminal, unstack: tooltips.unstackProjectTerminal, stack: tooltips.stackProjectTerminal };
                const layoutClick = (on: boolean, toggle: () => void) => {
                  if (on && !here) { handleTabClick(tab.id); return; }
                  toggle();
                  if (!on && activeTab !== 'terminal' && activeTab !== tab.id) handleTabClick(tab.id);
                  else choosePair(tab.id);
                };
                return (
                <>
                  <Tooltip {...(splitHere ? tip.split : tip.merge)}>
                    <span
                      className={styles.splitToggle}
                      onClick={(e) => {
                        e.stopPropagation();
                        layoutClick(splitView, toggleSplit);
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={(splitHere ? tip.split : tip.merge).label}
                    >
                      {splitHere ? <SplitIcon /> : <MergeIcon />}
                    </span>
                  </Tooltip>
                  <Tooltip {...(stackedHere ? tip.unstack : tip.stack)}>
                    <span
                      className={styles.splitToggle}
                      onClick={(e) => {
                        e.stopPropagation();
                        layoutClick(stackedView, toggleStacked);
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={(stackedHere ? tip.unstack : tip.stack).label}
                    >
                      {stackedHere ? <UnstackIcon /> : <StackIcon />}
                    </span>
                  </Tooltip>
                  {/* Detach is an ACTION, not a third layout mode — the rule
                      keeps it from reading as one. */}
                  {!IS_LITE && tab.id === 'project' && (
                    <>
                      <span className={styles.toggleDivider} aria-hidden="true" />
                      <Tooltip {...tooltips.floatProject}>
                        <span
                          className={styles.splitToggle}
                          onClick={(e) => {
                            e.stopPropagation();
                            openProjectWindow();
                          }}
                          role="button"
                          tabIndex={0}
                          aria-label={tooltips.floatProject.label}
                        >
                          <DetachIcon />
                        </span>
                      </Tooltip>
                    </>
                  )}
                  {!IS_LITE && tab.id === 'browser' && canDetachBrowser && (
                    <>
                      <span className={styles.toggleDivider} aria-hidden="true" />
                      <Tooltip {...tooltips.floatBrowser}>
                        <span
                          className={styles.splitToggle}
                          onClick={(e) => {
                            e.stopPropagation();
                            openBrowserWindow();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              openBrowserWindow();
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          aria-label={tooltips.floatBrowser.label}
                        >
                          <DetachIcon />
                        </span>
                      </Tooltip>
                    </>
                  )}
                </>
                );
              })()}
            </button>
          );
        })}
        {moreTabs.length > 0 && (
          <Menu
            label="More tabs"
            triggerLabel="More tabs"
            triggerDescription={moreTabs.map((t) => t.label).join(' · ')}
            align="end"
            className={styles.moreTabs}
            plainTrigger={{ className: styles.tab, content: <span aria-hidden="true">⋯</span>, title: 'More tabs' }}
            sections={[{ id: 'more', items: moreTabs.map((t) => ({ kind: 'action' as const, id: t.id, label: t.label, onSelect: () => handleTabClick(t.id) })) }]}
          />
        )}
      </div>
      {/* Search bar — appears between tabs and content */}
      <div className={`${styles.searchBar}${searchOpen ? '' : ` ${styles.hidden}`}`}>
        <span className={styles.searchIcon}>⌕</span>
        <input
          ref={searchInputRef}
          className={styles.searchInput}
          type="text"
          placeholder="Search session…"
          value={searchQuery ?? ''}
          onChange={(e) => onSearchChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.stopPropagation(); onSearchClose?.(); }
            if (e.key === 'Enter') { e.shiftKey ? onSearchPrev?.() : onSearchNext?.(); }
          }}
        />
        <span className={`${styles.searchCount}${hasMatches ? ` ${styles.hasMatches}` : ''}`}>
          {countLabel}
        </span>
        <Tooltip {...tooltips.searchPrev} disabled={!hasMatches}>
          <button className={styles.searchNavBtn} onClick={onSearchPrev} disabled={!hasMatches} aria-label={tooltips.searchPrev.label}>▲</button>
        </Tooltip>
        <Tooltip {...tooltips.searchNext} disabled={!hasMatches}>
          <button className={styles.searchNavBtn} onClick={onSearchNext} disabled={!hasMatches} aria-label={tooltips.searchNext.label}>▼</button>
        </Tooltip>
        <Tooltip {...tooltips.searchClose}>
          <button className={styles.searchCloseBtn} onClick={onSearchClose} aria-label={tooltips.searchClose.label}>✕</button>
        </Tooltip>
      </div>

      {/* Always-mount TERMINAL/COMMANDS (preserves xterm scroll) and PROJECT (preserves file state).
          Other tabs mount on demand. Hidden tabs use display:none to preserve DOM state. */}
      <div className={styles.tabContent}>
        {/* TERMINAL: always mounted to preserve xterm instance + scroll position.
            Unmounted during split view (split view renders its own terminal instance). */}
        <div className={
          effectiveTab === 'terminal' ? styles.alwaysTabActive : styles.alwaysTabHidden
        }>
          {/* Don't render terminal inside wrapper when split/stacked view is
              active to avoid duplicate xterm subscriptions (those views render
              their own terminal copy). */}
          {effectiveTab !== 'split' && effectiveTab !== 'stacked' && terminalContent}
        </div>
        {/* COMMANDS (ops terminal): always mounted if exists */}
        {commandsContent && (
          <div className={
            effectiveTab === 'commands' ? styles.alwaysTabActive : styles.alwaysTabHidden
          }>
            {commandsContent}
          </div>
        )}
        {/* PROJECT: always mounted as an empty stable host. The actual
            projectContent is portaled into either this host or the floating
            panel's body, so file tree + open files + edit-mode state survive
            mode toggles. Hidden during split view (split renders its own copy)
            and during float mode (panel renders the visible copy). */}
        <div
          ref={setProjectHostRef}
          className={
            effectiveTab === 'project'
              ? styles.alwaysTabActive
              : styles.alwaysTabHidden
          }
        />
        {/* Portal projectContent into its one box (moved between the host and the split pane above). */}
        {createPortal(projectContent, projectBox)}
        {/* BROWSER: mounted once opened, then kept (hidden elsewhere), except while it sits in the split. */}
        {browserContent && browserVisited && !browserInPane && (
          <div className={effectiveTab === 'browser' ? styles.alwaysTabActive : styles.alwaysTabHidden}>
            {browserContent}
          </div>
        )}
        {/* Other tabs (incl. split view): mounted on demand */}
        {effectiveTab !== 'terminal' && effectiveTab !== 'commands' && effectiveTab !== 'project' && effectiveTab !== 'browser' &&
          contentMap[effectiveTab]}
      </div>
    </>
  );
}
