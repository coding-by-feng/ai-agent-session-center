/**
 * RemoteSessionPanel — another computer's shared session in this window's panel (Dec 3 2026).
 *
 *   ┌ 🖥 Studio Mac › Exmouth fix · ● working ─────────── ⧉  ✕ ┐
 *   │ live terminal: watch, type, resize, scrollback            │
 *   └───────────────────────────────────────────────────────────┘
 *
 * It runs over the relay main holds to that computer (one socket per computer, its sign-in never in this page):
 * `remotes.relay.open/close` while retained, state and frames as events. A RemoteRelaySocket per connection stands in
 * for the WebSocket, so `useTerminal` drives that terminal as it drives this computer's own. Only the terminal comes
 * across: ⧉ opens that computer's whole dashboard in its own window, as the strip's frame button does.
 * Typing `/` after prompt text opens the terminal command list with THAT computer's skills and commands
 * (`remotes.relay.commands`, Dec 14 2026), never this one's; nothing opens when it can't answer.
 * Plan Part B (Dec 19 2026): where that computer lets people here read it, Conversation and Queue tabs beside the
 * terminal, and its open dialog answered here by its id (RemoteSessionTabs).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTerminal } from '@/hooks/useTerminal';
import { RemoteRelaySocket } from '@/lib/remoteRelaySocket';
import { statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { REMOTE_RECENT_MAX, useRemoteViewStore, type RemoteView } from '@/stores/remoteViewStore';
import IconButton from '@/components/ui/IconButton';
import DetachIcon from '@/components/ui/DetachIcon';
import Button from '@/components/ui/Button';
import { openRemoteSession } from './openRemoteSession';
import { remoteNotice } from '@/lib/remoteSessionNotice';
import { fetchRemoteCommandIndex } from '@/lib/commandIndex';
import TerminalToolbar from '@/components/terminal/TerminalToolbar';
import TerminalSearchBar, { type TerminalSearchState } from '@/components/terminal/TerminalSearchBar';
import TerminalCommandMenu from '@/components/terminal/TerminalCommandMenu';
import type { RemoteRelayAPI, RemoteRelaySession, RemoteRelayState } from '@/types/electron';
import { RemoteConversation, RemoteDialogCard, RemoteQueue, RemoteTabBar, type RemoteTab } from './RemoteSessionTabs';
import { useRemoteControl } from '@/hooks/useRemoteControl';
import { levelAllows } from '@/lib/computersApi';
import { runRemoteAct } from './runRemoteAct';
import RemoteFilesTab from './RemoteFilesTab';
import term from '@/styles/modules/Terminal.module.css';
import styles from '@/styles/modules/RemoteSessionPanel.module.css';

interface Props {
  view: RemoteView | null;
  /** Tests only: the relay; `window.electronAPI.remotes.relay` otherwise. */
  relay?: RemoteRelayAPI;
}

interface Denied {
  /** The connection it came on: a reconnect drops it. */
  socket: RemoteRelaySocket | null;
  terminalId: string | null;
  by: string | null;
  at: number;
}

interface RelayView {
  /** `computerId:retry`: a view from an earlier connection reads as connecting. */
  key: string;
  state: RemoteRelayState;
  message: string | null;
  sessions: ReadonlyMap<string, RemoteRelaySession> | null;
  socket: RemoteRelaySocket | null;
  denied: Denied | null;
}

/** "Another device is driving" stays up this long, unless a new refusal replaces it. */
const DENIED_SHOW_MS = 8_000;

const freshView = (key: string): RelayView => ({ key, state: 'connecting', message: null, sessions: null, socket: null, denied: null });

