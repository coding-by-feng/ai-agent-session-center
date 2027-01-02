import { isRoomWriter, requestRoomChange } from '@/lib/roomSync';
import { IS_LITE_CLIENT } from '@/lib/liteClient';
/**
 * DetailPanel is the slide-in panel from the right showing session details.
 * Uses ResizablePanel for width adjustment.
 * Ported from public/js/detailPanel.js.
 */
import { useState, useCallback, useEffect, useMemo, useRef, memo, lazy, Suspense, type ReactNode } from 'react';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore } from '@/stores/roomStore';
import { useMcpStore } from '@/stores/mcpStore';
import { callOfSession, useVoiceCallStore } from '@/stores/voiceCallStore';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useSessionHasCall } from '@/hooks/useSessionCallView';
import { callHistoryKey, useCallHistory, useVoiceCentralId } from '@/hooks/useCallHistory';
import { useWakeAsleepSession } from '@/hooks/useWakeAsleepSession';
import ResizablePanel from '@/components/ui/ResizablePanel';
import DetailTabs from './DetailTabs';
import ConversationView from './ConversationView';
/** Where DetailPanel.module.css gives the list its own column beside the open session; keep the two the same. */
const WIDE_RAIL_QUERY = '(min-width: 960px) and (pointer: fine)';

// AI POPUPS is an on-demand tab, but a static import still put its
// react-markdown/remark dependency (via PopupResponse) in the eager entry chunk.
const AiPopupHistory = lazy(() => import('./AiPopupHistory'));
const AgentsTab = lazy(() => import('./AgentsTab'));
// NOTES (back on the desktop Dec 23 2026): its editor and Markdown renderer are heavy, so it mounts on demand.
const NotesTab = lazy(() => import('./NotesTab'));
// ACTIVITY (a central session's log of what it did) exists for central sessions only.
const CentralActivity = lazy(() => import('./CentralActivity'));
// The CALL tab's chat (Dec 3 2026): lazy, it carries the Markdown renderer.
const CallTranscript = lazy(() => import('@/components/voice/CallTranscript'));
const CallHistory = lazy(() => import('@/components/voice/CallHistory'));
// Another computer's shared session in this panel (Dec 3 2026): desktop Full only, so out of the panel's own chunk.
const RemoteSessionPanel = lazy(() => import('./RemoteSessionPanel'));
import QueueTab from './QueueTab';
import { useQueueStripCollapsed } from '@/hooks/useQueueStripCollapsed';
import { useFloatingSessionsStore } from '@/stores/floatingSessionsStore';
import SessionControlBar from './SessionControlBar';
import SessionSwitcher from './SessionSwitcher';
import KillConfirmModal, { KILL_MODAL_ID } from './KillConfirmModal';
import RoomKillConfirmModal from './RoomKillConfirmModal';
import { ROOM_KILL_MODAL_ID } from '@/stores/uiStore';
import TerminalContainer from '@/components/terminal/TerminalContainer';
import { PALETTE } from '@/lib/robotPalette';
import { formatDuration, getStatusLabel } from '@/lib/format';
import { detectCli } from '@/lib/cliDetect';
import {
  loadQueueHeight,
  saveQueueHeight,
  resolveQueueHeight,
  DEFAULT_QUEUE_HEIGHT,
} from '@/lib/panelResize';
import { isProjectEditing } from '@/lib/projectEditGuard';
import { retainRecentProjects, isMostRecentProject } from '@/lib/mountedProjectsLru';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { openTerminalPopupFallback } from '@/lib/popoutTerminalWindow';
import { restartNeedsConfirm, restartConfirmMessage, requestSessionRestart } from '@/lib/restartSession';
import { canMakeGlobalCentral, makeGlobalCentralMessage, requestMakeGlobalCentral } from '@/lib/makeGlobalCentral';
import { showToast } from '@/components/ui/ToastContainer';
import { isNativeMobileApp } from '@/lib/platform';
import { IS_LITE } from '@/lib/edition';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useFinishedSeen, windowFocused } from '@/hooks/useFinishedSeen';
import { useProjectTabOnFileOpen } from '@/hooks/useProjectTabOnFileOpen';
import styles from '@/styles/modules/DetailPanel.module.css';

// The phone app's COMMANDS notice (AASC-18), when the app gets this layout on a
// screen bigger than a phone's: its own chunk (AASC-31).
const CommandsUnavailable = lazy(() => import('@/components/mobile/CommandsUnavailable'));

/**
 * The PROJECT subtree is the heaviest import in the app — ProjectTab alone pulls
 * in xlsx, highlight.js, DOMPurify, react-arborist and the
 * react-markdown/remark/rehype stack, most of what used to be a 2.5 MB eager
 * entry chunk. Loading it on demand keeps that out of every renderer's boot
 * path, including pop-out windows that never show a project tab.
 */
const ProjectTabContainer = lazy(() => import('./ProjectTabContainer'));

/**
 * How many sessions keep a mounted ProjectTabContainer at once — the active one
 * plus the two previous, so the common alt-tab-between-two-sessions flow stays
 * instant. See the LRU comment on `visitedProjects` for why this is capped.
 */
const MAX_MOUNTED_PROJECTS = 3;

// ---------------------------------------------------------------------------
// LazyModal — only mounts children when the modal is active.
// Prevents zustand subscriptions in KillConfirmModal
// from firing during the initial DetailPanel mount.
// ---------------------------------------------------------------------------

