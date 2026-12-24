// test/sshManager.outputStream.test.ts — the terminal manager's wiring of the output stream
// (server/ptyOutput.ts, whose rules are in test/ptyOutput.test.ts): PTY bytes reach each subscriber in
// its own format, a reconnect gets only the rest, a clear starts a new stream, and a device that fell
// behind is caught up. node-pty is faked; nothing here starts a process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { ptyOutput } = vi.hoisted(() => {
  const listeners: Array<(data: string) => void> = [];
  const exits: Array<(e: { exitCode: number; signal?: number }) => void> = [];
  return {
    ptyOutput: {
      listeners, exits,
      emit: (data: string) => { for (const cb of [...listeners]) cb(data); },
      exit: (exitCode = 1) => { for (const cb of exits.splice(0)) cb({ exitCode }); },
    },
  };
});
vi.mock('node-pty', () => ({
  default: {
    spawn: vi.fn(() => ({
      pid: 99998, cols: 80, rows: 24,
      onData: (cb: (data: string) => void) => {
        ptyOutput.listeners.push(cb);
        return { dispose: () => { ptyOutput.listeners.splice(ptyOutput.listeners.indexOf(cb), 1); } };
      },
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => { ptyOutput.exits.push(cb); return { dispose: () => {} }; },
      write: () => {}, kill: () => {}, resize: () => {},
    })),
  },
}));

const config = { host: 'localhost', port: 22, username: 'tester', authMethod: 'key' as const, workingDir: '/tmp', command: '' };

function socket(binary = false) {
  const sent: Array<string | Buffer> = [];
  const s = { readyState: 1, bufferedAmount: 0, _binaryTerminal: binary, send: vi.fn((data: string | Buffer) => { sent.push(data); }) };
  const json = () => sent.filter((m): m is string => typeof m === 'string').map((m) => JSON.parse(m) as Record<string, unknown>);
  /** The terminal bytes received, whichever way they travelled. */
  const text = () => sent.map((m) => {
    if (typeof m !== 'string') return m.subarray(2 + m[1]).toString('utf8');
    const msg = JSON.parse(m) as { type: string; data?: string };
    return msg.type === 'terminal_output' ? Buffer.from(msg.data!, 'base64').toString('utf8') : '';
  }).join('');
  return { s, sent, json, text };
}

beforeEach(() => { ptyOutput.listeners.length = 0; ptyOutput.exits.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('terminal output, through the terminal manager', () => {
  it('reaches a legacy device as base64 JSON and a `bin` device as a binary frame', async () => {
    const { createTerminal, setWsClient } = await import('../server/sshManager.js');
    const id = await createTerminal(config, null);
    const legacy = socket();
    const modern = socket(true);
    setWsClient(id, legacy.s as never);
    setWsClient(id, modern.s as never);
    ptyOutput.emit('hello');
    expect(legacy.json().at(-1)).toEqual({ type: 'terminal_output', terminalId: id, data: Buffer.from('hello').toString('base64') });
    expect(Buffer.isBuffer(modern.sent.at(-1))).toBe(true);
    expect(modern.text()).toBe('hello');
  });

  it('tells a joining device the stream and position, and sends a reconnecting one only the rest', async () => {
    const { createTerminal, setWsClient, removeWsClient } = await import('../server/sshManager.js');
    const id = await createTerminal(config, null);
    ptyOutput.emit('first|');
    const before = socket();
    setWsClient(id, before.s as never);
    const ready = before.json()[0] as { type: string; stream: string; offset: number; mode: string };
    expect(ready).toMatchObject({ type: 'terminal_ready', terminalId: id, offset: 0, mode: 'full' });
    expect(before.text()).toBe('first|');
    removeWsClient(id, before.s as never); // the socket dropped
    ptyOutput.emit('missed');
    const after = socket(true);
    setWsClient(id, after.s as never, { stream: ready.stream, offset: 6 });
    expect(after.json()[0]).toMatchObject({ type: 'terminal_ready', stream: ready.stream, offset: 6, mode: 'tail' });
    expect(after.text()).toBe('missed');
  });

  it('starts a new stream when the output is cleared: the old position gets the whole (now short) ring', async () => {
    const { createTerminal, setWsClient, clearTerminalOutput } = await import('../server/sshManager.js');
    const id = await createTerminal(config, null);
    ptyOutput.emit('old output');
    const first = socket();
    setWsClient(id, first.s as never);
    const stream = (first.json()[0] as { stream: string }).stream;
    clearTerminalOutput(id);
    ptyOutput.emit('new');
    const back = socket();
    setWsClient(id, back.s as never, { stream, offset: 10 });
    expect(back.json()[0]).toMatchObject({ type: 'terminal_ready', mode: 'full', offset: 0 });
    expect((back.json()[0] as { stream: string }).stream).not.toBe(stream);
    expect(back.text()).toBe('new');
  });

  it('stops feeding a device with megabytes queued, and catches it up once it has drained', async () => {
    vi.useFakeTimers();
    const { createTerminal, setWsClient } = await import('../server/sshManager.js');
    const { LAG_HIGH_BYTES } = await import('../server/ptyOutput.js');
    const id = await createTerminal(config, null);
    const slow = socket();
    const fast = socket();
    setWsClient(id, slow.s as never);
    setWsClient(id, fast.s as never);
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    ptyOutput.emit('one ');
    ptyOutput.emit('two ');
    expect(slow.text()).toBe('');
    expect(fast.text()).toBe('one two ');
    vi.advanceTimersByTime(1000); // still not drained: nothing sent
    expect(slow.text()).toBe('');
    slow.s.bufferedAmount = 0;
    vi.advanceTimersByTime(300);
    expect(slow.text()).toBe('one two ');
    ptyOutput.emit('three');
    expect(slow.text()).toBe('one two three');
  });

  it('gives a device that had fallen behind the last output before telling it the terminal closed', async () => {
    const { createTerminal, setWsClient } = await import('../server/sshManager.js');
    const { LAG_HIGH_BYTES } = await import('../server/ptyOutput.js');
    const id = await createTerminal(config, null);
    const slow = socket();
    setWsClient(id, slow.s as never);
    slow.sent.length = 0;
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    ptyOutput.emit('fatal: the reason it stopped');
    expect(slow.text()).toBe('');
    ptyOutput.exit(1);
    const kinds = slow.sent.map((m) => (typeof m === 'string' ? (JSON.parse(m) as { type: string }).type : 'binary'));
    expect(slow.text()).toBe('fatal: the reason it stopped');
    expect(kinds.indexOf('terminal_output')).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf('terminal_output')).toBeLessThan(kinds.indexOf('terminal_closed'));
  });
});
