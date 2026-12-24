/**
 * Who gets a session update as a patch, and who gets it whole (Nov 2026; format in sessionWire.test.ts).
 *
 * A device says `caps=patch` when it connects. Every other device (an older page, a Client edition that
 * carries its own UI, the `aasc` terminal client) is sent exactly what it was sent before.
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { applySessionPatch, type SessionPatch } from '../src/lib/sessionPatch.js';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), default: {},
}));

type Dict = Record<string, unknown>;

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Dict[] = [];
  send = vi.fn((raw: string) => { this.sent.push(JSON.parse(raw) as Dict); });
  ping = vi.fn();
  terminate = vi.fn();
  close = vi.fn();
  say(msg: Dict): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  of(type: string): Dict[] { return this.sent.filter((m) => m.type === type); }
}

let auth: typeof import('../server/authManager.js');
let ws: typeof import('../server/wsManager.js');
let store: typeof import('../server/sessionStore.js');
const sockets: FakeSocket[] = [];
let n = 0;

function connect(opts: { local?: boolean; patch?: boolean } = {}): { socket: FakeSocket; snapshot: Dict } {
  const isLocal = opts.local !== false;
  const socket = new FakeSocket();
  ws.handleConnection(socket as never, {
    clientId: `patch-${n++}`, label: isLocal ? 'Desktop' : 'Phone', address: isLocal ? '127.0.0.1' : '192.168.1.50', isLocal,
    lineage: isLocal ? null : auth.getTokenLineage(auth.createToken()),
    ...(opts.patch ? { caps: ['patch'] } : {}),
  });
  sockets.push(socket);
  const snapshot = socket.of('snapshot')[0];
  socket.sent.length = 0;
  return { socket, snapshot };
}

const live = (id: string, over: Dict = {}): Dict => ({ ...(store.getSession(id) as unknown as Dict), ...over });
const update = (id: string, over: Dict = {}) => ws.broadcast({ type: 'session_update', session: live(id, over) });

beforeAll(async () => {
  auth = await import('../server/authManager.js');
  ws = await import('../server/wsManager.js');
  store = await import('../server/sessionStore.js');
  await store.createTerminalSession('patch-shared', { host: 'localhost', workingDir: '/tmp/patch/s', command: 'claude' });
  await store.createTerminalSession('patch-hidden', { host: 'localhost', workingDir: '/tmp/patch/h', command: 'claude' });
}, 120_000); // the store's import is slow on a loaded machine

beforeEach(() => {
  store.setSessionRemoteVisible('patch-shared', true);
  store.setSessionRemoteVisible('patch-hidden', false);
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.emit('close');
});

describe('session updates as patches', () => {
  it('numbers the snapshot of a device that takes patches, and leaves every other snapshot as it was', () => {
    const modern = connect({ patch: true });
    const legacy = connect();
    const revs = modern.snapshot.revs as Record<string, number>;
    expect(Object.keys(revs).sort()).toEqual(Object.keys(modern.snapshot.sessions as Dict).sort());
    expect(revs['patch-shared']).toBeGreaterThan(0);
    expect('revs' in legacy.snapshot).toBe(false);
  });

  it('sends the same update whole to one device and as a patch to the other, and the patch gives the same session', () => {
    const modern = connect({ patch: true });
    const legacy = connect();
    const held = (modern.snapshot.sessions as Record<string, Dict>)['patch-shared'];
    const rev = (modern.snapshot.revs as Record<string, number>)['patch-shared'];

    update('patch-shared', { status: 'waiting', title: 'Renamed' });

    const whole = legacy.socket.of('session_update');
    expect(whole).toHaveLength(1);
    expect((whole[0].session as Dict).title).toBe('Renamed');
    expect(legacy.socket.of('session_patch')).toHaveLength(0);

    expect(modern.socket.of('session_update')).toHaveLength(0);
    const patches = modern.socket.of('session_patch') as unknown as SessionPatch[];
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ sessionId: 'patch-shared', base: rev, rev: rev + 1, set: { status: 'waiting', title: 'Renamed' } });
    expect(applySessionPatch(held, patches[0])).toEqual(whole[0].session);
  });

  it('sends exactly the old message while no connected device takes patches', () => {
    const legacy = connect();
    const session = live('patch-shared', { status: 'idle' });
    ws.broadcast({ type: 'session_update', session });
    expect(legacy.socket.sent.filter((m) => m.type === 'session_update')).toEqual([JSON.parse(JSON.stringify({ type: 'session_update', session }))]);
  });

  it('never sends a remote device a patch for a session hidden from it; a session that becomes shared arrives whole', () => {
    const phone = connect({ local: false, patch: true });
    expect(Object.keys(phone.snapshot.sessions as Dict)).not.toContain('patch-hidden');

    update('patch-hidden', { status: 'waiting' });
    expect(phone.socket.sent.filter((m) => m.type === 'session_update' || m.type === 'session_patch')).toEqual([]);

    store.setSessionRemoteVisible('patch-hidden', true);
    phone.socket.sent.length = 0; // setSessionRemoteVisible may broadcast by itself
    update('patch-hidden', { status: 'idle' });
    const got = phone.socket.sent.filter((m) => m.type === 'session_update' || m.type === 'session_patch');
    expect(got.at(-1)?.type === 'session_update' || phone.socket.of('session_update').length > 0).toBe(true);
  });

  it('never tells a remote device which hidden session opened this one: not whole, not as a patch, not on a resync', () => {
    const mac = connect({ patch: true });
    const phone = connect({ local: false, patch: true });
    const held = (phone.snapshot.sessions as Record<string, Dict>)['patch-shared'];
    const openedBy = { sessionId: 'patch-hidden', centralId: null, at: 1, via: 'session' };

    update('patch-shared', { status: 'waiting', openedBy, originSessionId: 'patch-hidden' });

    expect((mac.socket.of('session_patch')[0].set as Dict).openedBy).toEqual(openedBy); // the Mac's own window keeps it
    const patches = phone.socket.of('session_patch') as unknown as SessionPatch[];
    expect(patches).toHaveLength(1);
    expect(applySessionPatch(held, patches[0])).toMatchObject({ status: 'waiting' });

    const card = store.getSession('patch-shared') as unknown as Dict;
    card.openedBy = openedBy;
    try {
      phone.socket.say({ type: 'session_resync', sessionId: 'patch-shared' });
      expect(phone.socket.of('session_update')).toHaveLength(1);
      expect(JSON.stringify(phone.socket.sent)).not.toContain('patch-hidden');
    } finally {
      delete card.openedBy;
    }
  });

  it('answers a resync request with the whole session, numbered so the next patch applies', () => {
    const modern = connect({ patch: true });
    update('patch-shared', { status: 'working' });
    modern.socket.sent.length = 0;

    modern.socket.say({ type: 'session_resync', sessionId: 'patch-shared' });

    const whole = modern.socket.of('session_update');
    expect(whole).toHaveLength(1);
    expect((whole[0].session as Dict).sessionId).toBe('patch-shared');
    const rev = whole[0].rev as number;
    update('patch-shared', { status: 'waiting' });
    expect(modern.socket.of('session_patch').at(-1)).toMatchObject({ base: rev, rev: rev + 1 });
  });

  it('refuses a resync for a session the device may not see, or one that does not exist', () => {
    const phone = connect({ local: false, patch: true });
    phone.socket.say({ type: 'session_resync', sessionId: 'patch-hidden' });
    phone.socket.say({ type: 'session_resync', sessionId: 'no-such-session' });
    phone.socket.say({ type: 'session_resync', sessionId: 42 });
    expect(phone.socket.sent).toEqual([]);
  });

  // Security review (Nov 2026): a whole session per request, with no limit, is a way to make the server
  // queue without end for a device that does not read.
  it('answers at most one resync a second for a session, and none while megabytes wait for that device', () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    try {
      const modern = connect({ patch: true });
      const asks = () => modern.socket.say({ type: 'session_resync', sessionId: 'patch-shared' });
      asks(); asks(); asks();
      expect(modern.socket.of('session_update')).toHaveLength(1);
      vi.advanceTimersByTime(1001);
      asks();
      expect(modern.socket.of('session_update')).toHaveLength(2);
      vi.advanceTimersByTime(1001);
      modern.socket.bufferedAmount = 2 * 1024 * 1024;
      asks();
      expect(modern.socket.of('session_update')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a resync request from a device that never said it takes patches', () => {
    connect({ patch: true });
    const legacy = connect();
    legacy.socket.sent.length = 0;
    legacy.socket.say({ type: 'session_resync', sessionId: 'patch-shared' });
    expect(legacy.socket.sent).toEqual([]);
  });

  it('sends a session whole again after it was removed and came back under the same id', () => {
    const modern = connect({ patch: true });
    update('patch-shared', { status: 'working' });
    ws.broadcast({ type: 'session_removed', sessionId: 'patch-shared' });
    modern.socket.sent.length = 0;
    update('patch-shared', { status: 'idle' });
    expect(modern.socket.of('session_update')).toHaveLength(1);
    expect(modern.socket.of('session_patch')).toHaveLength(0);
  });

  it('keeps no state once the last patch device has gone', () => {
    const modern = connect({ patch: true });
    update('patch-shared', { status: 'working' });
    modern.socket.emit('close');
    const legacy = connect();
    const session = live('patch-shared', { status: 'idle' });
    ws.broadcast({ type: 'session_update', session });
    expect('rev' in legacy.socket.of('session_update')[0]).toBe(false);
  });
});