function LazyModal({ modalId, children }: { modalId: string; children: ReactNode }) {
  const activeModal = useUiStore((s) => s.activeModal);
  if (activeModal !== modalId) return null;
  return <>{children}</>;
}

// ---------------------------------------------------------------------------
// Terminal content wrapper (accesses WsClient from store)
// IMPORTANT: Defined outside DetailPanel to avoid React treating it as a new
// component type on every render (which would unmount/remount the terminal
// and queue subtree, tearing down xterm and losing local component state).
// ---------------------------------------------------------------------------

interface TerminalContentProps {
  sessionId: string;
  terminalId: string | null;
  source: string;
  status: string;
  projectPath?: string;
}

// Shown in place of the live terminal while it's popped out into its own OS
// window — keeps a single WS subscriber on the PTY. Closing that window fires
// `popout:closed`, which FloatingTerminalRoot turns into setPoppedOut(id,false),
// re-mounting the live terminal here.
function PoppedOutTerminalPlaceholder({ label, onFocus }: { label: string; onFocus: () => void }) {
  return (
    <div className={styles.opsReconnectPlaceholder}>
      <div className={styles.opsReconnectIcon} aria-hidden>⧉</div>
      <div className={styles.opsReconnectLabel}>
        {label} is open in a separate window — close that window to dock it here again.
      </div>
      <button className={styles.opsReconnectBtn} onClick={onFocus}>FOCUS WINDOW</button>
    </div>
  );
}

function inheritRoom(roomId: string, sessionId: string) {
  if (!IS_LITE_CLIENT) {
    useRoomStore.getState().addSession(roomId, sessionId);
    return;
  }
  void requestRoomChange({ type: 'move', roomId, sessionId }, isRoomWriter()).then(result => {
    if (!result.ok) showToast(result.message, 'error');
  });
}

