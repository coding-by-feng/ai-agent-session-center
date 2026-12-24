// remoteRelay.test.ts — the in-window relay hub (Dec 3 2026) against a real `ws` server on 127.0.0.1, standing in for
// another computer's AASC. Sign-in and timers are injected; nothing reaches the network beyond loopback or a real app.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRelayHub, type RelayHub, type RelaySignIn, type RelaySocketLike } from '../electron/remote/remoteRelay.js';
import { RELAY_IDLE_CLOSE_MS } from '../electron/remote/relayRules.js';
import type { RemoteRelayEvent } from '../src/types/electron.js';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';

interface Fake {
  hub: RelayHub;
  events: RemoteRelayEvent[];
  signIns: boolean[];
  released: string[];
  timers: Array<{ fn: () => void; ms: number; live: boolean }>;
  runTimers: (ms?: number) => void;
}

let wss: WebSocketServer;
let origin: string;
let upgrades: IncomingMessage[];
let received: string[];
let serverSockets: WebSocket[];

const until = async (check: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

beforeEach(async () => {
  upgrades = [];
  received = [];
  serverSockets = [];
  wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  origin = `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  wss.on('connection', (ws, req) => {
    upgrades.push(req);
    serverSockets.push(ws);
    ws.on('message', (d) => received.push(String(d)));
    ws.send(JSON.stringify({
      type: 'snapshot', seq: 1, teams: {},
      sessions: { s1: { sessionId: 's1', title: 'Exmouth', status: 'idle', terminalId: 'term-9', cliSource: 'claude', projectPath: '/secret' } },
    }));
  });
});

afterEach(async () => {
  for (const s of serverSockets) s.terminate();
  await new Promise<void>((r) => wss.close(() => r()));
});

function makeHub(signIn?: (id: string, fresh: boolean) => Promise<RelaySignIn>): Fake {
  const events: RemoteRelayEvent[] = [];
  const signIns: boolean[] = [];
  const released: string[] = [];
  const timers: Fake['timers'] = [];
  const hub = createRelayHub({
    signIn: async (id, fresh) => {
      signIns.push(fresh);
      return signIn ? signIn(id, fresh) : { ok: true, origin, token: fresh ? 'tok-2' : 'tok-1' };
    },
    release: (id) => released.push(id),
    connect: (url, headers) => new WebSocket(url, { headers }) as unknown as RelaySocketLike,
    emit: (e) => events.push(e),
    clientId: () => 'aasc-desktop-test',
    label: () => 'Test Mac',
    setTimeout: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => { (t as { live: boolean }).live = false; },
  });
  const runTimers = (ms?: number) => {
    for (const t of timers.splice(0)) if (t.live && (ms === undefined || t.ms === ms)) t.fn();
  };
  return { hub, events, signIns, released, timers, runTimers };
}

const stateOf = (f: Fake) => f.events.filter((e) => e.kind === 'state').map((e) => (e as { state: string }).state);

describe('createRelayHub', () => {
  it('connects as this computer (cookie, own Origin, presence id and name) and passes slim sessions on', async () => {
    const f = makeHub();
    f.hub.open(ID);
    await until(() => f.events.some((e) => e.kind === 'sessions'));
    const req = upgrades[0];
    expect(req.headers.cookie).toBe('auth_token=tok-1');
    expect(req.headers.origin).toBe(origin);
    const url = new URL(req.url ?? '', origin);
    expect(url.pathname).toBe('/ws');
    expect(url.searchParams.get('clientId')).toBe('aasc-desktop-test');
    expect(url.searchParams.get('label')).toBe('Test Mac');
    expect(stateOf(f)).toEqual(['connecting', 'open']);
    const sessions = f.events.find((e) => e.kind === 'sessions');
    expect(JSON.stringify(sessions)).not.toContain('/secret');
    f.hub.closeAll();
  });

  it('opens the socket with the sign-in’s TLS pin, so connect can check the certificate first (Dec 24 2026)', async () => {
    const pin = 'ab'.repeat(32);
    const pins: Array<string | null | undefined> = [];
    const hub = createRelayHub({
      signIn: async () => ({ ok: true, origin, token: 'tok-1', pin }),
      release: () => undefined,
      connect: (url, headers, p) => { pins.push(p); return new WebSocket(url, { headers }) as unknown as RelaySocketLike; },
      emit: () => undefined, clientId: () => 'aasc-desktop-test', label: () => 'Test Mac',
      setTimeout: () => null, clearTimeout: () => undefined,
    });
    hub.open(ID);
    await until(() => pins.length > 0);
    expect(pins).toEqual([pin]);
    hub.closeAll();
  });

  it("keeps a shared session's folder for the `/` list without sending it to the page (Dec 14 2026)", async () => {
    const f = makeHub();
    expect(f.hub.projectPathOf(ID, 's1')).toBeUndefined();
    f.hub.open(ID);
    await until(() => f.events.some((e) => e.kind === 'sessions'));
    expect(f.hub.projectPathOf(ID, 's1')).toBe('/secret');
    expect(f.hub.projectPathOf(ID, 'not-shared')).toBeUndefined();
    serverSockets[0].send(JSON.stringify({ type: 'session_removed', sessionId: 's1' }));
    await until(() => f.events.some((e) => e.kind === 'removed'));
    expect(f.hub.projectPathOf(ID, 's1')).toBeUndefined();
    expect(JSON.stringify(f.events)).not.toContain('/secret');
    f.hub.closeAll();
    expect(f.hub.projectPathOf(ID, 's1')).toBeUndefined();
  });

  it('sends only allowed messages, and passes frames only for terminals it watches', async () => {
    const f = makeHub();
    f.hub.open(ID);
    await until(() => f.hub.stateOf(ID) === 'open');
    expect(f.hub.send(ID, JSON.stringify({ type: 'kill_session', sessionId: 's1' }))).toBe(false);
    expect(f.hub.send(ID, JSON.stringify({ type: 'terminal_subscribe', terminalId: 'term-9' }))).toBe(true);
    expect(f.hub.send(ID, JSON.stringify({ type: 'terminal_input', terminalId: 'term-9', data: 'hi' }))).toBe(true);
    await until(() => received.length === 2);
    expect(received.map((r) => JSON.parse(r).type)).toEqual(['terminal_subscribe', 'terminal_input']);
    serverSockets[0].send(JSON.stringify({ type: 'terminal_output', terminalId: 'term-9', data: 'aGk=' }));
    serverSockets[0].send(JSON.stringify({ type: 'terminal_output', terminalId: 'term-other', data: 'eA==' }));
    serverSockets[0].send(JSON.stringify({ type: 'queue_update', sessionId: 's1', items: [] }));
    await until(() => f.events.some((e) => e.kind === 'frame'));
    await new Promise((r) => setTimeout(r, 50));
    const frames = f.events.filter((e) => e.kind === 'frame');
    expect(frames).toHaveLength(1);
    expect(JSON.parse((frames[0] as { data: string }).data).terminalId).toBe('term-9');
    f.hub.closeAll();
  });

  it('after the computer refuses the session (4001) it signs in afresh and reconnects', async () => {
    const f = makeHub();
    f.hub.open(ID);
    await until(() => f.hub.stateOf(ID) === 'open');
    serverSockets[0].close(4001, 'Unauthorized');
    await until(() => f.hub.stateOf(ID) === 'offline');
    f.runTimers();
    await until(() => upgrades.length === 2 && f.hub.stateOf(ID) === 'open');
    expect(f.signIns).toEqual([false, true]);
    expect(upgrades[1].headers.cookie).toBe('auth_token=tok-2');
    f.hub.closeAll();
  });

  // Seen against a real server (Dec 3 2026): a session it doesn't know is accepted, then closed 4001 at once. The
  // back-off must still grow, or the relay signs in again every second, pushing the computer's other sessions out.
  it('keeps backing off when the computer accepts the socket and closes it at once', async () => {
    const refusing = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => refusing.once('listening', () => r()));
    refusing.on('connection', (ws) => ws.close(4001, 'Unauthorized'));
    const refusingOrigin = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}`;
    const f = makeHub(async () => ({ ok: true, origin: refusingOrigin, token: 't' }));
    f.hub.open(ID);
    const gaps: number[] = [];
    for (let i = 0; i < 3; i++) {
      await until(() => f.timers.some((t) => t.live));
      gaps.push(...f.timers.filter((t) => t.live).map((t) => t.ms));
      f.runTimers();
    }
    expect(gaps).toEqual([1000, 2000, 5000]);
    f.hub.closeAll();
    await new Promise<void>((r) => refusing.close(() => r()));
  });

  it('a removed computer is not retried until opened again; offline is retried', async () => {
    const revoked = makeHub(async () => ({ ok: false, state: 'revoked', message: 'Removed on that computer' }));
    revoked.hub.open(ID);
    await until(() => revoked.hub.stateOf(ID) === 'revoked');
    expect(revoked.timers.filter((t) => t.live)).toHaveLength(0);
    const offline = makeHub(async () => ({ ok: false, state: 'offline', message: 'No answer' }));
    offline.hub.open(ID);
    await until(() => offline.hub.stateOf(ID) === 'offline');
    expect(offline.timers.filter((t) => t.live).map((t) => t.ms)).toEqual([1000]);
    offline.hub.closeAll();
  });

  it('closes a minute after the last panel lets go, and a panel back in time keeps it', async () => {
    const f = makeHub();
    f.hub.open(ID);
    await until(() => f.hub.stateOf(ID) === 'open');
    f.hub.close(ID);
    expect(f.timers.filter((t) => t.live).map((t) => t.ms)).toEqual([RELAY_IDLE_CLOSE_MS]);
    f.hub.open(ID);
    f.runTimers(RELAY_IDLE_CLOSE_MS);
    expect(f.hub.stateOf(ID)).toBe('open');
    f.hub.close(ID);
    f.runTimers(RELAY_IDLE_CLOSE_MS);
    expect(f.hub.stateOf(ID)).toBeNull();
    expect(f.released).toEqual([ID]);
    await until(() => serverSockets[0].readyState === WebSocket.CLOSED);
  });
});

// The Client editions ship no node_modules (electron-builder.client-base.cjs), so `ws` may load only in the Full app:
// the relay's IPC module is registered from main.ts alone, and nothing the Clients load imports it or `ws`.
describe('the relay stays out of the Client editions', () => {
  it('only main.ts registers it; remoteHandlers, heldSessions and the hub never import ws', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    expect(read('electron/main.ts')).toMatch(/registerRemoteRelayHandlers\(\)/);
    expect(read('electron/clientMain.ts')).not.toMatch(/remoteRelayHandlers/);
    expect(read('electron-builder.client-base.cjs')).toMatch(/'remote\/remoteCommands'/);
    for (const p of ['electron/ipc/remoteHandlers.ts', 'electron/remote/heldSessions.ts', 'electron/remote/remoteRelay.ts', 'electron/remote/relayRules.ts', 'electron/remote/remoteCommands.ts']) {
      const src = read(p);
      expect(src, p).not.toMatch(/from 'ws'|require\('ws'\)|remoteRelayHandlers/);
      expect(src.replace(/^import type .*$/gm, ''), p).not.toMatch(/from '\.\.\/remote\/remoteRelay\.js'/);
    }
  });
});
