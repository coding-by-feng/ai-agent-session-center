/**
 * A WebSocket-shaped handle on the in-window relay to one paired computer (Dec 3 2026), so `useTerminal` and the
 * remote panel's frame listener drive another computer's terminal exactly as they drive this one's.
 *
 *   useTerminal ──send(json)──▶ RemoteRelaySocket ──relay.send(id, json)──▶ main ──▶ that computer's /ws
 *   panel listener ◀─'message' {data}── deliver(frame) ◀── relay 'frame' events
 *
 * One instance per connection: `useTerminal` subscribes once per socket object, so a new instance after a
 * reconnect is what makes it subscribe again (and get the scrollback replayed). A closed one sends nothing.
 */
import type { RemoteRelayAPI } from '@/types/electron';

type MessageListener = (event: { data: string }) => void;

export const RELAY_SOCKET_OPEN = 1;
export const RELAY_SOCKET_CLOSED = 3;

export class RemoteRelaySocket {
  readyState: number = RELAY_SOCKET_OPEN;
  private readonly listeners = new Set<MessageListener>();

  constructor(
    private readonly computerId: string,
    private readonly relay: Pick<RemoteRelayAPI, 'send'>,
  ) {}

  send(data: string): void {
    if (this.readyState !== RELAY_SOCKET_OPEN) return;
    this.relay.send(this.computerId, data);
  }

  addEventListener(type: string, listener: MessageListener): void {
    if (type === 'message') this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: MessageListener): void {
    if (type === 'message') this.listeners.delete(listener);
  }

  /** A frame from that computer, as a WebSocket message event would carry it. */
  deliver(data: string): void {
    if (this.readyState !== RELAY_SOCKET_OPEN) return;
    for (const listener of [...this.listeners]) listener({ data });
  }

  close(): void {
    this.readyState = RELAY_SOCKET_CLOSED;
    this.listeners.clear();
  }
}