export const TerminalContent = memo(function TerminalContent({
  sessionId,
  terminalId,
  source,
  status,
  projectPath,
}: TerminalContentProps) {
  const client = useWsStore((s) => s.client);
  // `connected` in the deps re-derives the socket on reconnect — the WsClient
  // instance is stable but swaps its socket, so [client] alone freezes the
  // terminal on the dead pre-reconnect socket after a server restart.
  const connected = useWsStore((s) => s.connected);
  const ws = useMemo(() => client?.getRawSocket() ?? null, [client, connected]);
  const isSSH = source === 'ssh';
  const session = useSessionStore((s) => s.sessions.get(sessionId));
  const hasStartupCommand = !!session?.startupCommand;
  const canReconnect = isSSH || hasStartupCommand;
  const showReconnect = canReconnect && status === 'ended' && !terminalId;

  // ---- Terminal / queue split ----
  // The queue strip used to be pinned to a hard-coded 250px. Height is now
  // dragged from the divider below and persisted globally (same scope as
  // queue-view-mode / nav-position — a per-session height would surprise the
  // user on every session switch).
  const splitRef = useRef<HTMLDivElement | null>(null);
  const [queueHeight, setQueueHeight] = useState(() => loadQueueHeight());
  const [resizingQueue, setResizingQueue] = useState(false);
  // A collapsed queue is only its header: the row gives its dragged height back
  // to the terminal (queueHeight is kept for when it expands) and the divider
  // goes, since there is nothing to resize. Without this the row kept its height
  // and the header sat over ~220px of nothing.
  const [queueCollapsed, setQueueCollapsed] = useQueueStripCollapsed(sessionId);
  // The Switch to Queue shortcut: the panel shows TERMINAL, and the queue under it unfolds.
  useEffect(() => {
    const open = (e: Event) => {
      if ((e as CustomEvent<{ tabId?: string }>).detail?.tabId === 'queue') setQueueCollapsed(false);
    };
    document.addEventListener('detailTabs:switchTab', open);
    return () => document.removeEventListener('detailTabs:switchTab', open);
  }, [setQueueCollapsed]);

  const handleResizeStart = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = queueHeight;
    // Measured once at press: the container cannot change size mid-drag, and
    // reading layout on every pointermove would thrash.
    const containerHeight = splitRef.current?.getBoundingClientRect().height ?? 0;
    setResizingQueue(true);

    const onMove = (ev: PointerEvent) => {
      setQueueHeight(resolveQueueHeight(startHeight, ev.clientY - startY, containerHeight));
    };
    const onUp = () => {
      setResizingQueue(false);
      // Persist from the committed state rather than recomputing, so what is
      // stored is exactly what is on screen.
      setQueueHeight((h) => { saveQueueHeight(h); return h; });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [queueHeight]);

  const handleResizeReset = useCallback(() => {
    setQueueHeight(DEFAULT_QUEUE_HEIGHT);
    saveQueueHeight(DEFAULT_QUEUE_HEIGHT);
  }, []);

  const cli = session ? detectCli(session) : null;
  const isForkableCli = cli === 'claude' || cli === 'codex';

  const poppedOut = useFloatingSessionsStore((s) => s.poppedOut);
  const isPoppedOut = !!terminalId && poppedOut.includes(terminalId);
  const handlePopOut = useCallback(() => {
    if (!terminalId) return;
    const sess = useSessionStore.getState().sessions.get(sessionId);
    const label = sess?.title ? `${sess.title} — terminal` : 'Terminal';
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.openTerminalWindow) {
      api.openTerminalWindow({ terminalId, originSessionId: sessionId, label })
        .then((r) => {
          if (r?.ok !== false) {
            useFloatingSessionsStore.getState().setPoppedOut(terminalId, true);
          }
        })
        .catch(() => {});
      return;
    }
    // Under Electron with a stale preload, do nothing rather than let the
    // window-open policy pop the system browser open on localhost — same
    // reasoning as DetailTabs.openProjectWindow / FloatingTerminalPanel.
    if (api) return;
    // No reliable "window closed" signal outside Electron, so — unlike the
    // branch above — this never calls setPoppedOut: the in-app terminal stays
    // live and subscribed alongside the popup rather than showing a
    // placeholder it could never un-show itself.
    openTerminalPopupFallback({ terminalId, originSessionId: sessionId, label });
  }, [terminalId, sessionId]);

  const handleReconnect = useCallback(() => {
    fetch(`/api/sessions/${sessionId}/reconnect-terminal`, { method: 'POST' })
      .catch(() => {});
  }, [sessionId]);

  // Quit the agent and reconnect the same session in a fresh terminal. The button is disabled while the
  // request runs, which is what stops a second click (React commits a click's state change before the next
  // click event). The pending flag names the CARD, not the panel: this component outlives a switch to
  // another session, whose own button must not show as busy.
  const [restartPendingFor, setRestartPendingFor] = useState<string | null>(null);
  const handleRestart = useCallback(async () => {
    const live = useSessionStore.getState().sessions.get(sessionId);
    const name = sessionDisplayTitle(live);
    if (restartNeedsConfirm(live?.status) && !window.confirm(restartConfirmMessage(name))) return;
    setRestartPendingFor(sessionId);
    try {
      const result = await requestSessionRestart(sessionId);
      if (!result.ok) showToast(`${name}: ${result.error}`, 'error');
    } finally {
      setRestartPendingFor((pending) => (pending === sessionId ? null : pending));
    }
  }, [sessionId]);

  // Only a window that may start a central offers it (never a phone or another computer), as the picker in New Session.
  const centralsHere = useMcpStore((s) => s.available === true) && !isNativeMobileApp() && !IS_LITE && !IS_LITE_CLIENT;
  const handleMakeGlobalCentral = useCallback(async () => {
    const live = useSessionStore.getState().sessions.get(sessionId);
    const name = sessionDisplayTitle(live);
    if (!window.confirm(makeGlobalCentralMessage(name, live))) return;
    setRestartPendingFor(sessionId);
    try {
      const result = await requestMakeGlobalCentral(sessionId);
      if (result.ok) showToast(`★ ${result.name ?? name} is now a Global central`, 'success');
      else showToast(`${name}: ${result.error}`, 'error');
    } finally {
      setRestartPendingFor((pending) => (pending === sessionId ? null : pending));
    }
  }, [sessionId]);

  const handleFork = useCallback(() => {
    fetch(`/api/sessions/${sessionId}/fork`, { method: 'POST' })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok && data.terminalId) {
          useSessionStore.getState().selectSession(data.terminalId);
          const room = useRoomStore.getState().getRoomForSession(sessionId);
          if (room) inheritRoom(room.id, data.terminalId);
        } else {
          showToast(data.error || "Couldn't fork the session", 'error');
        }
      })
      .catch(() => showToast("Network error: couldn't fork the session", 'error'));
  }, [sessionId]);

  const handleClone = useCallback(() => {
    fetch(`/api/sessions/${sessionId}/clone`, { method: 'POST' })
      .then((r) => r.json())
      .then((data) => {
        if (data.ok && data.terminalId) {
          useSessionStore.getState().selectSession(data.terminalId);
          const room = useRoomStore.getState().getRoomForSession(sessionId);
          if (room) inheritRoom(room.id, data.terminalId);
        }
      })
      .catch(() => {});
  }, [sessionId]);

  return (
    <div className={styles.terminalWithQueue} ref={splitRef}>
      <div className={styles.terminalSection}>
        {isPoppedOut ? (
          <PoppedOutTerminalPlaceholder label="Terminal" onFocus={handlePopOut} />
        ) : (
          <TerminalContainer
            terminalId={terminalId}
            ws={ws}
            showReconnect={showReconnect}
            onReconnect={canReconnect ? handleReconnect : undefined}
            onFork={isForkableCli ? handleFork : undefined}
            onClone={handleClone}
            // A fork that was made a central has a conversation of its own to come back to (server/sessionRestart.ts).
            onRestart={isSSH && terminalId && (!session?.isFork || session.central) ? handleRestart : undefined}
            restartPending={restartPendingFor === sessionId}
            switchAgentSessionId={(!IS_LITE || IS_LITE_CLIENT) && isSSH && terminalId && !session?.isFork && !session?.isFloating && !session?.central ? sessionId : undefined}
            onMakeGlobalCentral={centralsHere && session && canMakeGlobalCentral(session) ? handleMakeGlobalCentral : undefined}
            onPopOut={terminalId && !isNativeMobileApp() ? handlePopOut : undefined}
            projectPath={projectPath}
            originSessionId={sessionId}
            controlSessionId={sessionId}
          />
        )}
      </div>
      {/* Draggable divider between the terminal and the always-on queue
          strip. Pointer events (not mouse) so it is grabbable on a phone,
          same reason as the queue's drag-reorder. */}
      {!queueCollapsed && (
        <div
          className={`${styles.queueResizer}${resizingQueue ? ` ${styles.queueResizerActive}` : ''}`}
          onPointerDown={handleResizeStart}
          onDoubleClick={handleResizeReset}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize queue area"
          title="Drag to resize the queue — double-click to reset"
        />
      )}
      {/* data-guide: the Getting started guide's Queue step rings it (lib/guideHighlight.ts). */}
      <div className={styles.bottomRow} data-guide="queue" style={queueCollapsed ? undefined : { height: queueHeight }}>
        {/* `fullHeight` makes the panel fill the height the divider produced
            rather than the old hard-coded 250px cap. The class is defined in Terminal.module.css,
            so it cannot be reached from this file's own stylesheet. */}
        <QueueTab
          sessionId={sessionId}
          sessionStatus={status}
          terminalId={terminalId}
          fullHeight
        />
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Ops terminal content wrapper (for the COMMANDS tab — blank shell)
// ---------------------------------------------------------------------------

interface OpsTerminalContentProps {
  sessionId: string;
  opsTerminalId: string | null;
  projectPath?: string;
}

const OpsTerminalContent = memo(function OpsTerminalContent({
  sessionId,
  opsTerminalId,
  projectPath,
}: OpsTerminalContentProps) {
  const client = useWsStore((s) => s.client);
  // See note above: re-derive on reconnect so the ops terminal doesn't freeze
  // on the dead socket after a server restart.
  const connected = useWsStore((s) => s.connected);
  const ws = useMemo(() => client?.getRawSocket() ?? null, [client, connected]);
  const [connecting, setConnecting] = useState(false);

  const poppedOut = useFloatingSessionsStore((s) => s.poppedOut);
  const isPoppedOut = !!opsTerminalId && poppedOut.includes(opsTerminalId);
  const handlePopOut = useCallback(() => {
    if (!opsTerminalId) return;
    const label = 'Commands';
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.openTerminalWindow) {
      api.openTerminalWindow({ terminalId: opsTerminalId, originSessionId: sessionId, label })
        .then((r) => {
          if (r?.ok !== false) {
            useFloatingSessionsStore.getState().setPoppedOut(opsTerminalId, true);
          }
        })
        .catch(() => {});
      return;
    }
    // Same reasoning as the main-terminal handlePopOut above.
    if (api) return;
    openTerminalPopupFallback({ terminalId: opsTerminalId, originSessionId: sessionId, label });
  }, [opsTerminalId, sessionId]);

  const handleReconnect = useCallback(() => {
    setConnecting(true);
    fetch(`/api/sessions/${sessionId}/reconnect-ops-terminal`, { method: 'POST' })
      .catch(() => {})
      .finally(() => setTimeout(() => setConnecting(false), 2000));
  }, [sessionId]);

  // Reset connecting state when terminal connects
  useEffect(() => {
    if (opsTerminalId) setConnecting(false);
  }, [opsTerminalId]);

  if (!opsTerminalId) {
    return (
      <div className={styles.opsReconnectPlaceholder}>
        <div className={styles.opsReconnectIcon}>&#x2387;</div>
        <div className={styles.opsReconnectLabel}>
          {connecting ? 'Connecting...' : 'No terminal connected'}
        </div>
        <button
          className={styles.opsReconnectBtn}
          onClick={handleReconnect}
          disabled={connecting}
        >
          {connecting ? 'CONNECTING...' : 'CONNECT TERMINAL'}
        </button>
      </div>
    );
  }

  if (isPoppedOut) {
    return (
      <div className={styles.terminalSection} style={{ height: '100%' }}>
        <PoppedOutTerminalPlaceholder label="Commands terminal" onFocus={handlePopOut} />
      </div>
    );
  }

  return (
    <div className={styles.terminalSection} style={{ height: '100%' }}>
      <TerminalContainer
        terminalId={opsTerminalId}
        ws={ws}
        showReconnect={false}
        onReconnect={handleReconnect}
        onPopOut={isNativeMobileApp() ? undefined : handlePopOut}
        projectPath={projectPath}
      />
    </div>
  );
});

