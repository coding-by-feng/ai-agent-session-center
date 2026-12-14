// The WebSocket-shaped handle on the in-window relay (Dec 3 2026).
import { describe, it, expect, vi } from 'vitest';
import { RemoteRelaySocket, RELAY_SOCKET_CLOSED, RELAY_SOCKET_OPEN } from './remoteRelaySocket';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';

describe('RemoteRelaySocket', () => {
  it('sends through the relay for its computer while open', () => {
    const relay = { send: vi.fn() };
    const socket = new RemoteRelaySocket(ID, relay);
    expect(socket.readyState).toBe(RELAY_SOCKET_OPEN);
    socket.send('{"type":"terminal_subscribe","terminalId":"term-1"}');
    expect(relay.send).toHaveBeenCalledWith(ID, '{"type":"terminal_subscribe","terminalId":"term-1"}');
  });

  it('delivers frames to message listeners as {data}, and only to message listeners', () => {
    const socket = new RemoteRelaySocket(ID, { send: vi.fn() });
    const onMessage = vi.fn();
    const onOpen = vi.fn();
    socket.addEventListener('message', onMessage);
    socket.addEventListener('open', onOpen);
    socket.deliver('{"type":"terminal_output"}');
    expect(onMessage).toHaveBeenCalledWith({ data: '{"type":"terminal_output"}' });
    expect(onOpen).not.toHaveBeenCalled();
    socket.removeEventListener('message', onMessage);
    socket.deliver('x');
    expect(onMessage).toHaveBeenCalledTimes(1);
  });

  it('once closed, sends and delivers nothing (a reconnect gets a new socket)', () => {
    const relay = { send: vi.fn() };
    const socket = new RemoteRelaySocket(ID, relay);
    const onMessage = vi.fn();
    socket.addEventListener('message', onMessage);
    socket.close();
    expect(socket.readyState).toBe(RELAY_SOCKET_CLOSED);
    socket.send('a');
    socket.deliver('b');
    expect(relay.send).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });
});
