import { describe, it, expect, vi, afterEach } from 'vitest';
import { PassThrough } from 'stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { IncomingMessage } from 'http';
import type { AddressInfo } from 'net';
import { attach, buildWsUrl, ATTACH_CAPS, RESTORE_SEQUENCE, type AttachIo, type AttachResult } from '../cli/client/attach.js';
// The server's own frame builder: the client must read exactly what it writes.
import { encodeTerminalFrame } from '../server/ptyOutput.js';
import { watchSocket } from '../cli/client/watchCommand.js';
import { createWatchState } from '../cli/client/watch.js';
import { createServer } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const TERMINAL = 'term-1';
const CTRL_RBRACKET = '\x1d';

interface Msg { type: string; [k: string]: unknown }

/**
 * A fake AASC WebSocket on 127.0.0.1 and a random port: never the real app. Like the
 * real server it answers a subscribe with the PTY's geometry and echoes a resize back
 * as terminal_geometry to the resizing socket.
 */
async function fakeServer(opts: { cols?: number; rows?: number; onSubscribe?: (ws: WebSocket) => void } = {}) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const port = (wss.address() as AddressInfo).port;
  const received: Msg[] = [];
  let socket: WebSocket | null = null;
  let upgrade: IncomingMessage | null = null;
  let geometry = { cols: opts.cols ?? 100, rows: opts.rows ?? 30 };
  wss.on('connection', (ws, req) => {
    socket = ws;
    upgrade = req;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as Msg;
      received.push(msg);
      if (msg.type === 'terminal_subscribe') {
        if (opts.onSubscribe) { opts.onSubscribe(ws); return; }
        ws.send(JSON.stringify({ type: 'terminal_geometry', terminalId: TERMINAL, ...geometry }));
      }
      if (msg.type === 'terminal_resize') {
        geometry = { cols: msg.cols as number, rows: msg.rows as number };
        ws.send(JSON.stringify({ type: 'terminal_geometry', terminalId: TERMINAL, ...geometry }));
      }
    });
  });
  return {
    origin: `http://127.0.0.1:${port}`,
    received,
    get socket() { return socket; },
    get upgrade() { return upgrade; },
    send(msg: Msg) { socket?.send(JSON.stringify(msg)); },
    of(type: string) { return received.filter((m) => m.type === type); },
    close: () => new Promise<void>((resolve) => {
      for (const c of wss.clients) c.terminate();
      wss.close(() => resolve());
    }),
  };
}

type FakeIo = AttachIo & {
  stdinStream: PassThrough & { isTTY: boolean; setRawMode: ReturnType<typeof vi.fn> };
  written: string[];
  setSize(cols: number, rows: number): void;
  fireExit(): void;
};