// ---------------------------------------------------------------------------
// Draggable minimized badge
// ---------------------------------------------------------------------------

const MINI_BADGE_POS_KEY = 'mini-badge-pos';

function DraggableMiniBadge({
  title,
  color,
  onRestore,
}: {
  title: string;
  color: string;
  onRestore: () => void;
}) {
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = localStorage.getItem(MINI_BADGE_POS_KEY);
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return { x: window.innerWidth - 200, y: window.innerHeight - 48 };
  });
  const draggingRef = useRef(false);
  const hasDraggedRef = useRef(false);
  const offsetRef = useRef({ dx: 0, dy: 0 });

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    draggingRef.current = true;
    hasDraggedRef.current = false;
    offsetRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, [pos]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    hasDraggedRef.current = true;
    const x = Math.max(0, Math.min(window.innerWidth - 60, e.clientX - offsetRef.current.dx));
    const y = Math.max(0, Math.min(window.innerHeight - 32, e.clientY - offsetRef.current.dy));
    setPos({ x, y });
  }, []);

  const handlePointerUp = useCallback(() => {
    draggingRef.current = false;
    // Persist position
    try { localStorage.setItem(MINI_BADGE_POS_KEY, JSON.stringify(pos)); } catch { /* ignore */ }
  }, [pos]);

  const handleClick = useCallback(() => {
    // Only restore if user didn't drag
    if (!hasDraggedRef.current) onRestore();
  }, [onRestore]);

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onClick={handleClick}
      title={`Restore: ${title} (drag to move)`}
      style={{
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 12px',
        background: 'var(--bg-card)',
        border: `1px solid ${color}`,
        borderRadius: 4,
        color,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 12,
        cursor: draggingRef.current ? 'grabbing' : 'grab',
        boxShadow: `0 0 12px ${color}40`,
        userSelect: 'none',
        touchAction: 'none',
      }}
    >
      <span style={{ fontSize: 10 }}>&#x25B2;</span>
      {/* Bounded: this badge is position:fixed and sizes to its content, so an
          untruncated title would push it past the viewport edge. Full text stays
          available via the `title` tooltip above. */}
      <span
        style={{
          maxWidth: 220,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {title}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function DetailPanel() {
  const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
  const sessions = useSessionStore((s) => s.sessions);
  // deselectSession removed from Esc handler — pressing Esc while viewing output
  // would apply display:none, resetting scroll positions to 0.
  const selectSession = useSessionStore((s) => s.selectSession);
  const detailPanelMinimized = useUiStore((s) => s.detailPanelMinimized);
  const minimizeDetailPanel = useUiStore((s) => s.minimizeDetailPanel);
  const restoreDetailPanel = useUiStore((s) => s.restoreDetailPanel);
  const navPosition = useUiStore((s) => s.navPosition);
  const maximized = useUiStore((s) => s.maximized);
  const setMaximized = useUiStore((s) => s.setMaximized);
  const wideWindow = useMediaQuery(WIDE_RAIL_QUERY);

  const session: Session | undefined = selectedSessionId
    ? sessions.get(selectedSessionId)
    : undefined;
  // A session AASC put to sleep to free memory resumes when it is opened (server/sessionSleep.ts).
  useWakeAsleepSession(session?.sessionId, session?.asleepAt);

  // Keep last session alive so ProjectTabContainer stays mounted (preserves file state/scroll).
  const lastSessionRef = useRef<Session | undefined>(undefined);
  if (session) lastSessionRef.current = session;
  const displaySession = session ?? lastSessionRef.current;
  // May this window see what a central does? (This Mac, central sessions on: the same answer the Central picker
  // and the Hands off switch go by.) A central's ACTIVITY tab is offered only where its log can be read.
  const canSeeCentralActivity = useMcpStore((s) => s.available === true);
  // A desktop voice call with this session (open, or ended with its transcript kept): its CALL tab shows that call
  // (Dec 24 2026: several calls, each session's tab shows its own).
  const hasCall = useSessionHasCall(displaySession?.sessionId);
  const callLive = useVoiceCallStore((s) => {
    const id = displaySession?.sessionId;
    const call = id ? callOfSession(s.calls, id) : undefined;
    return call ? call.phase === 'live' : s.phase === 'live' && s.target?.sessionId === id;
  });
  // Its saved calls (Dec 15 2026): the CALL tab stays for review while it has any; the Voice central's card lists the
  // Voice-central calls. Not for another computer's session.
  const voiceCentralId = useVoiceCentralId();
  const historyKey = callHistoryKey(displaySession ?? undefined, voiceCentralId);
  const callHistory = useCallHistory(historyKey);
  // Another computer's session shown here instead of this one's (remoteViewStore). This computer's tabs stay mounted
  // underneath, hidden, so coming back finds its terminal, scroll and project tree as they were.
  const remote = useRemoteViewStore((s) => s.shown);
  // On screen is seen: its finish leaves the Finished list on every device (Dec 29 2026). Under the calls panel it isn't.
  const underCalls = useUiStore((s) => s.callFocusOpen);
  useFinishedSeen(detailPanelMinimized || underCalls ? null : remote?.sessionId ?? selectedSessionId, remote?.computerId ?? null, windowFocused);
  const visitedRemote = useRemoteViewStore((s) => s.recent.length > 0);

  // Recently-visited sessions whose ProjectTabContainers stay mounted, ordered
  // least- → most-recently-used (Map preserves insertion order; the active
  // session is re-inserted on every visit so it is always last).
  //
  // This is an LRU rather than "every session ever visited": each mounted
  // container holds a react-arborist file tree, its own file-content cache,
  // rendered markdown, and — for PDFs — an <iframe> that costs a whole
  // Chromium pdf-renderer process. Keeping them all alive grew the renderer
  // past 400 MB over a day of use, with orphaned pdf-renderer helpers left
  // behind. Open file tabs, sub-tabs and scroll positions are persisted to
  // localStorage by ProjectTabContainer/ProjectTab, so an evicted session
  // re-hydrates its layout on the next visit instead of losing it.
  const [visitedProjects, setVisitedProjects] = useState<Map<string, { projectPath: string; sessionId: string }>>(new Map());
  useEffect(() => {
    if (!displaySession?.projectPath || !displaySession?.sessionId) return;
    setVisitedProjects((prev) => {
      const sessionId = displaySession.sessionId;
      const oldId = displaySession.replacesId;
      const needsRekey = Boolean(oldId && prev.has(oldId));

      // Already the most-recently-used entry and nothing to migrate — leaving
      // the Map identity alone avoids a pointless re-render of every container.
      if (!needsRekey && isMostRecentProject(prev, sessionId)) return prev;

      const next = new Map(prev);

      // When session is re-keyed (e.g. after /clear), migrate localStorage keys
      // from old sessionId to new so file tabs and project sub-tabs are preserved.
      if (oldId && prev.has(oldId)) {
        next.delete(oldId);
        // Migrate project-tabs localStorage
        const oldProjKey = `agent-manager:project-tabs:session:${oldId}`;
        const newProjKey = `agent-manager:project-tabs:session:${displaySession.sessionId}`;
        try {
          const projRaw = localStorage.getItem(oldProjKey);
          if (projRaw) {
            localStorage.setItem(newProjKey, projRaw);
            localStorage.removeItem(oldProjKey);
            // Migrate file-tabs localStorage for each sub-tab
            const parsed = JSON.parse(projRaw);
            if (Array.isArray(parsed.tabs)) {
              for (const tab of parsed.tabs) {
                const oldFileKey = `agent-manager:file-tabs:${oldId}:${tab.id}`;
                const newFileKey = `agent-manager:file-tabs:${displaySession.sessionId}:${tab.id}`;
                const fileRaw = localStorage.getItem(oldFileKey);
                if (fileRaw) {
                  localStorage.setItem(newFileKey, fileRaw);
                  localStorage.removeItem(oldFileKey);
                }
              }
            }
          }
        } catch { /* ignore migration errors */ }
      }

      return retainRecentProjects(
        next,
        sessionId,
        { projectPath: displaySession.projectPath!, sessionId },
        MAX_MOUNTED_PROJECTS,
        isProjectEditing,
      );
    });
  }, [displaySession?.sessionId, displaySession?.projectPath, displaySession?.replacesId]);

  // ---- Panel search state ----
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    // Focus input on next tick so it's mounted/visible
    setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchMatchIndex(0);
    document.querySelectorAll('.search-highlight-active').forEach((el) =>
      el.classList.remove('search-highlight-active'),
    );
  }, []);

  // Listen for the custom event dispatched by the keyboard shortcut handler
  useEffect(() => {
    const handler = () => openSearch();
    document.addEventListener('detail-panel:find', handler);
    return () => document.removeEventListener('detail-panel:find', handler);
  }, [openSearch]);

  // Reset match index when query changes
  useEffect(() => { setSearchMatchIndex(0); }, [searchQuery]);

  // Close search when session changes
  useEffect(() => { closeSearch(); }, [selectedSessionId, closeSearch]);

  // What the CONVERSATION tab reports as matching, or null when that tab is not
  // mounted. Reset below on tab change — DetailTabs renders only the active
  // tab's content (`contentMap[effectiveTab]`), so a stale count would survive.
  const [convMatchCount, setConvMatchCount] = useState<number | null>(null);

  // Compute match count. The conversation view is authoritative when mounted:
  // it highlights assistant/tool/event/system rows too, so counting
  // promptHistory here reported e.g. "1/2" while 7 rows were lit. That count
  // drives navigateMatch's modulo over the `.search-highlight` nodes, so a
  // wrong number doesn't just misread — it makes ▲▼ skip real matches.
  const searchMatchCount = useMemo(() => {
    if (!displaySession || !searchQuery) return 0;
    if (convMatchCount !== null) return convMatchCount;
    const q = searchQuery.toLowerCase();
    let count = 0;
    for (const p of displaySession.promptHistory ?? []) {
      if (p.text.toLowerCase().includes(q)) count++;
    }
    return count;
  }, [displaySession, searchQuery, convMatchCount]);

  // navigateMatch is defined below, after activeTab/setExternalTab are declared

  // #10: Close on Escape — close search first, restore if minimized
  useEffect(() => {
    if (!selectedSessionId) return;
    // An Escape that a dialog takes is the dialog's: the app's shortcut handler
    // (registered first, in App) closes it before this one runs, so whether one
    // was open is noted on the way down, in the capture phase. Without this, a
    // dialog over the LIVE board (a card's kill) brought a minimized panel back.
    let dialogWasOpen = false;
    const note = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dialogWasOpen = useUiStore.getState().activeModal !== null;
    };
    const handler = (e: KeyboardEvent) => {
      // Under the calls focus panel (Dec 24 2026) this panel is hidden: its Escape is the focus panel's.
      if (useUiStore.getState().callFocusOpen) return;
      if (e.key === 'Escape' && !dialogWasOpen && !(e.target as HTMLElement)?.closest?.('.xterm')) {
        if (searchOpen) {
          closeSearch();
        } else if (maximized) {
          setMaximized(false);
        } else if (detailPanelMinimized) {
          restoreDetailPanel();
        }
        // No deselect — pressing Esc while viewing output would reset scroll position
      }
    };
    window.addEventListener('keydown', note, true);
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', note, true);
      window.removeEventListener('keydown', handler);
    };
  }, [selectedSessionId, searchOpen, closeSearch, detailPanelMinimized, restoreDetailPanel, maximized, setMaximized]);

  // Reset minimized state when a new session is selected
  useEffect(() => {
    if (selectedSessionId) restoreDetailPanel();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId]);

  // Exit maximized mode when the panel closes (no session) so reopening always
  // starts with the session strip visible.
  useEffect(() => {
    if (!selectedSessionId && maximized) setMaximized(false);
  }, [selectedSessionId, maximized, setMaximized]);

  // Persist selection
  useEffect(() => {
    if (selectedSessionId) {
      try {
        localStorage.setItem('selected-session', selectedSessionId);
      } catch {
        // ignore
      }
    } else {
      try {
        localStorage.removeItem('selected-session');
      } catch {
        // ignore
      }
    }
  }, [selectedSessionId]);

  const [activeTab, setActiveTab] = useState<string>(() => {
    try { return localStorage.getItem('active-tab') || 'terminal'; } catch { return 'terminal'; }
  });

  // Switch to project tab when a file link is opened in the app. A subscription, not an effect on the
  // value: ProjectTabContainer clears outside-folder and folder requests before React renders (Dec 4 2026).
  const [externalTab, setExternalTab] = useState<string | null>(null);
  const fileOpenClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const switchToProjectTab = useCallback(() => {
    setExternalTab('project');
    // Clear after a tick so the tab switch takes effect (and a second click switches again)
    if (fileOpenClearRef.current) clearTimeout(fileOpenClearRef.current);
    fileOpenClearRef.current = setTimeout(() => setExternalTab(null), 50);
  }, []);
  useProjectTabOnFileOpen(switchToProjectTab);

  useEffect(() => () => { if (fileOpenClearRef.current) clearTimeout(fileOpenClearRef.current); }, []);

  // Keyboard shortcuts dispatch detailTabs:switchTab to jump between tabs
  useEffect(() => {
    let clearId: ReturnType<typeof setTimeout> | null = null;
    const handler = (e: Event) => {
      const tabId = (e as CustomEvent<{ tabId?: string }>).detail?.tabId;
      if (!tabId) return;
      const shown = tabId === 'queue' ? 'terminal' : tabId;
      setExternalTab(shown);
      setActiveTab(shown); // DetailTabs reports only its own clicks; the search's ▼ asks which tab is open
      if (clearId) clearTimeout(clearId);
      clearId = setTimeout(() => setExternalTab(null), 50);
    };
    document.addEventListener('detailTabs:switchTab', handler);
    return () => {
      document.removeEventListener('detailTabs:switchTab', handler);
      if (clearId) clearTimeout(clearId);
    };
  }, []);

  // Track active tab accurately (ref avoids stale closure in navigateMatch)
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // ConversationView unmounts when another tab is active, so it can no longer
  // report — drop its count and fall back to the prompt-based estimate.
  useEffect(() => {
    if (activeTab !== 'conversation') setConvMatchCount(null);
  }, [activeTab]);

  // Navigate to prev/next highlighted match — auto-switches to conversation tab when needed
  const navigateMatch = useCallback((direction: 'prev' | 'next') => {
    if (searchMatchCount === 0) return;

    setSearchMatchIndex((prev) => {
      const next = direction === 'next'
        ? (prev + 1) % searchMatchCount
        : (prev - 1 + searchMatchCount) % searchMatchCount;

      const scrollToHighlight = () => {
        requestAnimationFrame(() => {
          const highlights = Array.from(
            document.querySelectorAll<HTMLElement>('.search-highlight'),
          );
          document.querySelectorAll('.search-highlight-active').forEach((el) =>
            el.classList.remove('search-highlight-active'),
          );
          const el = highlights[next];
          el?.classList.add('search-highlight-active');
          el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
      };

      if (activeTabRef.current !== 'conversation') {
        setActiveTab('conversation');
        activeTabRef.current = 'conversation';
        setExternalTab('conversation');
        setTimeout(() => {
          setExternalTab(null);
          scrollToHighlight();
        }, 80);
      } else {
        scrollToHighlight();
      }

      return next;
    });
  }, [searchMatchCount]);

  const remotePanel = remote || visitedRemote ? (
    <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
      <RemoteSessionPanel view={remote} />
    </Suspense>
  ) : null;

  if (!displaySession) {
    // ⌘E can show another computer's session before any of this one's was ever opened.
    if (!remote) return null;
    return (
      <div className={styles.detailOverlay}>
        <ResizablePanel fullscreen>
          <div className={styles.panelInner}>
            <div className={styles.mainCol}>{remotePanel}</div>
          </div>
        </ResizablePanel>
      </div>
    );
  }

  const durText = formatDuration(Date.now() - displaySession.startedAt);
  const statusLabel = getStatusLabel(displaySession.status);
  const isDisconnected = displaySession.status === 'ended';
  const neonColor = displaySession.accentColor || PALETTE[(displaySession.colorIndex ?? 0) % PALETTE.length];
  const statusColor: Record<string, string> = {
    idle: 'var(--accent-green)', prompting: 'var(--accent-cyan)', working: 'var(--accent-orange)',
    waiting: 'var(--accent-cyan)', approval: 'var(--accent-yellow)', input: 'var(--accent-purple)',
    ended: 'var(--accent-red)', connecting: 'var(--text-dim)',
  };

  if (detailPanelMinimized) {
    return (
      <DraggableMiniBadge
        title={sessionDisplayTitle(displaySession)}
        color={neonColor}
        onRestore={restoreDetailPanel}
      />
    );
  }

  // When the nav bar is docked left, the panel becomes a horizontal row
  // (rail | content). Maximized mode always collapses back to the slim top bar.
  const navLeft = navPosition === 'left' && !maximized;

  // Compact top bar — title, status, model, controls all in one row.
  const sessionHeader = (
    <SessionSwitcher
      currentSession={displaySession}
      sessions={sessions}
      onSwitch={selectSession}
      statusLabel={statusLabel}
      duration={durText}
      isDisconnected={isDisconnected}
      onClose={minimizeDetailPanel}
      wideRail={wideWindow && navLeft && !remote}
      model={displaySession.model}
      controls={
        // This session's own controls (kill, restart, share…) would act on it, not on the one shown from another computer.
        remote ? undefined : (
          <SessionControlBar
            session={displaySession}
          />
        )
      }
    />
  );

  return (
    <div className={styles.detailOverlay} style={!session && !remote ? { display: 'none' } : undefined}>
      <ResizablePanel fullscreen>
        <div className={`${styles.panelInner}${navLeft ? ` ${styles.panelInnerLeft}` : ''}`}>
        {sessionHeader}

        {/* Tabs and content */}
        <div className={styles.mainCol}>
        {remotePanel}
        <div className={styles.localTabs} hidden={!!remote}>
        <DetailTabs
          hasTerminal={!!displaySession.terminalId}
          terminalContent={
            <TerminalContent
              sessionId={displaySession.sessionId}
              terminalId={displaySession.terminalId}
              source={displaySession.source}
              status={displaySession.status}
              projectPath={displaySession.projectPath}
            />
          }
          promptsContent={
            <ConversationView
              sessionId={displaySession.sessionId}
              transcriptPath={displaySession.transcriptPath}
              prompts={displaySession.promptHistory || []}
              responses={displaySession.responseLog || []}
              toolCalls={displaySession.toolLog || []}
              events={displaySession.events || []}
              previousSessions={displaySession.previousSessions}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              onMatchCountChange={setConvMatchCount}
              projectPath={displaySession.projectPath}
            />
          }
          aiPopupsContent={
            <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
              <AiPopupHistory
                sessionId={displaySession.sessionId}
                projectPath={displaySession.projectPath}
              />
            </Suspense>
          }
          agentsContent={
            <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
              <AgentsTab sessionId={displaySession.sessionId} />
            </Suspense>
          }
          notesContent={IS_LITE ? undefined : (
            <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
              <NotesTab sessionId={displaySession.sessionId} projectPath={displaySession.projectPath} />
            </Suspense>
          )}
          activityContent={
            displaySession.central && canSeeCentralActivity ? (
              <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
                <CentralActivity centralId={displaySession.central.centralId} />
              </Suspense>
            ) : undefined
          }
          callContent={
            hasCall ? (
              <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
                <CallTranscript projectPath={displaySession.projectPath} sessionId={displaySession.sessionId} />
              </Suspense>
            ) : callHistory.calls.length > 0 ? (
              <Suspense fallback={<div className={styles.tabEmpty}>Loading…</div>}>
                <CallHistory calls={callHistory.calls} onChanged={callHistory.reload} sessionTitle={sessionDisplayTitle(displaySession)} />
              </Suspense>
            ) : undefined
          }
          callLive={callLive}
          callUnreviewed={callHistory.unreviewed}
          projectContent={
            displaySession.projectPath
              ? <div style={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden', height: '100%' }}>
                  {/* One boundary around the whole set: the chunk is shared, so
                      once it resolves every mounted container renders at once. */}
                  <Suspense fallback={<div className={styles.tabEmpty}>Loading project browser…</div>}>
                    {Array.from(visitedProjects.entries()).map(([sid, info]) => {
                      const isActive = sid === displaySession.sessionId;
                      return (
                        <div key={sid} style={{
                          position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
                          visibility: isActive ? 'visible' : 'hidden',
                          pointerEvents: isActive ? 'auto' : 'none',
                          zIndex: isActive ? 1 : 0,
                          display: 'flex', flexDirection: 'column',
                        }}>
                          <ProjectTabContainer projectPath={info.projectPath} sessionId={info.sessionId} />
                        </div>
                      );
                    })}
                  </Suspense>
                </div>
              : <div className={styles.tabEmpty}>No project path detected for this session</div>
          }
          commandsContent={
            // A paired phone never opens a plain shell on the Mac (AASC-28): say so
            // instead of a terminal that can never connect. Lite and Full alike (Nov 10 2026): a
            // session launched without the shell gets CONNECT TERMINAL, never a blank tab, and
            // the shell opens only on that click (each one is a PTY).
            isNativeMobileApp() ? <Suspense fallback={null}><CommandsUnavailable /></Suspense> : (
              <OpsTerminalContent
                sessionId={displaySession.sessionId}
                opsTerminalId={displaySession.opsTerminalId ?? null}
                projectPath={displaySession.projectPath}
              />
            )
          }
          onTabChange={setActiveTab}
          sessionId={displaySession.sessionId}
          externalActiveTab={externalTab}
          searchQuery={searchQuery}
          searchOpen={searchOpen}
          searchMatchCount={searchMatchCount}
          searchMatchIndex={searchMatchIndex}
          onSearchChange={setSearchQuery}
          onSearchClose={closeSearch}
          onSearchPrev={() => navigateMatch('prev')}
          onSearchNext={() => navigateMatch('next')}
          searchInputRef={searchInputRef}
        />
        </div>
        </div>

        {/* Modals — only mount when their modal is active to avoid unnecessary
            zustand subscriptions during DetailPanel mount (reduces cascading re-renders). */}
        <LazyModal modalId={KILL_MODAL_ID}><KillConfirmModal /></LazyModal>
        <LazyModal modalId={ROOM_KILL_MODAL_ID}><RoomKillConfirmModal /></LazyModal>
        </div>
      </ResizablePanel>
    </div>
  );
}
