/**
 * The socket manager's part in the terminal stream changes (Nov 2026; the stream itself is
 * test/ptyOutput.test.ts): a device's `bin` capability is recorded on its socket, and the position a
 * reconnecting device names in `terminal_subscribe` reaches the terminal manager untouched.
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), default: {},
}));

const pty = vi.hoisted(() => ({ subscribe: vi.fn(() => true) }));
vi.mock('../server/sshManager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/sshManager.js')>();
  return { ...actual, setWsClient: pty.subscribe, removeWsClient: vi.fn(), getTerminalSessionId: () => null };
});

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn();
  ping = vi.fn();
  terminate = vi.fn();
  close = vi.fn();
  say(msg: Record<string, unknown>): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
}

let ws: typeof import('../server/wsManager.js');
const sockets: FakeSocket[] = [];
let n = 0;

function connect(caps?: string[]): FakeSocket {
  const socket = new FakeSocket();
  ws.handleConnection(socket as never, { clientId: `resume-${n++}`, label: 'Desktop', address: '127.0.0.1', isLocal: true, lineage: null, ...(caps ? { caps } : {}) });
  sockets.push(socket);
  return socket;
}

beforeAll(async () => {
  ws = await import('../server/wsManager.js');
}, 120_000);

afterEach(() => {
  for (const s of sockets.splice(0)) s.emit('close');
  pty.subscribe.mockClear();
});

describe('terminal stream wiring', () => {
  it('marks a socket that asked for binary terminal frames, and no other', () => {
    expect((connect(['bin', 'patch']) as unknown as { _binaryTerminal: boolean })._binaryTerminal).toBe(true);
    expect((connect(['patch']) as unknown as { _binaryTerminal: boolean })._binaryTerminal).toBe(false);
    expect((connect() as unknown as { _binaryTerminal: boolean })._binaryTerminal).toBe(false);
  });

  it('hands the position a reconnecting device names to the terminal manager', () => {
    const socket = connect(['bin']);
    socket.say({ type: 'terminal_subscribe', terminalId: 'term-9', resume: { stream: 'abc', offset: 1200 } });
    expect(pty.subscribe).toHaveBeenCalledWith('term-9', socket, { stream: 'abc', offset: 1200 });
  });

  it('subscribes a device that names no position as before', () => {
    const socket = connect();
    socket.say({ type: 'terminal_subscribe', terminalId: 'term-9' });
    expect(pty.subscribe).toHaveBeenCalledWith('term-9', socket, undefined);
  });
});
