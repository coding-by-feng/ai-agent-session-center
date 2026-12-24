/**
 * The WebSocket heartbeat on a slow link (Nov 2026).
 *
 * The server pings every 30 s and used to drop any socket that had not ponged by the next ping. On a slow
 * or lossy link the ping waits behind queued data, so a device that was still receiving got dropped, then
 * reconnected into a fresh snapshot and every open terminal's replay: the drop made the backlog worse.
 * Now a silent socket is spared while its send queue is still moving, up to a limit.
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), default: {},
}));

const BEAT = 30_000;

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  /** What `ws` exposes of the TCP socket: bytes accepted by the kernel = bytesWritten - writableLength. */
  _socket = { bytesWritten: 0, writableLength: 0 };
  send = vi.fn();
  ping = vi.fn();
  terminate = vi.fn(() => { this.readyState = 3; });
  close = vi.fn();
  say(msg: Record<string, unknown>): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  /** The link delivered `bytes` more, and `queued` is still waiting in this process. */
  drained(bytes: number, queued: number): void {
    this._socket.bytesWritten += bytes;
    this.bufferedAmount = queued;
  }
}

let ws: typeof import('../server/wsManager.js');
const sockets: FakeSocket[] = [];
let n = 0;

function connect(): FakeSocket {
  const socket = new FakeSocket();
  ws.handleConnection(socket as never, { clientId: `beat-${n++}`, label: 'Desktop', address: '127.0.0.1', isLocal: true, lineage: null });
  sockets.push(socket);
  return socket;
}

beforeAll(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  ws = await import('../server/wsManager.js');
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.emit('close');
});

describe('the heartbeat', () => {
  it('keeps a socket that answers its pings', () => {
    const socket = connect();
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(BEAT);
      socket.emit('pong');
    }
    expect(socket.ping).toHaveBeenCalledTimes(5);
    expect(socket.terminate).not.toHaveBeenCalled();
  });

  it('drops a silent socket with nothing queued at the next ping', () => {
    const socket = connect();
    vi.advanceTimersByTime(BEAT);
    expect(socket.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(BEAT);
    expect(socket.terminate).toHaveBeenCalledTimes(1);
  });

  // Security review (Nov 2026): a device that keeps SENDING proves nothing about what it takes. Counting any
  // message as a sign of life let one that never reads stay connected for ever while the server queued for it.
  it('drops a device that keeps sending but takes nothing', () => {
    const socket = connect();
    socket.drained(0, 3_000_000); // megabytes queued, none of it moving
    vi.advanceTimersByTime(BEAT); // ping 1
    socket.say({ type: 'terminal_input', terminalId: 'none', data: 'x' });
    socket.say({ type: 'session_resync', sessionId: 'whatever' });
    vi.advanceTimersByTime(BEAT);
    expect(socket.terminate).toHaveBeenCalledTimes(1);
  });

  it('spares a silent socket whose queue is still being delivered, then drops it once delivery stops', () => {
    const socket = connect();
    socket.drained(0, 5_000_000);          // 5 MB queued behind a slow link: the ping waits behind it
    vi.advanceTimersByTime(BEAT);           // ping 1
    socket.drained(1_500_000, 4_200_000);   // 1.5 MB went out; more was queued meanwhile
    vi.advanceTimersByTime(BEAT);           // no pong, but the queue moved
    expect(socket.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(BEAT);           // nothing moved since: the link is dead
    expect(socket.terminate).toHaveBeenCalledTimes(1);
  });

  it('does not spare a draining socket for ever', () => {
    const socket = connect();
    socket.drained(0, 50_000_000);
    vi.advanceTimersByTime(BEAT); // ping 1
    let beats = 1;
    while (socket.terminate.mock.calls.length === 0 && beats < 20) {
      socket.drained(100_000, 50_000_000); // crawling, never answering
      vi.advanceTimersByTime(BEAT);
      beats += 1;
    }
    expect(socket.terminate).toHaveBeenCalledTimes(1);
    expect(beats).toBe(ws.HEARTBEAT_GRACE_BEATS + 2);
  });

  it('starts counting afresh once the socket answers again', () => {
    const socket = connect();
    socket.drained(0, 5_000_000);
    vi.advanceTimersByTime(BEAT);
    for (let i = 0; i < 3; i += 1) {
      socket.drained(1_000_000, 4_000_000);
      vi.advanceTimersByTime(BEAT);
    }
    socket.emit('pong');
    for (let i = 0; i < 3; i += 1) {
      vi.advanceTimersByTime(BEAT);
      socket.drained(1_000_000, 4_000_000);
    }
    expect(socket.terminate).not.toHaveBeenCalled();
  });
});

// A socket the heartbeat drops must be cleaned up like one that closed by itself. It was removed from the
// client list first, so the close handler's own cleanup then found nothing to do: the device stayed in the
// presence list for good, and (Nov 2026) the patch-device count never went down.
describe('a socket the heartbeat drops', () => {
  it('leaves the list of connected devices', async () => {
    const presence = await import('../server/presenceManager.js');
    const socket = connect();
    const id = `beat-${n - 1}`;
    expect(presence.listDevices().some((d) => d.clientId === id)).toBe(true);
    vi.advanceTimersByTime(BEAT * 2);
    expect(socket.terminate).toHaveBeenCalledTimes(1);
    socket.emit('close'); // what `ws` emits once the socket is destroyed
    expect(presence.listDevices().some((d) => d.clientId === id)).toBe(false);
  });

  it('stops counting as a device that takes patches', () => {
    const modern = new FakeSocket();
    ws.handleConnection(modern as never, { clientId: `beat-${n++}`, label: 'Desktop', address: '127.0.0.1', isLocal: true, lineage: null, caps: ['patch'] });
    sockets.push(modern);
    vi.advanceTimersByTime(BEAT * 2);
    expect(modern.terminate).toHaveBeenCalledTimes(1);
    modern.emit('close');
    const legacy = connect();
    legacy.send.mockClear();
    ws.broadcast({ type: 'session_update', session: { sessionId: 'beat-session', status: 'idle', remoteVisible: true } });
    const sent = legacy.send.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((m) => m.type === 'session_update');
    expect(sent).toHaveLength(1);
    expect('rev' in sent[0]).toBe(false); // no patch device is connected: the message is built as it always was
  });
});
