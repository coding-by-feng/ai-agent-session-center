// Dec 24 2026: the status reaches the voice's context at once, and a paused call holds no Gemini socket.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import {
  openGeminiCall, STATUS_TOOL, HANDLE_VALID_MS, type LiveSocketLike,
} from '../../server/voice/geminiLive.js';

class FakeSocket extends EventEmitter implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | null = null;
  constructor(readonly url: string) { super(); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(code = 1000): void { this.closedWith = code; this.readyState = 3; }
  open(): void { this.readyState = 1; this.emit('open'); }
  server(msg: unknown): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  drop(code: number, reason = ''): void { this.readyState = 3; this.emit('close', code, Buffer.from(reason)); }
  of(key: string): Array<Record<string, unknown>> { return this.sent.filter((m) => key in m); }
  texts(): Array<{ text: string; turnComplete: boolean }> {
    return this.of('clientContent').map((m) => {
      const cc = m.clientContent as { turns: Array<{ parts: Array<{ text: string }> }>; turnComplete: boolean };
      return { text: cc.turns[0].parts[0].text, turnComplete: cc.turnComplete };
    });
  }
  statusAnswer(): unknown {
    const r = this.of('toolResponse').map((m) => (m.toolResponse as { functionResponses: Array<{ name: string; response: { result?: string } }> }).functionResponses[0])
      .find((f) => f.name === STATUS_TOOL);
    return r?.response.result;
  }
}

function harness() {
  const sockets: FakeSocket[] = [];
  let clock = 1_000_000;
  const call = openGeminiCall({
    apiKey: 'AIzaSy-secret-gemini-key-1234567890', instructions: 'Be brief.', voice: 'Kore',
    connect: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
    reconnectDelaysMs: [10, 10],
    now: () => clock,
  });
  const live = (s = sockets[sockets.length - 1]) => { s.open(); s.server({ setupComplete: {} }); return s; };
  const last = () => sockets[sockets.length - 1];
  return { call, sockets, live, last, tick: (ms: number) => { clock += ms; } };
}

const digest = (content: string) => ({ type: 'session.thinking.append', delegation_id: null, content });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the status digest (Part 1)', () => {
  it('puts the first digest into the voice\'s context once, silently; later ones only change aasc_status', () => {
    const { call, live } = harness();
    const s = live();
    call.send(digest('AASC status: 2 sessions. Working: "api-tests".'));
    expect(s.texts()).toEqual([{ text: '[AASC context, no reply needed: AASC status: 2 sessions. Working: "api-tests".]', turnComplete: false }]);
    call.send(digest('AASC status: 2 sessions. Needs the user: "api-tests".'));
    expect(s.texts()).toHaveLength(1);
    s.server({ toolCall: { functionCalls: [{ id: 'st', name: STATUS_TOOL }] } });
    expect(s.statusAnswer()).toBe('AASC status: 2 sessions. Needs the user: "api-tests".');
  });

  it('builds the status at once when aasc_status is asked before any digest, and never says "No status yet."', () => {
    const { call, live } = harness();
    const s = live();
    call.setStatusSource?.(() => 'AASC status: 1 session. Working: "build-fix".');
    s.server({ toolCall: { functionCalls: [{ id: 'st', name: STATUS_TOOL }] } });
    expect(s.statusAnswer()).toBe('AASC status: 1 session. Working: "build-fix".');

    const bare = harness();
    const t = bare.live();
    t.server({ toolCall: { functionCalls: [{ id: 'st', name: STATUS_TOOL }] } });
    expect(t.statusAnswer()).not.toMatch(/No status yet/);
    expect(String(t.statusAnswer())).toMatch(/ask_aasc/);
  });

  it('answers with the latest digest when the status source fails', () => {
    const { call, live } = harness();
    const s = live();
    call.send(digest('AASC status: no sessions are open.'));
    call.setStatusSource?.(() => { throw new Error('store gone'); });
    s.server({ toolCall: { functionCalls: [{ id: 'st', name: STATUS_TOOL }] } });
    expect(s.statusAnswer()).toBe('AASC status: no sessions are open.');
  });

  it('keeps the context after an invisible reconnect with a handle (goAway): no second seed', () => {
    const { call, live, sockets } = harness();
    const s = live();
    call.send(digest('first'));
    s.server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
    s.server({ goAway: {} });
    vi.advanceTimersByTime(10);
    const t = live(sockets[1]);
    call.send(digest('second'));
    expect(t.texts()).toEqual([]);
  });
});

