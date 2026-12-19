/**
 * RemoteSessionPanel — another computer's shared session in this window's panel (Dec 3 2026).
 *
 *   ┌ 🖥 Studio Mac › Exmouth fix · ● working ─────────── ⧉  ✕ ┐
 *   │ live terminal: watch, type, resize, scrollback            │
 *   └───────────────────────────────────────────────────────────┘
 *
 * It runs over the relay main holds to that computer (one socket per computer, its sign-in never in this page):
 * `remotes.relay.open/close` while shown, state and frames as events. A RemoteRelaySocket per connection stands in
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
import { useRemoteViewStore, type RemoteView } from '@/stores/remoteViewStore';
import IconButton from '@/components/ui/IconButton';
import DetachIcon from '@/components/ui/DetachIcon';
import Button from '@/components/ui/Button';
import { openRemoteSession } from './openRemoteSession';
import { remoteNotice } from '@/lib/remoteSessionNotice';
import { fetchRemoteCommandIndex } from '@/lib/commandIndex';
import TerminalCommandMenu from '@/components/terminal/TerminalCommandMenu';
import type { RemoteRelayAPI, RemoteRelaySession, RemoteRelayState } from '@/types/electron';
import { RemoteConversation, RemoteDialogCard, RemoteQueue, RemoteTabBar, type RemoteTab } from './RemoteSessionTabs';
import { useRemoteControl } from '@/hooks/useRemoteControl';
import RemoteFilesTab from './RemoteFilesTab';
import term from '@/styles/modules/Terminal.module.css';
import styles from '@/styles/modules/RemoteSessionPanel.module.css';

interface Props {
  view: RemoteView;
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

function readTheme(): string {
  try {
    return localStorage.getItem('terminal-theme') || 'auto';
  } catch {
    return 'auto';
  }
}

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
          update(() => ({ state: event.state, message: event.message, socket }));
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

export default function RemoteSessionPanel({ view, relay: relayProp }: Props) {
  const relay = relayProp ?? window.electronAPI?.remotes?.relay;
  const { computerId, computerName, sessionId } = view;
  const [retry, setRetry] = useState(0);
  const { state, message, sessions, socket, denied } = useRelay(relay, computerId, retry);
  const session = sessions?.get(sessionId) ?? null;
  const terminalId = session?.terminalId ?? null;
  const [themeName] = useState(readTheme);
  const clear = useRemoteViewStore((s) => s.clear);
  const control = useRemoteControl(computerId, sessionId);
  const [tabFor, setTabFor] = useState<{ key: string; tab: RemoteTab }>({ key: '', tab: 'terminal' });
  const viewKey = `${computerId}:${sessionId}`;
  // Another session opens on its terminal; so does Files once its grant no longer allows reading them.
  const showFiles = control.row?.files === 'read' || control.row?.files === 'write';
  const chosen: RemoteTab = tabFor.key === viewKey ? tabFor.tab : 'terminal';
  const tab: RemoteTab = chosen === 'files' && !showFiles ? 'terminal' : chosen;
  const setTab = (next: RemoteTab) => setTabFor({ key: viewKey, tab: next });

  const {
    containerRef, attach, detach, focusTerminal, setInputTap, getCaretRect, sendKeys,
    handleTerminalOutput, handleTerminalReady, handleTerminalClosed, handleTerminalGeometry, handleTerminalCleared,
  } = useTerminal({ ws: socket as unknown as WebSocket | null, themeName, remote: true });

  useEffect(() => {
    if (terminalId) attach(terminalId);
    else detach();
  }, [terminalId, attach, detach]);

  // A new session or a reconnect: type into it at once. (focusTerminal is a new function each render.)
  const focusRef = useRef(focusTerminal);
  useEffect(() => { focusRef.current = focusTerminal; });
  useEffect(() => {
    if (!terminalId || !socket) return;
    const frame = requestAnimationFrame(() => focusRef.current());
    return () => cancelAnimationFrame(frame);
  }, [terminalId, socket]);

  const [closed, setClosed] = useState<string | null>(null);
  useEffect(() => {
    if (!socket) return;
    const handler = (event: { data: string }) => {
      try {
        const msg = JSON.parse(event.data);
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
  }, [socket, handleTerminalOutput, handleTerminalGeometry, handleTerminalCleared, handleTerminalReady, handleTerminalClosed]);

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
  const notice = remoteNotice({
    hasRelay: !!relay, state, message, computerName, sessionsLoaded: sessions !== null, session, terminalId,
    closed: closed !== null && closed === terminalId,
  });
  const retryable = state === 'offline' || state === 'error' || state === 'pending' || state === 'revoked';
  const showDenied = !!denied && denied.socket === socket && (denied.terminalId === null || denied.terminalId === terminalId);

  return (
    <section className={styles.panel} aria-label={`${title} on ${computerName}`} data-testid="remote-session-panel">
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
          <IconButton size="sm" label="Close" ariaLabel={`Close ${title} on ${computerName}`} onClick={clear}>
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
      {control.level && control.level !== 'off' && (
        <RemoteTabBar tab={tab} onTab={setTab} queueCount={control.row?.queueCount ?? 0} files={showFiles} />
      )}
      {control.level && control.row?.request && (
        <RemoteDialogCard computerId={computerId} sessionId={sessionId} request={control.row.request} level={control.level} />
      )}
      {tab === 'conversation' && <RemoteConversation computerId={computerId} sessionId={sessionId} />}
      {tab === 'queue' && control.level && <RemoteQueue computerId={computerId} sessionId={sessionId} level={control.level} />}
      {tab === 'files' && showFiles && <RemoteFilesTab key={`${computerId}:${sessionId}`} computerId={computerId} sessionId={sessionId} />}
      <div className={styles.body} hidden={tab !== 'terminal'}>
        <div ref={containerRef} className={`${term.container} ${styles.terminal}`} hidden={!terminalId} />
        {terminalId && cli && loadCommands && (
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
            {retryable && relay && <Button size="sm" onClick={() => setRetry((n) => n + 1)}>Try again</Button>}
          </div>
        )}
      </div>
    </section>
  );
}
