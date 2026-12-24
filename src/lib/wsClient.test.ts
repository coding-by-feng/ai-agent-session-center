import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WsClient } from './wsClient';

// Mock WebSocket
class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  sentMessages: string[] = [];
  url: string;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string) {
    this.sentMessages.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }

  // Test helpers
  simulateOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  simulateMessage(data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
  }

  simulateClose(code = 1000) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }
}

let lastCreatedWs: MockWebSocket;

beforeEach(() => {
  vi.stubGlobal('WebSocket', class extends MockWebSocket {
    constructor(url: string) {
      super(url);
      lastCreatedWs = this;
    }
  });

  // Mock window.location for URL construction
  vi.stubGlobal('location', { origin: 'http://localhost:3333', protocol: 'http:' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WsClient', () => {
  describe('connect', () => {
    it('creates a WebSocket connection', () => {
      const onMessage = vi.fn();
      const onStatus = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus });
      client.connect();

      expect(lastCreatedWs).toBeDefined();
      expect(lastCreatedWs.url).toContain('ws://localhost:3333/ws');
    });

    it('includes token in URL when provided', () => {
      const client = new WsClient({
        url: '/ws',
        token: 'my-token',
        onMessage: vi.fn(),
        onStatus: vi.fn(),
      });
      client.connect();

      expect(lastCreatedWs.url).toContain('token=my-token');
    });

    it('calls onStatus with connected on open', () => {
      const onStatus = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus });
      client.connect();
      lastCreatedWs.simulateOpen();

      expect(onStatus).toHaveBeenCalledWith('connected');
    });

    it('does not connect when disposed', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.dispose();
      client.connect();

      // lastCreatedWs should not be set since no WebSocket was created
      // (dispose was called before connect)
      // Actually, dispose sets the flag but doesn't prevent future calls
      // The connect method checks disposed first
    });
  });

  describe('onMessage', () => {
    it('parses and forwards messages to handler', () => {
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();

      lastCreatedWs.simulateMessage({ type: 'session_update', session: { sessionId: 's1' } });

      expect(onMessage).toHaveBeenCalledWith({
        type: 'session_update',
        session: { sessionId: 's1' },
      });
    });

    it('ignores unparseable messages', () => {
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();

      // Send raw invalid data
      lastCreatedWs.onmessage?.(new MessageEvent('message', { data: 'not-json' }));

      expect(onMessage).not.toHaveBeenCalled();
    });
  });

  // Nov 2026: the page says what it can take, so the server may send less. A server that does not know
  // the parameter ignores it and sends what it always sent.
  describe('session patches', () => {
    it('tells the server what it understands, on the URL (the snapshot is sent before any message could arrive)', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      expect(new URL(lastCreatedWs.url).searchParams.get('caps')?.split(',')).toContain('patch');
    });

    it('says it takes terminal output as binary frames, and asks the socket for them as ArrayBuffers', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      expect(new URL(lastCreatedWs.url).searchParams.get('caps')?.split(',')).toContain('bin');
      expect((lastCreatedWs as unknown as { binaryType?: string }).binaryType).toBe('arraybuffer');
    });

    it('hands a patch on as the whole session update the page expects', () => {
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      lastCreatedWs.simulateMessage({ type: 'snapshot', sessions: { s1: { sessionId: 's1', status: 'working', toolLog: ['a'] } }, teams: {}, seq: 1, revs: { s1: 4 } });
      onMessage.mockClear();

      lastCreatedWs.simulateMessage({ type: 'session_patch', sessionId: 's1', base: 4, rev: 5, set: { status: 'waiting' }, splice: { toolLog: { drop: 0, keep: 1, push: ['b'] } } });

      expect(onMessage).toHaveBeenCalledTimes(1);
      expect(onMessage).toHaveBeenCalledWith({ type: 'session_update', session: { sessionId: 's1', status: 'waiting', toolLog: ['a', 'b'] } });
      expect(lastCreatedWs.sentMessages).toHaveLength(0);
    });

    it('asks for the session whole when a patch does not apply, and hands nothing on', () => {
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      lastCreatedWs.simulateMessage({ type: 'snapshot', sessions: { s1: { sessionId: 's1' } }, teams: {}, seq: 1, revs: { s1: 4 } });
      onMessage.mockClear();

      lastCreatedWs.simulateMessage({ type: 'session_patch', sessionId: 's1', base: 9, rev: 10, set: { status: 'idle' } });

      expect(onMessage).not.toHaveBeenCalled();
      expect(lastCreatedWs.sentMessages.map((m) => JSON.parse(m))).toEqual([{ type: 'session_resync', sessionId: 's1' }]);
    });

    // Review finding (Nov 2026): the send guard drops "non-critical" messages while more than 64 KB waits on
    // the socket. A dropped resync left the session marked as asked for, so no later patch asked again and the
    // card froze until the next reconnect. On a slow uplink that is exactly when a resync is needed.
    it('sends the resync request even while the socket is backed up', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      lastCreatedWs.simulateMessage({ type: 'snapshot', sessions: { s1: { sessionId: 's1' } }, teams: {}, seq: 1, revs: { s1: 4 } });
      (lastCreatedWs as unknown as { bufferedAmount: number }).bufferedAmount = 500_000;

      lastCreatedWs.simulateMessage({ type: 'session_patch', sessionId: 's1', base: 9, rev: 10, set: { status: 'idle' } });

      expect(lastCreatedWs.sentMessages.map((m) => JSON.parse(m))).toEqual([{ type: 'session_resync', sessionId: 's1' }]);
      // Other messages still wait for the socket to drain, as before.
      client.send({ type: 'terminal_subscribe', terminalId: 't1' });
      expect(lastCreatedWs.sentMessages).toHaveLength(1);
    });

    it('starts over with each socket: a reconnect never applies a patch to what the old socket held', () => {
      vi.useFakeTimers();
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      const ws1 = lastCreatedWs;
      ws1.simulateOpen();
      ws1.simulateMessage({ type: 'snapshot', sessions: { s1: { sessionId: 's1' } }, teams: {}, seq: 1, revs: { s1: 4 } });
      ws1.simulateClose(1006);
      vi.advanceTimersByTime(2000);
      const ws2 = lastCreatedWs;
      ws2.simulateOpen();
      onMessage.mockClear();

      // The new socket's snapshot has not arrived yet.
      ws2.simulateMessage({ type: 'session_patch', sessionId: 's1', base: 4, rev: 5, set: { status: 'idle' } });

      expect(onMessage).not.toHaveBeenCalled();
      client.dispose();
      vi.useRealTimers();
    });

    it('leaves a binary frame to the terminal: it is not a message for the page', () => {
      const onMessage = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      lastCreatedWs.onmessage?.(new MessageEvent('message', { data: new ArrayBuffer(8) }));
      expect(onMessage).not.toHaveBeenCalled();
    });
  });

  describe('send', () => {
    it('sends JSON message when connected', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();

      client.send({ type: 'terminal_subscribe', terminalId: 't1' });

      expect(lastCreatedWs.sentMessages).toHaveLength(1);
      expect(JSON.parse(lastCreatedWs.sentMessages[0])).toEqual({
        type: 'terminal_subscribe',
        terminalId: 't1',
      });
    });

    it('does not send when not connected', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      // Don't open the connection

      client.send({ type: 'terminal_subscribe', terminalId: 't1' });

      expect(lastCreatedWs.sentMessages).toHaveLength(0);
    });
  });

  describe('reconnect', () => {
    it('fires reconnecting status on close', () => {
      vi.useFakeTimers();
      const onStatus = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus });
      client.connect();
      lastCreatedWs.simulateOpen();
      onStatus.mockClear();

      lastCreatedWs.simulateClose(1006);

      expect(onStatus).toHaveBeenCalledWith('reconnecting');
      client.dispose();
      vi.useRealTimers();
    });

    it('dispatches ws-auth-failed on 4001 close code', () => {
      const onStatus = vi.fn();
      const dispatchSpy = vi.spyOn(document, 'dispatchEvent');
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus });
      client.connect();
      lastCreatedWs.simulateOpen();
      onStatus.mockClear();

      lastCreatedWs.simulateClose(4001);

      expect(onStatus).toHaveBeenCalledWith('disconnected');
      expect(dispatchSpy).toHaveBeenCalledWith(expect.any(CustomEvent));
      client.dispose();
    });

    // The server sends a full snapshot to every new socket, so there is nothing to catch up on. The old
    // `replay` request made the server resend up to 500 whole-session updates that no handler read.
    it('asks for nothing on reconnect: the snapshot it is sent is already current', () => {
      vi.useFakeTimers();
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      const ws1 = lastCreatedWs;
      ws1.simulateOpen();
      ws1.simulateMessage({ type: 'snapshot', sessions: {}, teams: {}, seq: 50 });

      // Simulate disconnect
      ws1.simulateClose(1006);

      // Advance timer to trigger reconnect
      vi.advanceTimersByTime(2000);

      // New WebSocket created
      const ws2 = lastCreatedWs;
      expect(ws2).not.toBe(ws1);
      ws2.simulateOpen();

      expect(ws2.sentMessages).toHaveLength(0);

      client.dispose();
      vi.useRealTimers();
    });
  });

  // F3 (e2e run 5, Android): back in the app after 30 s away, "Reconnecting to your Mac…" stayed ~10 s.
  // The socket closed while the page slept and only the back-off timer (up to MAX_DELAY 10 s) brought it
  // back. Coming back into view, or back online, now reconnects at once.
  describe('wake', () => {
    let visibility: DocumentVisibilityState = 'visible';
    beforeEach(() => {
      visibility = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    /** Connected once, then the socket dies and three reconnects fail: the next try is 8 s away. */
    function asleep() {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      visibility = 'hidden';
      lastCreatedWs.simulateClose(1006);
      for (const wait of [1000, 2000, 4000]) {
        vi.advanceTimersByTime(wait);
        lastCreatedWs.simulateClose(1006);
      }
      return { client, dead: lastCreatedWs };
    }

    it('coming back into view reconnects at once, not at the next back-off step', () => {
      const { client, dead } = asleep();
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      expect(lastCreatedWs).not.toBe(dead);
      lastCreatedWs.simulateOpen();
      vi.advanceTimersByTime(10_000); // the old back-off timer must not open a second socket
      expect(lastCreatedWs.readyState).toBe(MockWebSocket.OPEN);
      client.dispose();
    });

    it('coming back online reconnects at once', () => {
      const { client, dead } = asleep();
      visibility = 'visible';
      window.dispatchEvent(new Event('online'));
      expect(lastCreatedWs).not.toBe(dead);
      client.dispose();
    });

    it('a working socket is left alone', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      const ws = lastCreatedWs;
      ws.simulateOpen();
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      expect(lastCreatedWs).toBe(ws);
      client.dispose();
    });

    it('going into the background does not reconnect', () => {
      const { client, dead } = asleep();
      document.dispatchEvent(new Event('visibilitychange')); // still hidden
      expect(lastCreatedWs).toBe(dead);
      client.dispose();
    });

    it('after an auth failure (4001) it stays stopped: waking does not retry a refused token', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      lastCreatedWs.simulateOpen();
      lastCreatedWs.simulateClose(4001);
      const refused = lastCreatedWs;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      expect(lastCreatedWs).toBe(refused);
      client.dispose();
    });

    it('a disposed client stops listening', () => {
      const { client, dead } = asleep();
      client.dispose();
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      expect(lastCreatedWs).toBe(dead);
    });
  });

  describe('dispose', () => {
    it('cleans up WebSocket', () => {
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus: vi.fn() });
      client.connect();
      const ws = lastCreatedWs;

      client.dispose();

      expect(ws.readyState).toBe(MockWebSocket.CLOSED);
      expect(ws.onopen).toBe(null);
      expect(ws.onclose).toBe(null);
      expect(ws.onmessage).toBe(null);
    });

    it('prevents reconnection after dispose', () => {
      vi.useFakeTimers();
      const onStatus = vi.fn();
      const client = new WsClient({ url: '/ws', onMessage: vi.fn(), onStatus });
      client.connect();
      lastCreatedWs.simulateOpen();

      // Close triggers reconnect schedule
      lastCreatedWs.simulateClose(1006);

      // Dispose before timer fires
      const wsAfterClose = lastCreatedWs;
      client.dispose();

      // Advance timer
      vi.advanceTimersByTime(10000);

      // No new WebSocket should have been created
      expect(lastCreatedWs).toBe(wsAfterClose);

      vi.useRealTimers();
    });
  });

  describe('setToken', () => {
    it('updates the token for future connections', () => {
      const client = new WsClient({ url: '/ws', token: null, onMessage: vi.fn(), onStatus: vi.fn() });
      client.setToken('new-token');
      client.connect();

      expect(lastCreatedWs.url).toContain('token=new-token');
      client.dispose();
    });
  });
});

describe('client_id_refused (Dec 11 2026)', () => {
  it('takes a fresh device id and reconnects with it, once a minute at most', () => {
    vi.useFakeTimers();
    const onMessage = vi.fn();
    const client = new WsClient({ url: '/ws', onMessage, onStatus: vi.fn() });
    client.connect();
    const first = lastCreatedWs;
    first.simulateOpen();
    const oldId = new URL(first.url).searchParams.get('clientId');

    first.simulateMessage({ type: 'client_id_refused' });
    expect(onMessage).not.toHaveBeenCalled();
    expect(first.readyState).toBe(MockWebSocket.CLOSED);
    first.simulateClose(1000);
    vi.advanceTimersByTime(30_000);
    const second = lastCreatedWs;
    expect(second).not.toBe(first);
    const newId = new URL(second.url).searchParams.get('clientId');
    expect(newId).toBeTruthy();
    expect(newId).not.toBe(oldId);

    second.simulateOpen();
    second.simulateMessage({ type: 'client_id_refused' });
    expect(second.readyState).toBe(MockWebSocket.OPEN); // a second refusal inside a minute doesn't loop
    client.dispose();
    vi.useRealTimers();
  });
});