describe('suspend and resume (Part 2)', () => {
  it('suspend closes the socket without ending the call, stops audio and keepalives', () => {
    const { call, live, sockets } = harness();
    const closed = vi.fn();
    call.onClose(closed);
    const s = live();
    call.suspend?.();
    expect(s.closedWith).toBe(1000);
    expect(closed).not.toHaveBeenCalled();
    call.sendAudio('AAAA');
    vi.advanceTimersByTime(10 * 60_000);
    expect(sockets).toHaveLength(1);
    expect(s.of('realtimeInput')).toEqual([]);
  });

  it('resumes on the newest handle: same object, no fresh seed', async () => {
    const { call, live, sockets, tick } = harness();
    const s = live();
    call.send(digest('d1'));
    s.server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
    s.server({ sessionResumptionUpdate: { newHandle: 'h2', resumable: true } });
    call.suspend?.();
    tick(30 * 60_000);
    const resumed = call.resume?.(() => 'Earlier in this call: Person: hi');
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    expect((sockets[1].of('setup')[0].setup as Record<string, unknown>).sessionResumption).toEqual({ handle: 'h2' });
    sockets[1].server({ setupComplete: {} });
    await expect(resumed).resolves.toBe('resumed');
    expect(sockets[1].texts()).toEqual([]);
    call.sendAudio('BBBB');
    expect(sockets[1].of('realtimeInput')).toHaveLength(1);
  });

  it('opens a fresh line when the handle is too old, seeded with the call\'s own words and the latest digest', async () => {
    const { call, live, sockets, tick } = harness();
    const s = live();
    call.send(digest('AASC status: 1 session.'));
    s.server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
    call.suspend?.();
    tick(HANDLE_VALID_MS + 1);
    const resumed = call.resume?.(() => 'Earlier in this call: Person: fix the build');
    sockets[1].open();
    expect((sockets[1].of('setup')[0].setup as Record<string, unknown>).sessionResumption).toEqual({});
    sockets[1].server({ setupComplete: {} });
    await expect(resumed).resolves.toBe('fresh');
    const texts = sockets[1].texts().map((t) => t.text);
    expect(texts).toEqual([
      '[AASC context, no reply needed: Earlier in this call: Person: fix the build]',
      '[AASC context, no reply needed: AASC status: 1 session.]',
    ]);
    expect(sockets[1].texts().every((t) => !t.turnComplete)).toBe(true);
  });

  it('seeds the digest exactly once on a fresh line when the call was never seeded before its pause', async () => {
    const { call, live, sockets, tick } = harness();
    const s = live();
    s.server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
    call.suspend?.();
    call.send(digest('AASC status: 3 sessions.'));
    tick(HANDLE_VALID_MS + 1);
    const resumed = call.resume?.(() => '');
    sockets[1].open();
    sockets[1].server({ setupComplete: {} });
    await resumed;
    expect(sockets[1].texts().filter((t) => t.text.includes('AASC status: 3 sessions.'))).toHaveLength(1);
  });

  it('falls back to a fresh line when the handle is refused', async () => {
    const { call, live, sockets } = harness();
    const s = live();
    s.server({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } });
    call.suspend?.();
    const resumed = call.resume?.(() => '');
    sockets[1].open();
    sockets[1].drop(1008, 'session not found');
    vi.advanceTimersByTime(10);
    expect(sockets).toHaveLength(3);
    sockets[2].open();
    expect((sockets[2].of('setup')[0].setup as Record<string, unknown>).sessionResumption).toEqual({});
    sockets[2].server({ setupComplete: {} });
    await expect(resumed).resolves.toBe('fresh');
  });

  it('rejects and ends the call when no line can open', async () => {
    const { call, live, sockets } = harness();
    const closed = vi.fn();
    call.onClose(closed);
    live();
    call.suspend?.();
    const resumed = call.resume?.(() => '');
    sockets[1].open();
    sockets[1].drop(1011, 'internal');
    await expect(resumed).rejects.toThrow();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a session.close while suspended ends the call', () => {
    const { call, live } = harness();
    const closed = vi.fn();
    call.onClose(closed);
    live();
    call.suspend?.();
    call.send({ type: 'session.close' });
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
