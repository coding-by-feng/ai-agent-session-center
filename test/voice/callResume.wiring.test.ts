// Review Dec 24 2026: what else can happen while a paused call's line is reopening. The real call manager, voice call
// and Gemini line, wired as wiring.ts wires them; only the sockets, the brain and the sessions are fakes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createCallManager, type CallManagerDeps } from '../../server/voice/callManager.js';
import { openGeminiCall, type LiveSocketLike } from '../../server/voice/geminiLive.js';
import { startVoiceCall, CLOSE_GRACE_MS } from '../../server/voice/voiceCall.js';
import type { DigestSession } from '../../server/voice/digest.js';

const MAC = { isLocal: true, key: '' };
/** The first call's paused limit, short so a test can reach it; every later call keeps the real 4 h. */
const FIRST_CALL_PAUSED_MAX_MS = 60_000;

class FakeSocket extends EventEmitter implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string) { super(); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = 3; }
  /** A socket the Mac already closed never opens (as with ws). */
  open(): void { if (this.readyState === 3) return; this.readyState = 1; this.emit('open'); }
  server(msg: unknown): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  /** The handle this socket's setup asked to resume, or null for a fresh session. */
  handle(): string | null {
    const setup = this.sent.find((m) => 'setup' in m)?.setup as { sessionResumption?: { handle?: string } } | undefined;
    return setup?.sessionResumption?.handle ?? null;
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig() {
  const sockets: FakeSocket[] = [];
  const ended: Array<{ callId: string; reason: string }> = [];
  let handles = 0;
  let started = 0;
  const sessions: DigestSession[] = [{ sessionId: 'a', title: 'build-fix', status: 'working', lastActivityAt: 1, isCentral: false }];
  const d: CallManagerDeps = {
    apiKey: () => 'AIzaSy-secret-gemini-key-1234567890',
    voice: () => 'Kore',
    openLine: ({ apiKey, instructions, voice }) => openGeminiCall({
      apiKey, instructions, voice, reconnectDelaysMs: [10, 10],
      connect: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
    }),
    startCall: ({ sideband }) => startVoiceCall({
      sideband, brain: { ask: vi.fn(async () => 'Done.') }, isLocal: true,
      sessions: () => sessions, onSessionsChanged: () => () => undefined,
      ...((started += 1) === 1 ? { pausedMaxMs: FIRST_CALL_PAUSED_MAX_MS } : {}),
    }),
    newId: (() => { let n = 0; return () => `call-${(n += 1)}`; })(),
    newTicket: (() => { let n = 0; return () => `ticket-${(n += 1)}`; })(),
    now: () => Date.now(),
    onCallEnded: ({ callId, reason }) => { ended.push({ callId, reason }); },
  };
  const m = createCallManager(d);
  const last = (): FakeSocket => sockets[sockets.length - 1];
  /** The newest socket opens and finishes its setup, and gets a resumption handle. */
  const bringUp = (): FakeSocket => {
    const s = last();
    s.open();
    s.server({ setupComplete: {} });
    s.server({ sessionResumptionUpdate: { resumable: true, newHandle: `h${(handles += 1)}` } });
    return s;
  };
  const start = async (): Promise<string> => {
    const started = m.start({ owner: MAC });
    await vi.advanceTimersByTimeAsync(0);
    bringUp();
    const { callId, ticket } = await started;
    // The device connects its audio, as a real one does; else the ticket timer ends the call after a minute.
    expect(m.claimAudio(callId, ticket)).not.toBeNull();
    return callId;
  };
  /** Sockets the Mac still holds open: what Google would bill. */
  const openSockets = (): number => sockets.filter((s) => s.readyState === 1).length;
  const live = (): string[] => m.calls().filter((c) => c.live).map((c) => c.callId);
  return { m, sockets, ended, last, bringUp, start, openSockets, live };
}

describe('while a paused call is reopening', () => {
  it('a new call starting meanwhile ends with only the new call live and one Gemini socket open', async () => {
    const r = rig();
    const a = await r.start();
    const b = await r.start(); // A is paused now
    expect(r.live()).toEqual([b]);
    const before = r.sockets.length;
    const resumeA = r.m.setPaused(a, MAC, false); // pauses B, then reopens A
    await vi.advanceTimersByTimeAsync(0);
    expect(r.sockets).toHaveLength(before + 1); // A's line is dialling, not yet set up
    const reopening = r.last();

    const startC = r.m.start({ owner: MAC });
    await vi.advanceTimersByTimeAsync(0);
    const cSocket = r.last();
    expect(cSocket).not.toBe(reopening);
    cSocket.open();
    cSocket.server({ setupComplete: {} });
    await vi.advanceTimersByTimeAsync(0);
    // C waits for A's switch to finish before it pauses the others.
    reopening.open();
    expect(reopening.handle()).toBe('h1'); // resumed on A's own handle
    reopening.server({ setupComplete: {} });
    await expect(resumeA).resolves.toEqual({ paused: false, active: true });
    const { callId: c, ticket } = await startC;
    expect(r.m.claimAudio(c, ticket)).not.toBeNull();

    expect(r.live()).toEqual([c]);
    expect(r.m.calls().map((x) => [x.callId, x.paused])).toEqual([[a, true], [b, true], [c, false]]);
    expect(r.openSockets()).toBe(1);
    expect(r.ended).toEqual([]);
    // The manager still switches afterwards.
    const resumeB = r.m.setPaused(b, MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    r.bringUp();
    await expect(resumeB).resolves.toEqual({ paused: false, active: true });
    expect(r.live()).toEqual([b]);
    expect(r.openSockets()).toBe(1);
  });

  it('a new call starting meanwhile still comes up when the reopening line fails', async () => {
    const r = rig();
    const a = await r.start();
    await r.start();
    const resumeA = r.m.setPaused(a, MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    const reopening = r.last();
    const startC = r.m.start({ owner: MAC });
    await vi.advanceTimersByTimeAsync(0);
    r.bringUp();
    // The handle is refused, then the one fresh line is refused too.
    reopening.emit('close', 1008, Buffer.from('bad handle'));
    await vi.advanceTimersByTimeAsync(20);
    r.last().emit('close', 1008, Buffer.from('refused'));
    await vi.advanceTimersByTimeAsync(20);
    await expect(resumeA).resolves.toEqual({ paused: false, active: false });
    const { callId: c, ticket } = await startC;
    expect(r.m.claimAudio(c, ticket)).not.toBeNull();
    expect(r.ended).toEqual([{ callId: a, reason: 'connection_lost' }]);
    expect(r.live()).toEqual([c]);
    expect(r.openSockets()).toBe(1);
  });

  it('ending the call meanwhile settles the resume, closes its line for good and frees the manager', async () => {
    const r = rig();
    const a = await r.start();
    const b = await r.start();
    const resumeA = r.m.setPaused(a, MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    const reopening = r.last();
    expect(r.m.end(a, MAC)).toBe(true);
    // Settled by the call ending, well before the switch timeout would give up on it.
    await vi.advanceTimersByTimeAsync(CLOSE_GRACE_MS);
    await expect(resumeA).resolves.toEqual({ paused: false, active: false });
    expect(r.ended).toEqual([{ callId: a, reason: 'close_requested' }]);
    expect(r.m.calls().map((x) => x.callId)).toEqual([b]);
    // The reopening socket answering late changes nothing, and nothing dials again.
    expect(reopening.readyState).toBe(3); // the Mac hung up the dialling socket
    const count = r.sockets.length;
    reopening.open();
    reopening.server({ setupComplete: {} });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sockets).toHaveLength(count);
    expect(r.openSockets()).toBe(0);
    // The manager still switches and starts afterwards.
    const resumeB = r.m.setPaused(b, MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    r.bringUp();
    await expect(resumeB).resolves.toEqual({ paused: false, active: true });
    await expect(r.start()).resolves.toBe('call-3');
    expect(r.live()).toEqual(['call-3']);
  });

  it('the paused limit firing meanwhile ends the call once, as paused_limit, and frees the manager', async () => {
    const r = rig();
    const a = await r.start();
    const b = await r.start(); // A paused from now
    await vi.advanceTimersByTimeAsync(FIRST_CALL_PAUSED_MAX_MS - 1_000);
    const resumeA = r.m.setPaused(a, MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    const reopening = r.last();
    await vi.advanceTimersByTimeAsync(2_000); // the limit passes while the line is still dialling
    await expect(resumeA).resolves.toEqual({ paused: false, active: false });
    expect(r.ended).toEqual([{ callId: a, reason: 'paused_limit' }]);
    expect(r.m.calls().map((x) => x.callId)).toEqual([b]);
    expect(reopening.readyState).toBe(3); // the Mac hung up the dialling socket
    const count = r.sockets.length;
    reopening.open();
    reopening.server({ setupComplete: {} });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.sockets).toHaveLength(count);
    expect(r.openSockets()).toBe(0);
    expect(r.ended).toHaveLength(1);
    await expect(r.start()).resolves.toBe('call-3');
    expect(r.live()).toEqual(['call-3']);
  });
});

describe('any number of calls (Dec 24 2026: no cap)', () => {
  it('six calls on this Mac: all kept, exactly one live, five paused, one Gemini socket open', async () => {
    const r = rig();
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await r.start());
    expect(r.m.calls().map((c) => c.callId)).toEqual(ids);
    expect(r.live()).toEqual([ids[5]]);
    expect(r.m.calls().filter((c) => c.paused)).toHaveLength(5);
    expect(r.openSockets()).toBe(1);
    expect(r.ended).toEqual([]);
    // Resuming the oldest pauses the newest; still one socket.
    const resumed = r.m.setPaused(ids[0], MAC, false);
    await vi.advanceTimersByTimeAsync(0);
    r.bringUp();
    await expect(resumed).resolves.toEqual({ paused: false, active: true });
    expect(r.live()).toEqual([ids[0]]);
    expect(r.openSockets()).toBe(1);
  });

  it('ending every call releases every timer they held (paused limits, keepalives, tickets, turn gates)', async () => {
    const r = rig();
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await r.start());
    expect(vi.getTimerCount()).toBeGreaterThan(0); // the calls do hold timers before they end
    for (const id of ids) expect(r.m.end(id, MAC)).toBe(true);
    await vi.advanceTimersByTimeAsync(CLOSE_GRACE_MS);
    expect(r.m.calls()).toEqual([]);
    expect(r.ended.map((e) => e.callId).sort()).toEqual([...ids].sort());
    expect(r.openSockets()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