/** The relay's state, its sessions and a socket for each time it is open. */
function useRelay(relay: RemoteRelayAPI | undefined, computerId: string, retry: number): RelayView {
  const key = `${computerId}:${retry}`;
  const [view, setView] = useState<RelayView>(() => freshView(key));

  useEffect(() => {
    if (!relay) return;
    let current: RemoteRelaySocket | null = null;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const update = (patch: (v: RelayView) => Partial<RelayView>) =>
      setView((v) => {
        const base = v.key === key ? v : freshView(key);
        return { ...base, ...patch(base) };
      });
    const off = relay.onEvent((event) => {
      if (event.id !== computerId) return;
      switch (event.kind) {
        case 'state': {
          if (event.state === 'open') {
            if (!current || current.readyState !== 1) current = new RemoteRelaySocket(computerId, relay);
          } else {
            current?.close();
            current = null;
          }
          const socket = current;
          update(() => ({ state: event.state, message: event.message, socket, ...(!socket && { sessions: null }) }));
          return;
        }
        case 'sessions':
          update(() => ({ sessions: new Map(event.sessions.map((s) => [s.sessionId, s])) }));
          return;
        case 'session':
          update((v) => ({ sessions: new Map(v.sessions ?? []).set(event.session.sessionId, event.session) }));
          return;
        case 'removed':
          update((v) => {
            const sessions = new Map(v.sessions ?? []);
            sessions.delete(event.sessionId);
            return { sessions };
          });
          return;
        case 'frame': {
          let msg: { type?: string; terminalId?: string | null; by?: string | null };
          try {
            msg = JSON.parse(event.data);
          } catch {
            return;
          }
          if (msg.type !== 'control_denied') {
            current?.deliver(event.data);
            return;
          }
          const at = Date.now();
          const socket = current;
          update(() => ({ denied: { socket, terminalId: msg.terminalId ?? null, by: msg.by ?? null, at } }));
          const timer = setTimeout(() => {
            timers.delete(timer);
            setView((v) => (v.denied?.at === at ? { ...v, denied: null } : v));
          }, DENIED_SHOW_MS);
          timers.add(timer);
        }
      }
    });
    void relay.open(computerId);
    return () => {
      off();
      for (const timer of timers) clearTimeout(timer);
      current?.close();
      void relay.close(computerId);
    };
  }, [relay, computerId, key]);

  return view.key === key ? view : freshView(key);
}

function sameSession(a: RemoteView, b: RemoteView) {
  return a.computerId === b.computerId && a.sessionId === b.sessionId;
}

/** Only retain terminals visited in this mounted panel. History alone never opens a connection. */
export default function RemoteSessionPanel({ view, relay = window.electronAPI?.remotes?.relay }: Props) {
  const [retained, setRetained] = useState<RemoteView[]>([]);
  if (view && (!retained[0] || !sameSession(retained[0], view) || retained[0].computerName !== view.computerName)) {
    setRetained([view, ...retained.filter((v) => !sameSession(v, view))].slice(0, REMOTE_RECENT_MAX));
  }
  const clear = useRemoteViewStore((state) => state.clear);
  const close = (target: RemoteView) => {
    setRetained((views) => views.filter((v) => !sameSession(v, target)));
    clear();
  };
  const computers = new Set(retained.map((v) => v.computerId));
  return [...computers].map((id) => (
    <ComputerPanels key={id} computerId={id} relay={relay} shown={view}
      views={retained.filter((v) => v.computerId === id)} onClose={close} />
  ));
}

/** One socket and one retry lifecycle per computer, regardless of the number of its tabs. */
function ComputerPanels({ computerId, relay, shown, views, onClose }: {
  computerId: string;
  relay?: RemoteRelayAPI;
  shown: RemoteView | null;
  views: RemoteView[];
  onClose: (view: RemoteView) => void;
}) {
  const [retry, setRetry] = useState(0);
  const connection = useRelay(relay, computerId, retry);
  return views.map((view) => (
    <SessionPane key={view.sessionId} view={view} relay={relay} connection={connection}
      active={!!shown && sameSession(view, shown)} onRetry={() => setRetry((n) => n + 1)} onClose={() => onClose(view)} />
  ));
}

