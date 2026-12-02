/**
 * PopoutTerminalView — the entire renderer when this window is a popped-out
 * floating terminal (Electron, loaded as `/?popout=terminal&terminalId=…`).
 *
 * It connects its own WebSocket + settings and hosts a single TerminalContainer
 * attached to the existing server PTY by id. While a float is popped out its
 * in-app panel is hidden, so this window is the sole WS subscriber; closing it
 * re-docks the in-app float (FloatingTerminalRoot listens for popout:closed).
 */
import { useEffect, useMemo } from 'react';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useSettingsInit } from '@/hooks/useSettingsInit';
import { useWsStore } from '@/stores/wsStore';
import TerminalContainer from '@/components/terminal/TerminalContainer';
import FileOpenChooser from '@/components/session/FileOpenChooser';
import DesktopCallHost from '@/components/voice/DesktopCallHost';
import styles from '@/styles/modules/PopoutTerminalView.module.css';

interface Props {
  terminalId: string;
  originSessionId?: string;
  label?: string;
}

export default function PopoutTerminalView({ terminalId, originSessionId, label }: Props) {
  useSettingsInit();
  // No token to pass: auth rides on the HttpOnly auth_token cookie, which every
  // same-origin window shares — login never hands JS a token at all.
  useWebSocket(null);
  const client = useWsStore((s) => s.client);
  // Re-derive the raw socket whenever the connection re-establishes. The
  // WsClient instance is stable across reconnects (it swaps its internal
  // socket in place), so memoizing on `client` alone pins every WS-transport
  // terminal to the dead pre-reconnect socket — output stops and input is
  // swallowed with no error. `connected` flips on each reconnect, forcing a
  // fresh getRawSocket() that useTerminal's [ws] effect then re-subscribes on.
  const connected = useWsStore((s) => s.connected);
  const ws = useMemo(() => client?.getRawSocket() ?? null, [client, connected]);

  // Native/browser-popup window chrome already shows this — an in-page title
  // strip would just duplicate it (and, unlike Electron's BrowserWindow title
  // option, a window.open() popup has no other way to get a real title).
  useEffect(() => {
    if (label) document.title = label;
  }, [label]);

  return (
    <div className={styles.root}>
      <div className={styles.body}>
        <TerminalContainer
          terminalId={terminalId}
          ws={ws}
          showReconnect={false}
          originSessionId={originSessionId ?? null}
        />
      </div>
      <FileOpenChooser />
      {/* A call started from this window's toolbar (Dec 2 2026). */}
      <DesktopCallHost />
    </div>
  );
}