function fakeIo(cols = 120, rows = 40): FakeIo {
  const stdinStream = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const written: string[] = [];
  let size = { cols, rows };
  const resizeCbs = new Set<() => void>();
  const exitCbs = new Set<() => void>();
  return {
    stdin: stdinStream,
    stdinStream,
    stdout: { write: (chunk: string | Uint8Array) => { written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')); return true; } },
    size: () => size,
    onResize: (cb) => { resizeCbs.add(cb); return () => resizeCbs.delete(cb); },
    onExit: (cb) => { exitCbs.add(cb); return () => exitCbs.delete(cb); },
    written,
    setSize: (c, r) => { size = { cols: c, rows: r }; for (const cb of resizeCbs) cb(); },
    fireExit: () => { for (const cb of [...exitCbs]) cb(); },
  };
}

async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(io: FakeIo, serverOpts?: Parameters<typeof fakeServer>[0]) {
  const server = await fakeServer(serverOpts);
  servers.push(server);
  const done: Promise<AttachResult> = attach({
    // As `aasc attach` builds it: with what attach understands beyond the original protocol.
    url: buildWsUrl(server.origin, { clientId: 'aasc-client-1', label: 'aasc on box' }, undefined, ATTACH_CAPS),
    headers: { Authorization: 'Bearer tok_abcdefghijklmnop' },
    terminalId: TERMINAL,
    io,
    escapeWindowMs: 40,
    inputThrottleMs: 0,
    geometryWaitMs: 200,
  });
  await until(() => server.of('terminal_resize').length > 0 && io.stdinStream.setRawMode.mock.calls.length > 0);
  return { server, done };
}

describe('buildWsUrl', () => {
  it('carries clientId, label and role=cli, and maps http to ws', () => {
    const url = new URL(buildWsUrl('http://127.0.0.1:4000', { clientId: 'aasc-x', label: 'aasc on my box' }));
    expect(url.protocol).toBe('ws:');
    expect(url.pathname).toBe('/');
    expect(url.searchParams.get('clientId')).toBe('aasc-x');
    expect(url.searchParams.get('label')).toBe('aasc on my box');
    expect(url.searchParams.get('role')).toBe('cli');
    expect(url.searchParams.has('token')).toBe(false);
    expect(buildWsUrl('https://box.example', { clientId: 'a', label: 'b' })).toMatch(/^wss:\/\/box\.example\//);
  });
});

describe('aasc attach', () => {
  it('connects with the bearer header and the identity query, then subscribes and sends its size', async () => {
    const io = fakeIo(120, 40);
    const { server } = await start(io);
    expect(server.upgrade?.headers.authorization).toBe('Bearer tok_abcdefghijklmnop');
    expect(new URL(server.upgrade!.url!, 'http://x').searchParams.get('role')).toBe('cli');
    expect(server.received[0]).toEqual({ type: 'terminal_subscribe', terminalId: TERMINAL });
    expect(server.of('terminal_resize')).toEqual([{ type: 'terminal_resize', terminalId: TERMINAL, cols: 120, rows: 40 }]);
  });

  it('nudges the size when the PTY already has ours, so a TUI redraws', async () => {
    const io = fakeIo(100, 30);
    const { server } = await start(io, { cols: 100, rows: 30 });
    await until(() => server.of('terminal_resize').length >= 2);
    expect(server.of('terminal_resize').map((m) => [m.cols, m.rows])).toEqual([[99, 30], [100, 30]]);
  });

  it('writes terminal_output bytes to stdout', async () => {
    const io = fakeIo();
    const { server } = await start(io);
    server.send({ type: 'terminal_output', terminalId: TERMINAL, data: Buffer.from('hello \x1b[1mworld').toString('base64') });
    await until(() => io.written.join('').includes('hello \x1b[1mworld'));
  });

  it('turns raw mode on and sends stdin bytes as terminal_input', async () => {
    const io = fakeIo();
    const { server } = await start(io);
    expect(io.stdinStream.setRawMode).toHaveBeenCalledWith(true);
    io.stdinStream.write('ls -la\r');
    await until(() => server.of('terminal_input').length > 0);
    expect(server.of('terminal_input')[0]).toEqual({ type: 'terminal_input', terminalId: TERMINAL, data: 'ls -la\r' });
  });

  it('SIGWINCH sends terminal_resize, clamped to the server’s limits', async () => {
    const io = fakeIo();
    const { server } = await start(io);
    io.setSize(132, 43);
    await until(() => server.of('terminal_resize').some((m) => m.cols === 132));
    io.setSize(900, 400);
    await until(() => server.of('terminal_resize').some((m) => m.cols === 500));
    expect(server.of('terminal_resize').at(-1)).toMatchObject({ cols: 500, rows: 200 });
  });

  it('a terminal_geometry from another device sends no resize until our next keystroke', async () => {
    const io = fakeIo(120, 40);
    const { server } = await start(io);
    const before = server.of('terminal_resize').length;
    server.send({ type: 'terminal_geometry', terminalId: TERMINAL, cols: 200, rows: 50 });
    await new Promise((r) => setTimeout(r, 60));
    expect(server.of('terminal_resize')).toHaveLength(before);
    io.stdinStream.write('a');
    await until(() => server.of('terminal_input').length > 0);
    const resizes = server.of('terminal_resize');
    expect(resizes).toHaveLength(before + 1);
    expect(resizes.at(-1)).toMatchObject({ cols: 120, rows: 40 });
    // The size goes out before the keystroke.
    const order = server.received.filter((m) => m.type === 'terminal_resize' || m.type === 'terminal_input').slice(-2).map((m) => m.type);
    expect(order).toEqual(['terminal_resize', 'terminal_input']);
  });

  it('Ctrl-] detaches: terminal_disconnect, the restore sequence, raw mode off, exit 0', async () => {
    const io = fakeIo();
    const { server, done } = await start(io);
    io.stdinStream.write(CTRL_RBRACKET);
    const result = await done;
    expect(result.code).toBe(0);
    await until(() => server.of('terminal_disconnect').length > 0);
    expect(server.of('terminal_disconnect')[0]).toEqual({ type: 'terminal_disconnect', terminalId: TERMINAL });
    expect(server.of('terminal_input')).toEqual([]);
    expect(io.written.join('')).toContain(RESTORE_SEQUENCE);
    expect(io.stdinStream.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('the restore sequence leaves the alt screen, shows the cursor, and turns off mouse and paste modes', () => {
    for (const seq of ['\x1b[?1049l', '\x1b[?25h', '\x1b[?1000l', '\x1b[?1002l', '\x1b[?1003l', '\x1b[?1006l', '\x1b[?2004l', '\x1b[0m']) {
      expect(RESTORE_SEQUENCE).toContain(seq);
    }
  });

  it('Ctrl-] twice sends one literal Ctrl-] and stays attached', async () => {
    const io = fakeIo();
    const { server, done } = await start(io);
    io.stdinStream.write(CTRL_RBRACKET);
    io.stdinStream.write(CTRL_RBRACKET);
    await until(() => server.of('terminal_input').length > 0);
    expect(server.of('terminal_input')).toEqual([{ type: 'terminal_input', terminalId: TERMINAL, data: CTRL_RBRACKET }]);
    await new Promise((r) => setTimeout(r, 80));
    expect(server.of('terminal_disconnect')).toEqual([]);
    io.stdinStream.write(CTRL_RBRACKET);
    await expect(done).resolves.toMatchObject({ code: 0 });
  });

  it('terminal_closed ends the attach cleanly', async () => {
    const io = fakeIo();
    const { server, done } = await start(io);
    server.send({ type: 'terminal_output', terminalId: TERMINAL, data: Buffer.from('bye').toString('base64') });
    server.send({ type: 'terminal_closed', terminalId: TERMINAL, reason: 'exited' });
    const result = await done;
    expect(result).toMatchObject({ code: 0, reason: 'closed' });
    expect(io.written.join('')).toContain(RESTORE_SEQUENCE);
  });

  it('a terminal the server won’t stream is exit 4', async () => {
    const io = fakeIo();
    const server = await fakeServer({
      onSubscribe: (ws) => ws.send(JSON.stringify({ type: 'terminal_closed', terminalId: TERMINAL, reason: 'unavailable' })),
    });
    servers.push(server);
    const result = await attach({
      url: buildWsUrl(server.origin, { clientId: 'c', label: 'l' }), headers: {}, terminalId: TERMINAL, io,
      escapeWindowMs: 40, inputThrottleMs: 0, geometryWaitMs: 200,
    });
    expect(result).toMatchObject({ code: 4, reason: 'unavailable' });
    expect(io.stdinStream.setRawMode).not.toHaveBeenCalledWith(true);
  });

  it('a lost socket restores the terminal and exits 2', async () => {
    const io = fakeIo();
    const { server, done } = await start(io);
    server.socket?.terminate();
    const result = await done;
    expect(result).toMatchObject({ code: 2, reason: 'lost' });
    expect(io.written.join('')).toContain(RESTORE_SEQUENCE);
    expect(io.stdinStream.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('restores the terminal when the process exits mid-attach', async () => {
    const io = fakeIo();
    await start(io);
    io.fireExit();
    expect(io.written.join('')).toContain(RESTORE_SEQUENCE);
    expect(io.stdinStream.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it('splits a huge paste into frames the server accepts', async () => {
    const io = fakeIo();
    const { server } = await start(io);
    const big = 'x'.repeat(200_000);
    io.stdinStream.write(big);
    await until(() => server.of('terminal_input').map((m) => m.data as string).join('').length === big.length);
    for (const m of server.of('terminal_input')) expect((m.data as string).length).toBeLessThanOrEqual(65_536);
  });
});

describe('attach over the tunnel’s Unix socket', () => {
  it('builds a ws+unix URL and attaches through the socket with Host: localhost', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aasc-ws-'));
    const sock = join(dir, 's.sock');
    const http = createServer();
    const wss = new WebSocketServer({ server: http });
    const received: Msg[] = [];
    let host: string | undefined;
    wss.on('connection', (ws, req) => {
      host = req.headers.host;
      expect(new URL(req.url!, 'http://x').searchParams.get('role')).toBe('cli');
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Msg;
        received.push(msg);
        if (msg.type === 'terminal_subscribe') ws.send(JSON.stringify({ type: 'terminal_geometry', terminalId: TERMINAL, cols: 80, rows: 24 }));
      });
    });
    await new Promise<void>((r) => http.listen(sock, () => r()));
    try {
      const url = buildWsUrl('http://localhost', { clientId: 'aasc-c', label: 'aasc on box' }, sock);
      expect(url.startsWith(`ws+unix://${sock}:/?`)).toBe(true);
      const io = fakeIo();
      const done = attach({ url, headers: { Authorization: 'Bearer t' }, terminalId: TERMINAL, io, escapeWindowMs: 20, inputThrottleMs: 0, geometryWaitMs: 200 });
      await until(() => received.some((m) => m.type === 'terminal_resize'));
      expect(host).toBe('localhost');
      io.stdinStream.write(CTRL_RBRACKET);
      await expect(done).resolves.toMatchObject({ code: 0 });
    } finally {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => http.close(() => r())));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('attach enters its screen only once raw mode is on', () => {
  it('holds replayed output until then, and writes it after the alternate screen', async () => {
    const io = fakeIo();
    const rawAt: number[] = [];
    io.stdinStream.setRawMode.mockImplementation(() => { rawAt.push(io.written.length); });
    const server = await fakeServer({
      onSubscribe: (ws) => {
        ws.send(JSON.stringify({ type: 'terminal_output', terminalId: TERMINAL, data: Buffer.from('REPLAY').toString('base64') }));
        ws.send(JSON.stringify({ type: 'terminal_geometry', terminalId: TERMINAL, cols: 100, rows: 30 }));
      },
    });
    servers.push(server);
    void attach({
      url: buildWsUrl(server.origin, { clientId: 'c', label: 'l' }), headers: {}, terminalId: TERMINAL, io,
      escapeWindowMs: 40, inputThrottleMs: 0, geometryWaitMs: 200,
    });
    await until(() => io.written.join('').includes('REPLAY'));
    const all = io.written.join('');
    expect(rawAt).toHaveLength(1);
    expect(io.written.slice(0, rawAt[0]).join('')).not.toContain('\x1b[?1049h');
    expect(all.indexOf('\x1b[?1049h')).toBeLessThan(all.indexOf('REPLAY'));
    io.stdinStream.write(CTRL_RBRACKET);
  });

  it('a terminal it never attached to leaves the screen alone', async () => {
    const io = fakeIo();
    const server = await fakeServer({
      onSubscribe: (ws) => ws.send(JSON.stringify({ type: 'terminal_closed', terminalId: TERMINAL, reason: 'unavailable' })),
    });
    servers.push(server);
    await attach({ url: buildWsUrl(server.origin, { clientId: 'c', label: 'l' }), headers: {}, terminalId: TERMINAL, io, geometryWaitMs: 200 });
    expect(io.written.join('')).not.toContain('\x1b[?1049h');
  });
});

describe('watch heartbeat', () => {
  it('ends a socket whose server stops answering pings, so watch can reconnect', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const port = (wss.address() as AddressInfo).port;
    try {
      const conn = {
        server: { name: 'vps' }, via: 'tailnet',
        auth: { origin: `http://127.0.0.1:${port}`, bearer: 'b', clientId: 'c', label: 'l' },
      } as unknown as Parameters<typeof watchSocket>[1];
      const ctx = { out: () => {}, err: () => {}, now: () => Date.now(), env: {} } as unknown as Parameters<typeof watchSocket>[0];
      const started = Date.now();
      await watchSocket(ctx, conn, createWatchState(), false, { pingMs: 40 });
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});

describe('a refused socket says whether a new sign-in could help', () => {
  /** A server that takes the upgrade and then closes with `code`, as AASC does for a token it won't take (4001). */
  async function closingServer(code: number) {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    wss.on('connection', (ws) => ws.close(code, 'no'));
    servers.push({ close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) });
    return `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  }
  /** A server that answers the upgrade with a plain HTTP status. */
  async function refusingServer(status: number) {
    const http = createServer();
    http.on('upgrade', (_req, socket) => {
      socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()));
    servers.push({ close: () => new Promise<void>((r) => http.close(() => r())) });
    return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  }
  const tryAttach = (origin: string): Promise<AttachResult> => attach({
    url: buildWsUrl(origin, { clientId: 'c', label: 'l' }), headers: { Authorization: 'Bearer tok_abcdefghijklmnop' },
    terminalId: TERMINAL, io: fakeIo(), geometryWaitMs: 200,
  });

  it('attach: a close 4001 or an HTTP 401 means the token was not taken', async () => {
    expect(await tryAttach(await closingServer(4001))).toMatchObject({ code: 3, reason: 'refused', unauthorized: true });
    expect(await tryAttach(await refusingServer(401))).toMatchObject({ code: 3, reason: 'refused', unauthorized: true });
  });

  it('attach: a close 4003 or an HTTP 403 is a refusal no sign-in changes', async () => {
    for (const origin of [await closingServer(4003), await refusingServer(403)]) {
      const result = await tryAttach(origin);
      expect(result).toMatchObject({ code: 3, reason: 'refused' });
      expect(result.unauthorized).toBeFalsy();
    }
  });

  /** A server that lets the session begin and closes with `code` later: a computer revoked while attached. */
  async function closingLaterServer(code: number, afterMs: number) {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    wss.on('connection', (ws) => { setTimeout(() => ws.close(code, 'no'), afterMs); });
    servers.push({ close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) });
    return `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  }

  it('attach: a close 4001 after the terminal was attached is not a socket to open again', async () => {
    const io = fakeIo();
    const result = await attach({
      url: buildWsUrl(await closingLaterServer(4001, 300), { clientId: 'c', label: 'l' }), headers: {}, terminalId: TERMINAL, io, geometryWaitMs: 40,
    });
    // The session had begun: this terminal was in raw mode, showing the session's.
    expect(io.stdinStream.setRawMode).toHaveBeenCalledWith(true);
    expect(result).toMatchObject({ code: 3, reason: 'refused' });
    // Opening it again would attach a second time, on a sign-in nobody asked for.
    expect(result.unauthorized).toBeFalsy();
  });

  it('attach: a refused socket never touches the terminal, so it can be opened again', async () => {
    const io = fakeIo();
    await attach({ url: buildWsUrl(await closingServer(4001), { clientId: 'c', label: 'l' }), headers: {}, terminalId: TERMINAL, io, geometryWaitMs: 200 });
    expect(io.stdinStream.setRawMode).not.toHaveBeenCalled();
    expect(io.written.join('')).toBe('');
  });

  const watchOnce = (origin: string) => {
    const conn = {
      server: { name: 'vps' }, via: 'tailnet',
      auth: { origin, bearer: 'b', clientId: 'c', label: 'l' },
    } as unknown as Parameters<typeof watchSocket>[1];
    const ctx = { out: () => {}, err: () => {}, now: () => Date.now(), env: {} } as unknown as Parameters<typeof watchSocket>[0];
    return watchSocket(ctx, conn, createWatchState(), false);
  };

  it('watch: a socket closed 4001 reports the sign-in as refused; one that closes otherwise does not', async () => {
    expect(await watchOnce(await closingServer(4001))).toEqual({ opened: true, signInRefused: true });
    expect(await watchOnce(await closingServer(4003))).toEqual({ opened: true, signInRefused: false });
  });

  it('watch: an upgrade answered 401 ends the socket at once, refused for its sign-in', async () => {
    const started = Date.now();
    expect(await watchOnce(await refusingServer(401))).toEqual({ opened: false, signInRefused: true });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('watch: a socket that never opened says so', async () => {
    // A port nothing listens on: bound, read, then released.
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    expect(await watchOnce(`http://127.0.0.1:${port}`)).toEqual({ opened: false, signInRefused: false });
  });
});

describe('terminal output as a binary frame (caps=bin)', () => {
  /** Bytes a terminal really prints: text, an escape sequence, and bytes that are not UTF-8 on their own. */
  const RAW = Buffer.from([0x68, 0x69, 0x20, 0x1b, 0x5b, 0x31, 0x6d, 0xff, 0x00, 0x80, 0xc3, 0x28]);

  /** A terminal-output frame as src/lib/terminalFrame.ts lays it out: 1, the id's length, the id, the bytes. */
  function frame(terminalId: string, bytes: Uint8Array): Buffer {
    return Buffer.concat([Buffer.from([1, terminalId.length]), Buffer.from(terminalId, 'latin1'), bytes]);
  }

  /** A fake terminal that also keeps what was written byte for byte (the plain one decodes it as text). */
  function byteIo(): FakeIo & { bytes(): Buffer } {
    const io = fakeIo();
    const chunks: Buffer[] = [];
    const write = io.stdout.write;
    io.stdout = {
      write: (chunk: string | Uint8Array) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
        return write(chunk);
      },
    };
    return Object.assign(io, { bytes: () => Buffer.concat(chunks) });
  }

  it('the socket URL carries caps only when given some', () => {
    const ident = { clientId: 'aasc-x', label: 'aasc on my box' };
    expect(ATTACH_CAPS).toEqual(['bin']);
    const url = new URL(buildWsUrl('http://127.0.0.1:4000', ident, undefined, ATTACH_CAPS));
    expect(url.searchParams.get('caps')).toBe('bin');
    expect(url.searchParams.get('role')).toBe('cli');
    expect(url.searchParams.get('clientId')).toBe('aasc-x');
    // Several are one comma-separated value, the way the server splits it.
    expect(new URL(buildWsUrl('http://127.0.0.1:4000', ident, undefined, ['patch', 'bin'])).searchParams.get('caps')).toBe('patch,bin');
    // Through the tunnel's Unix socket too.
    expect(buildWsUrl('http://localhost', ident, '/tmp/aasc-x/s.sock', ATTACH_CAPS)).toMatch(/^ws\+unix:\/\/\/tmp\/aasc-x\/s\.sock:\/\?.*\bcaps=bin\b/);
    // None named, none sent: what watch and every older caller get.
    expect(new URL(buildWsUrl('http://127.0.0.1:4000', ident)).searchParams.has('caps')).toBe(false);
    expect(new URL(buildWsUrl('http://127.0.0.1:4000', ident, undefined, [])).searchParams.has('caps')).toBe(false);
    expect(buildWsUrl('http://localhost', ident, '/tmp/aasc-x/s.sock')).not.toContain('caps');
  });

  it('attach asks the server for binary output', async () => {
    const { server } = await start(fakeIo());
    const params = new URL(server.upgrade!.url!, 'http://x').searchParams;
    expect(params.get('caps')).toBe('bin');
    expect(params.get('role')).toBe('cli');
  });

  it('watch never asks for terminal output: its socket names patches only', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    servers.push({ close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) });
    let asked = '';
    wss.on('connection', (ws, req) => { asked = req.url ?? ''; ws.close(1000); });
    const conn = {
      server: { name: 'vps' }, via: 'tailnet',
      auth: { origin: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, bearer: 'b', clientId: 'c', label: 'l' },
    } as unknown as Parameters<typeof watchSocket>[1];
    const ctx = { out: () => {}, err: () => {}, now: () => Date.now(), env: {} } as unknown as Parameters<typeof watchSocket>[0];
    await watchSocket(ctx, conn, createWatchState(), false);
    const params = new URL(asked, 'http://x').searchParams;
    expect(params.get('role')).toBe('cli');
    expect(params.get('caps')).toBe('patch');
  });

  it('writes a binary frame’s bytes to stdout, exactly as they came', async () => {
    const io = byteIo();
    const { server } = await start(io);
    server.socket!.send(frame(TERMINAL, RAW));
    await until(() => io.bytes().includes(RAW));
  });

  it('reads the frame the server itself builds', async () => {
    const io = byteIo();
    const { server } = await start(io);
    server.socket!.send(encodeTerminalFrame(TERMINAL, RAW));
    await until(() => io.bytes().includes(RAW));
  });

  it('still writes base64 JSON output, as an older server sends it, and keeps both kinds in order', async () => {
    const io = byteIo();
    const { server } = await start(io);
    server.send({ type: 'terminal_output', terminalId: TERMINAL, data: Buffer.from('one ').toString('base64') });
    server.socket!.send(frame(TERMINAL, Buffer.from('two ')));
    server.send({ type: 'terminal_output', terminalId: TERMINAL, data: RAW.toString('base64') });
    server.socket!.send(frame(TERMINAL, Buffer.from(' four')));
    const whole = Buffer.concat([Buffer.from('one two '), RAW, Buffer.from(' four')]);
    await until(() => io.bytes().includes(whole));
  });

  it('ignores a frame for another terminal', async () => {
    const io = byteIo();
    const { server } = await start(io);
    server.socket!.send(frame('term-2', Buffer.from('NOT-MINE')));
    server.socket!.send(frame(`${TERMINAL}0`, Buffer.from('NOT-MINE-EITHER')));
    server.socket!.send(frame(TERMINAL, Buffer.from('mine')));
    await until(() => io.bytes().includes(Buffer.from('mine')));
    expect(io.bytes().includes(Buffer.from('NOT-MINE'))).toBe(false);
  });

  it('ignores a binary frame it cannot read, and stays attached', async () => {
    const io = byteIo();
    const { server, done } = await start(io);
    server.socket!.send(Buffer.concat([Buffer.from([7, TERMINAL.length]), Buffer.from(TERMINAL), Buffer.from('UNKNOWN-KIND')])); // not output
    server.socket!.send(Buffer.from([1])); // cut short
    server.socket!.send(Buffer.alloc(0));
    server.socket!.send(Buffer.from(JSON.stringify({ type: 'terminal_closed', terminalId: TERMINAL }))); // JSON, but sent as bytes
    server.socket!.send(frame(TERMINAL, Buffer.from('still here')));
    await until(() => io.bytes().includes(Buffer.from('still here')));
    expect(io.bytes().includes(Buffer.from('UNKNOWN-KIND'))).toBe(false);
    io.stdinStream.write(CTRL_RBRACKET);
    await expect(done).resolves.toMatchObject({ code: 0, reason: 'detached' });
  });

  it('holds a binary frame that arrives before the screen is up, and writes it after', async () => {
    const io = byteIo();
    const rawAt: number[] = [];
    io.stdinStream.setRawMode.mockImplementation(() => { rawAt.push(io.bytes().length); });
    const server = await fakeServer({
      onSubscribe: (ws) => {
        ws.send(frame(TERMINAL, Buffer.from('REPLAY')));
        ws.send(JSON.stringify({ type: 'terminal_geometry', terminalId: TERMINAL, cols: 100, rows: 30 }));
      },
    });
    servers.push(server);
    void attach({
      url: buildWsUrl(server.origin, { clientId: 'c', label: 'l' }, undefined, ATTACH_CAPS), headers: {}, terminalId: TERMINAL, io,
      escapeWindowMs: 40, inputThrottleMs: 0, geometryWaitMs: 200,
    });
    await until(() => io.bytes().includes(Buffer.from('REPLAY')));
    const all = io.bytes();
    expect(rawAt).toEqual([0]); // nothing reached the terminal before raw mode was on
    expect(all.indexOf('\x1b[?1049h')).toBeGreaterThanOrEqual(0);
    expect(all.indexOf('\x1b[?1049h')).toBeLessThan(all.indexOf('REPLAY'));
    io.stdinStream.write(CTRL_RBRACKET);
  });

  it('a frame for a terminal the attach was refused never reaches the screen', async () => {
    const io = byteIo();
    const server = await fakeServer({
      onSubscribe: (ws) => {
        ws.send(frame(TERMINAL, Buffer.from('LEAK')));
        ws.send(JSON.stringify({ type: 'terminal_closed', terminalId: TERMINAL, reason: 'unavailable' }));
      },
    });
    servers.push(server);
    const result = await attach({
      url: buildWsUrl(server.origin, { clientId: 'c', label: 'l' }, undefined, ATTACH_CAPS), headers: {}, terminalId: TERMINAL, io, geometryWaitMs: 200,
    });
    expect(result).toMatchObject({ code: 4, reason: 'unavailable' });
    expect(io.bytes().includes(Buffer.from('LEAK'))).toBe(false);
  });
});