function SessionPane({ view, relay, connection, active, onRetry, onClose }: {
  view: RemoteView;
  relay?: RemoteRelayAPI;
  connection: RelayView;
  active: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { computerId, computerName, sessionId } = view;
  const { state, message, sessions, socket, denied } = connection;
  const session = sessions?.get(sessionId) ?? null;
  const terminalId = session?.status === 'ended' ? null : session?.terminalId ?? null;
  const control = useRemoteControl(computerId, sessionId);
  const [chosen, setTab] = useState<RemoteTab>('terminal');
  const showFiles = control.row?.files === 'read' || control.row?.files === 'write';
  const tab = !control.row || !control.level || control.level === 'off' || (chosen === 'files' && !showFiles) ? 'terminal' : chosen;
  const visible = active && tab === 'terminal';
  const [search, setSearch] = useState<TerminalSearchState>({ query: '', caseSensitive: false, regex: false });
  const [findSeq, setFindSeq] = useState(0);
  const openFind = useCallback(() => setFindSeq((n) => n + 1), []);
  const terminal = useTerminal({
    ws: socket as unknown as WebSocket | null, remote: true, onFindRequest: openFind,
  });
  const {
    containerRef, attach, detach, focusTerminal, setInputTap, getCaretRect, sendKeys,
    handleTerminalOutput, handleTerminalReady, handleTerminalClosed, handleTerminalGeometry, handleTerminalCleared,
    isFullscreen, toggleFullscreen, clearXtermSelection, getSearchAddon,
  } = terminal;
  const closeFind = () => {
    setFindSeq(0);
    clearXtermSelection();
    focusTerminal();
  };

  useEffect(() => {
    if (terminalId) attach(terminalId);
    else detach();
  }, [terminalId, attach, detach]);

  // Returning to a session or reconnecting: type into it at once. (focusTerminal is a new function each render.)
  const focusRef = useRef(focusTerminal);
  useEffect(() => { focusRef.current = focusTerminal; });
  useEffect(() => {
    if (!visible || !terminalId || !socket) return;
    const frame = requestAnimationFrame(() => focusRef.current());
    return () => cancelAnimationFrame(frame);
  }, [terminalId, socket, visible]);

  const [closed, setClosed] = useState<string | null>(null);
  useEffect(() => {
    if (!socket) return;
    const handler = (event: { data: string }) => {
      try {
        const msg = JSON.parse(event.data);
        if (!terminalId || msg.terminalId !== terminalId) return;
        if (msg.type === 'terminal_output' && msg.terminalId) handleTerminalOutput(msg.terminalId, msg.data);
        else if (msg.type === 'terminal_geometry' && msg.terminalId && typeof msg.cols === 'number') handleTerminalGeometry(msg.terminalId, msg.cols);
        else if (msg.type === 'terminal_cleared' && msg.terminalId) handleTerminalCleared(msg.terminalId);
        else if (msg.type === 'terminal_ready' && msg.terminalId) {
          handleTerminalReady(msg.terminalId);
          setClosed(null);
        } else if (msg.type === 'terminal_closed' && msg.terminalId) {
          handleTerminalClosed(msg.terminalId, msg.reason);
          setClosed(msg.terminalId);
        }
      } catch {
        // Not a terminal frame.
      }
    };
    socket.addEventListener('message', handler);
    return () => socket.removeEventListener('message', handler);
  }, [socket, terminalId, handleTerminalOutput, handleTerminalGeometry, handleTerminalCleared, handleTerminalReady, handleTerminalClosed]);

  // The `/` list: that computer's catalog for this session, through the relay (an older preload has no call).
  const cli = session?.cliSource === 'claude' || session?.cliSource === 'codex' ? session.cliSource : null;
  const loadCommands = relay?.commands;
  const loadEntries = useCallback(
    (c: 'claude' | 'codex') =>
      loadCommands
        ? fetchRemoteCommandIndex(computerId, sessionId, c, () => loadCommands(computerId, sessionId, c))
        : Promise.resolve([]),
    [loadCommands, computerId, sessionId],
  );

  const title = session?.title || session?.projectName || 'Session';
  const [restarting, setRestarting] = useState(false);
  const restart = async () => {
    if (restarting || !window.confirm(`Restart "${title}" on ${computerName}? The current turn will stop.`)) return;
    setRestarting(true);
    try {
      await runRemoteAct(computerId, sessionId, 'restart');
    } finally {
      setRestarting(false);
    }
  };
  const notice = remoteNotice({
    hasRelay: !!relay, state, message, computerName, sessionsLoaded: sessions !== null, session, terminalId,
    closed: closed !== null && closed === terminalId,
  });
  const retryable = state === 'offline' || state === 'error' || state === 'pending' || state === 'revoked';
  const showDenied = !!denied && denied.socket === socket && (denied.terminalId === null || denied.terminalId === terminalId);

  return (
    <section hidden={!active} className={`${styles.panel}${visible && isFullscreen ? ` ${styles.fullscreen}` : ''}`} aria-label={`${title} on ${computerName}`} data-testid="remote-session-panel">
      <header className={styles.header}>
        <span className={styles.computer} title={`Shared from ${computerName}`}>{computerName}</span>
        <span className={styles.sep} aria-hidden="true">›</span>
        <span className={styles.title} title={title}>{title}</span>
        {session && (
          <span className={styles.status}>
            <span className={styles.dot} style={{ background: statusColor(session.status) }} aria-hidden="true" />
            {statusLabel(session.status)}
          </span>
        )}
        <span className={styles.actions}>
          <IconButton
            size="sm"
            label="Open dashboard"
            ariaLabel={`Open ${computerName}'s dashboard`}
            description="Open this computer's whole dashboard in its own window"
            onClick={() => void openRemoteSession(computerId, computerName, sessionId)}
          >
            <DetachIcon size={12} />
          </IconButton>
          <IconButton size="sm" label="Close" ariaLabel={`Close ${title} on ${computerName}`} onClick={onClose}>
            <span aria-hidden="true">✕</span>
          </IconButton>
        </span>
      </header>
      {showDenied && denied && (
        <div className={styles.denied} role="status">
          {denied.by ? `${denied.by} is driving this session there.` : 'Another device is driving this session there.'}
          {' '}Your keys weren’t sent.
        </div>
      )}
      {active && control.row && control.level && control.level !== 'off' && (
        <RemoteTabBar tab={tab} onTab={setTab} queueCount={control.row?.queueCount ?? 0} files={showFiles} />
      )}
      {active && control.level && control.row?.request && (
        <RemoteDialogCard computerId={computerId} sessionId={sessionId} request={control.row.request} level={control.level} />
      )}
      {active && control.row && tab === 'conversation' && <RemoteConversation computerId={computerId} sessionId={sessionId} />}
      {active && control.row && tab === 'queue' && control.level && <RemoteQueue computerId={computerId} sessionId={sessionId} level={control.level} />}
      {active && control.row && tab === 'files' && showFiles && <RemoteFilesTab key={`${computerId}:${sessionId}`} computerId={computerId} sessionId={sessionId} />}
      <div className={`${styles.body} ${term.wrapper}`} hidden={tab !== 'terminal'}>
        {visible && !notice && terminalId && (
          <TerminalToolbar
            onFullscreen={toggleFullscreen}
            isFullscreen={isFullscreen}
            onSendEscape={terminal.sendEscape}
            onSendArrowUp={terminal.sendArrowUp}
            onSendArrowDown={terminal.sendArrowDown}
            onSendEnter={terminal.sendEnter}
            onPaste={terminal.pasteToTerminal}
            onScrollToBottom={terminal.scrollToBottom}
            autoScrollEnabled={terminal.autoScrollEnabled}
            onToggleAutoScroll={terminal.toggleAutoScroll}
            onRefreshOutput={terminal.refreshOutput}
            onRestart={levelAllows(control.level, 'manage') && control.row ? restart : undefined}
            restartPending={restarting}
            onToggleSearch={findSeq ? closeFind : openFind}
            searchOpen={!!findSeq}
          />
        )}
        <div className={styles.screen}>
          {visible && !notice && terminalId && findSeq > 0 && (
            <TerminalSearchBar {...search} terminalId={terminalId} getAddon={getSearchAddon}
              openSeq={findSeq} onChange={(patch) => setSearch((cur) => ({ ...cur, ...patch }))} onClose={closeFind} />
          )}
          <div ref={containerRef} className={`${term.container} ${styles.terminal}`} hidden={!terminalId} />
        </div>
        {visible && !notice && terminalId && cli && loadCommands && (
          <TerminalCommandMenu
            key={`${computerId}:${terminalId}`}
            cli={cli}
            setInputTap={setInputTap}
            getCaretRect={getCaretRect}
            sendKeys={sendKeys}
            loadEntries={loadEntries}
          />
        )}
        {notice && (
          <div className={styles.notice} role={state === 'connecting' ? 'status' : 'alert'}>
            <span>{notice}</span>
            {retryable && relay && <Button size="sm" onClick={onRetry}>Try again</Button>}
          </div>
        )}
      </div>
    </section>
  );
}
