/**
 * `aasc watch` on a slow link: session updates arrive as patches (caps=patch) and read exactly as
 * whole updates do. A WebSocket server on loopback stands in for AASC, and the patches are the real
 * server encoder's (server/sessionWire.ts). Nothing here reaches a network.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import type { AddressInfo } from 'net';
import { watchSocket } from '../cli/client/watchCommand.js';
import { createWatchState } from '../cli/client/watch.js';
import { createSessionWire } from '../server/sessionWire.js';

type Conn = Parameters<typeof watchSocket>[1];
type WatchCtx = Parameters<typeof watchSocket>[0];
type Dict = Record<string, unknown>;

const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => s.close())); });

async function fakeServer(onConnection: (ws: ServerSocket, url: string) => void): Promise<string> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  wss.on('connection', (ws, req) => onConnection(ws, req.url ?? ''));
  servers.push({ close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) });
  return `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
}

function watching(origin: string): { out: string[]; ended: ReturnType<typeof watchSocket> } {
  const out: string[] = [];
  const conn = { server: { name: 'vps' }, via: 'public', auth: { origin, bearer: 'b', clientId: 'c', label: 'l' } } as unknown as Conn;
  const ctx = { out: (line: string) => { out.push(line); }, err: () => {}, now: () => Date.UTC(2026, 10, 17, 10, 0, 0), env: {} } as unknown as WatchCtx;
  return { out, ended: watchSocket(ctx, conn, createWatchState(), false) };
}

/** A session the size a working one has: a patch is only sent when it is clearly smaller than the whole. */
function session(over: Dict = {}): Dict {
  return {
    sessionId: 's-1', status: 'working', title: 'migrate db', source: 'ssh',
    toolLog: Array.from({ length: 40 }, (_, i) => ({ tool: 'Bash', input: `step ${i} ${'x'.repeat(60)}`, timestamp: i })),
    ...over,
  };
}

const until = async (ok: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('aasc watch takes session updates as patches', () => {
  it('asks for patches, and for no terminal output', async () => {
    let asked = '';
    const origin = await fakeServer((ws, url) => { asked = url; ws.close(1000); });
    await watching(origin).ended;
    const params = new URL(asked, 'http://x').searchParams;
    expect(params.get('role')).toBe('cli');
    expect(params.get('caps')).toBe('patch');
  });

  it('a patch reads as the status change it carries', async () => {
    const wire = createSessionWire();
    const revs = wire.refresh([session()]);
    const update = wire.encode({ type: 'session_update', session: session({ status: 'approval' }) });
    // The point of the test: the server really would send a patch here, not the session whole.
    expect(update.patch).not.toBeNull();
    expect(update.patch!.length).toBeLessThan(update.full.length / 5);

    const origin = await fakeServer((ws) => {
      ws.send(JSON.stringify({ type: 'snapshot', sessions: { 's-1': session() }, revs }));
      ws.send(update.patch!);
      ws.close(1000);
    });
    const { out, ended } = watching(origin);
    await ended;
    expect(out[0]).toMatch(/vps · connected · public address · 1 session/);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatch(/vps {2}migrate db {2}working → approval {3}← needs you/);
  });

  it('a patch that does not fit what it holds is asked for whole once, and the patches after it apply', async () => {
    const wire = createSessionWire();
    const revs = wire.refresh([session()]);
    // The device misses this one: the server's copy moves on without it.
    wire.encode({ type: 'session_update', session: session({ status: 'approval' }) });
    const second = wire.encode({ type: 'session_update', session: session({ status: 'working', currentTool: 'Bash' }) });
    expect(second.patch).not.toBeNull();

    const got: Dict[] = [];
    const origin = await fakeServer((ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Dict;
        got.push(msg);
        if (msg.type !== 'session_resync') return;
        // As the server does: the session whole, as last sent to anyone, then life goes on in patches.
        ws.send(wire.current('s-1')!);
        ws.send(wire.encode({ type: 'session_update', session: session({ status: 'input', currentTool: 'Bash' }) }).patch!);
        ws.close(1000);
      });
      ws.send(JSON.stringify({ type: 'snapshot', sessions: { 's-1': session() }, revs }));
      ws.send(second.patch!);
      ws.send(second.patch!); // the same gap again: still one request
    });
    const { out, ended } = watching(origin);
    await ended;
    expect(got).toEqual([{ type: 'session_resync', sessionId: 's-1' }]);
    // The snapshot said working; the whole copy says working again (nothing to print); then input.
    expect(out.slice(1)).toHaveLength(1);
    expect(out[1]).toMatch(/migrate db {2}working → input {3}← needs you/);
  });

  it('an older server, which numbers nothing and sends sessions whole, reads as before', async () => {
    const origin = await fakeServer((ws) => {
      ws.send(JSON.stringify({ type: 'snapshot', sessions: { 's-1': session() } }));
      ws.send(JSON.stringify({ type: 'session_update', session: session({ status: 'waiting' }) }));
      ws.close(1000);
    });
    const { out, ended } = watching(origin);
    await ended;
    expect(out).toHaveLength(2);
    expect(out[1]).toMatch(/migrate db {2}working → waiting/);
  });

  it('a binary message is not a session update: it is ignored', async () => {
    const origin = await fakeServer((ws) => {
      ws.send(JSON.stringify({ type: 'snapshot', sessions: { 's-1': session() } }));
      ws.send(Buffer.from('{"type":"session_update","session":{"sessionId":"s-1","status":"approval","title":"x"}}'));
      ws.close(1000);
    });
    const { out, ended } = watching(origin);
    await ended;
    expect(out).toHaveLength(1);
  });
});
