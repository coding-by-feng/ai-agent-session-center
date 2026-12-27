// Dec 27 2026: a call said "Live" for minutes on a line that had died without closing. The line is pinged now, comes
// back by itself, and what the dead one did not get is sent again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { DOWN_NOTICE_MS, HANDOVER_MS, LINE_BUFFER_MAX, openGeminiCall, RECONNECT_GIVE_UP_MS, type LiveSocketLike } from '../../server/voice/geminiLive.js';
import { SWITCH_TIMEOUT_MS } from '../../server/voice/callManager.js';
import { REFUSED_TRIES, createLineHealth, DEAD_AFTER_PINGS, KEPT_BYTES, KEPT_SPEECH_MS, LINE_PING_MS, refusalOf } from '../../server/voice/lineHealth.js';

class FakeSocket extends EventEmitter implements LiveSocketLike {
  readyState = 0;
  sent: Array<Record<string, any>> = [];
  terminated = false;
  /** A live line answers pings; a dead one says nothing. */
  answering = true;
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = 3; }
  terminate(): void { this.terminated = true; this.readyState = 3; }
  ping(data: string): void { if (this.answering) this.emit('pong', Buffer.from(data)); }
  server(msg: unknown): void { this.emit('message', Buffer.from(JSON.stringify(msg))); }
  up(): this { this.readyState = 1; this.emit('open'); this.server({ setupComplete: {} }); return this; }
  refuse(reason: string): void { this.readyState = 1; this.emit('open'); this.readyState = 3; this.emit('close', 1008, Buffer.from(reason)); }
  get handle(): string | undefined { return this.sent[0].setup.sessionResumption.handle; }
  get audio(): string[] { return this.sent.flatMap((m) => (m.realtimeInput?.audio ? [m.realtimeInput.audio.data] : [])); }
  get texts(): string[] { return this.sent.flatMap((m) => (m.clientContent ? [m.clientContent.turns[0].parts[0].text] : [])); }
}

function harness(handle: string | null = 'h1') {
  const sockets: FakeSocket[] = [];
  const call = openGeminiCall({
    apiKey: 'AIzaSy-secret-gemini-key-1234567890', instructions: 'Be brief.', voice: 'Kore', reconnectDelaysMs: [10],
    connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
  });
  const ended = vi.fn();
  const states: boolean[] = [];
  call.onClose(ended);
  call.onLineState((up) => states.push(up));
  call.setContextSource?.(() => 'Earlier in this call: Person: two floors');
  const first = sockets[0].up();
  if (handle) first.server({ sessionResumptionUpdate: { newHandle: handle, resumable: true } });
  return { call, sockets, ended, states, first, last: () => sockets[sockets.length - 1] };
}

const DEAD_MS = LINE_PING_MS * (DEAD_AFTER_PINGS + 1);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a line that died without closing', () => {
  it('is noticed within 15 s, dropped and reopened on the same conversation, and the device is told', () => {
    const t = harness();
    vi.advanceTimersByTime(LINE_PING_MS);
    t.first.answering = false;
    vi.advanceTimersByTime(DEAD_MS);
    expect(t.first.terminated).toBe(true);
    expect(t.states).toEqual([false]);
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().handle).toBe('h1');
    expect(t.states).toEqual([false, true]);
    expect(t.ended).not.toHaveBeenCalled();
  });

  it('sends the speech the dead line never got, in order, and what was said while it was down; not what arrived', () => {
    const t = harness();
    t.call.sendAudio('ARRIVED0');
    vi.advanceTimersByTime(LINE_PING_MS);
    t.first.answering = false;
    t.call.sendAudio('LOST1111');
    vi.advanceTimersByTime(DEAD_MS);
    t.call.sendAudio('DOWN2222');
    vi.advanceTimersByTime(10);
    t.last().up();
    t.call.sendAudio('LIVE3333');
    expect(t.last().audio).toEqual(['LOST1111', 'DOWN2222', 'LIVE3333']);
  });

  it('says an answer again that went into the dead line', () => {
    const t = harness();
    t.first.server({ toolCall: { functionCalls: [{ id: 'q1', name: 'ask_aasc' }] } });
    vi.advanceTimersByTime(LINE_PING_MS);
    t.first.answering = false;
    t.call.send({ type: 'session.commentary.append', delegation_id: 'q1', content: 'The tests pass.' });
    vi.advanceTimersByTime(DEAD_MS + 10);
    t.last().up();
    expect(t.last().texts.filter((x) => x.includes('The tests pass.'))).toHaveLength(1);
  });

  it('is never judged by pings it has not shown it answers', () => {
    const sockets: FakeSocket[] = [];
    openGeminiCall({ apiKey: 'k', instructions: '', voice: 'Kore', connect: () => { const s = new FakeSocket(); s.answering = false; sockets.push(s); return s; } });
    sockets[0].up();
    vi.advanceTimersByTime(10 * 60_000);
    expect(sockets).toHaveLength(1);
  });

  it('stays quiet for a healthy line, however long', () => {
    const t = harness();
    vi.advanceTimersByTime(30 * 60_000);
    expect(t.sockets).toHaveLength(1);
    expect(t.states).toEqual([]);
  });
});

describe('a refused reconnect', () => {
  it('opens a new line told what was said when the conversation is gone (the Dec 24 call ended here)', () => {
    const t = harness();
    t.first.emit('close', 1008, Buffer.from('Requested entity was not found.'));
    vi.advanceTimersByTime(10);
    t.last().refuse('BidiGenerateContent session not found or expired');
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().handle).toBeUndefined();
    expect(t.last().texts).toEqual(['[AASC context, no reply needed: Earlier in this call: Person: two floors]']);
    expect(t.ended).not.toHaveBeenCalled();
  });

  it('tries the same conversation again while Google still holds the dead line, then opens a new one', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    const handles: Array<string | undefined> = [];
    for (let i = 0; i <= REFUSED_TRIES; i += 1) {
      vi.advanceTimersByTime(10);
      t.last().refuse('BidiGenerateContent session is already connected to an existing client');
      handles.push(t.last().handle);
    }
    expect(handles).toEqual([...Array<string>(REFUSED_TRIES).fill('h1'), undefined]);
    expect(t.ended).not.toHaveBeenCalled();
  });

  it('ends the call once the line has been down for two minutes', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    for (let i = 0; i < 40 && !t.ended.mock.calls.length; i += 1) {
      vi.advanceTimersByTime(5_000);
      t.last().emit('close', 1006, Buffer.from(''));
    }
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(t.sockets.length * 5_000).toBeLessThanOrEqual(RECONNECT_GIVE_UP_MS + 10_000);
  });

  it('counts a line that comes up and goes at once as still down', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    for (let i = 0; i < 40 && !t.ended.mock.calls.length; i += 1) {
      vi.advanceTimersByTime(5_000);
      t.last().up().emit('close', 1011, Buffer.from('internal'));
    }
    expect(t.ended).toHaveBeenCalledTimes(1);
  });
});

describe('telling the device', () => {
  it('says nothing for a planned reconnect that is back within two seconds', () => {
    const t = harness();
    t.first.server({ goAway: { timeLeft: '5s' } });
    vi.advanceTimersByTime(DOWN_NOTICE_MS - 100);
    t.last().up();
    vi.advanceTimersByTime(DOWN_NOTICE_MS);
    expect(t.states).toEqual([]);
  });

  it('a pause during an outage clears the notice and keeps nothing said before it', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    vi.advanceTimersByTime(DOWN_NOTICE_MS);
    t.call.sendAudio('BEFORE00');
    expect(t.states).toEqual([false]);
    t.call.suspend?.();
    expect(t.states).toEqual([false, true]);
    void t.call.resume?.(() => '');
    t.last().up();
    expect(t.last().audio).toEqual([]);
  });
});

// Dec 27 2026 (review): what the first version got wrong.
describe('speech is sent again only when it has to be', () => {
  it('not after Google acted on it: the request would run twice', () => {
    const t = harness();
    vi.advanceTimersByTime(LINE_PING_MS);
    t.first.answering = false;
    t.call.sendAudio('REQUEST1');
    t.first.server({ toolCall: { functionCalls: [{ id: 'q1', name: 'ask_aasc' }] } });
    t.first.emit('close', 1006, Buffer.from(''));
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().audio).toEqual([]);
  });

  it('nor after the voice began its answer', () => {
    const t = harness();
    vi.advanceTimersByTime(LINE_PING_MS);
    t.call.sendAudio('HELLO111');
    t.first.server({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
    t.first.emit('close', 1006, Buffer.from(''));
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().audio).toEqual([]);
  });

  it('a goAway first learns what arrived; what is said meanwhile goes to the next line', () => {
    const t = harness();
    t.first.answering = false;
    t.call.sendAudio('ARRIVED0');
    const pings: string[] = [];
    t.first.ping = (d: string) => { pings.push(d); };
    t.first.server({ goAway: { timeLeft: '50s' } });
    t.call.sendAudio('MEANWHIL');
    expect(t.first.audio).toEqual(['ARRIVED0']);
    expect(t.sockets).toHaveLength(1);
    t.first.emit('pong', Buffer.from(pings[0]));
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().audio).toEqual(['MEANWHIL']);
  });

  it('a goAway on a line that says nothing moves on anyway', () => {
    const t = harness();
    t.first.answering = false;
    t.call.sendAudio('MAYBE000');
    t.first.server({ goAway: {} });
    vi.advanceTimersByTime(HANDOVER_MS + 10);
    expect(t.sockets).toHaveLength(2);
  });

  it('is kept through failed tries, even before the line ever answered a ping', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    t.call.sendAudio('KEPT1111');
    vi.advanceTimersByTime(10);
    t.last().emit('close', 1006, Buffer.from(''));
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().audio).toEqual(['KEPT1111']);
  });
});

describe('a weak line', () => {
  it('that never answers after coming back does not count as back: no growing resend, and the call ends', () => {
    const t = harness();
    vi.advanceTimersByTime(LINE_PING_MS);
    t.first.answering = false;
    const sizes: number[] = [];
    let known = 1;
    for (let ms = 0; ms < 240_000 && !t.ended.mock.calls.length; ms += 100) {
      t.call.sendAudio('CHUNK000');
      vi.advanceTimersByTime(100);
      if (t.sockets.length > known) { known = t.sockets.length; t.last().answering = false; t.last().up(); sizes.push(t.last().audio.length); }
    }
    expect(t.ended).toHaveBeenCalledTimes(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(KEPT_SPEECH_MS / 100 + 1);
  });

  it('gets speech as it has room for it, so a ping never waits behind half a minute of audio', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    for (let i = 0; i < 5; i += 1) t.call.sendAudio(`CHUNK00${i}`);
    vi.advanceTimersByTime(10);
    const s = t.last() as FakeSocket & { bufferedAmount: number };
    s.bufferedAmount = LINE_BUFFER_MAX + 1;
    s.up();
    expect(s.audio).toEqual([]);
    s.bufferedAmount = 0;
    vi.advanceTimersByTime(60);
    expect(s.audio).toHaveLength(5);
  });
});

describe('around an outage', () => {
  it('pause then resume while offline keeps trying, on the same conversation', async () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    t.call.suspend?.();
    let how = '';
    void t.call.resume?.(() => '').then((h) => { how = h; });
    for (let i = 0; i < 5; i += 1) { t.last().emit('close', 1006, Buffer.from('')); vi.advanceTimersByTime(1_000); }
    expect(t.ended).not.toHaveBeenCalled();
    t.last().up();
    await Promise.resolve();
    expect(t.last().handle).toBe('h1');
    expect(how).toBe('resumed');
  });

  it('a resume is over before the switch that asked for it, whatever the network does', async () => {
    const t = harness();
    t.call.suspend?.();
    let gone = false;
    t.call.resume?.(() => '').catch(() => { gone = true; });
    // Refused at once for 14 s, then every try hangs.
    for (let i = 0; i < 14; i += 1) { t.last().emit('close', 1006, Buffer.from('')); vi.advanceTimersByTime(1_000); }
    vi.advanceTimersByTime(SWITCH_TIMEOUT_MS - 14_000 - 500);
    await Promise.resolve();
    await Promise.resolve();
    expect(gone).toBe(true);
  });

  it('a handle refused for a reason not known here is given up after a few tries', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    for (let i = 0; i < REFUSED_TRIES; i += 1) { vi.advanceTimersByTime(10); t.last().refuse('Invalid session resumption handle'); expect(t.last().handle).toBe('h1'); }
    vi.advanceTimersByTime(10);
    t.last().up();
    expect(t.last().handle).toBeUndefined();
  });

  it('a device that joins hears that the line is down', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    vi.advanceTimersByTime(DOWN_NOTICE_MS);
    const late: boolean[] = [];
    t.call.onLineState((up) => late.push(up));
    expect(late).toEqual([false]);
  });

  it('a Mac that slept did not spend that time trying', () => {
    const t = harness();
    t.first.emit('close', 1006, Buffer.from(''));
    vi.setSystemTime(Date.now() + 10 * 60_000);
    vi.advanceTimersByTime(10);
    t.last().emit('close', 1006, Buffer.from(''));
    expect(t.ended).not.toHaveBeenCalled();
  });
});

describe('createLineHealth', () => {
  it('keeps only the last 30 s of speech, however often it is sent', () => {
    let at = 0;
    const h = createLineHealth<string>(() => at);
    h.audio('old');
    expect(h.nextAudio()).toBe('old');
    h.pong('0');
    at = KEPT_SPEECH_MS;
    h.audio('new');
    h.lost();
    expect([h.nextAudio(), h.nextAudio(), h.nextAudio()]).toEqual(['old', 'new', null]);
    at += 1;
    h.lost();
    expect([h.nextAudio(), h.nextAudio()]).toEqual(['new', null]);
  });

  it('and never more than KEPT_BYTES', () => {
    const h = createLineHealth<string>(() => 0);
    for (let i = 0; i < 100; i += 1) h.audio('x'.repeat(64 * 1024));
    let n = 0;
    while (h.nextAudio() !== null) n += 1;
    expect(n).toBeGreaterThan(20);
    expect(n * 64 * 1024).toBeLessThanOrEqual(KEPT_BYTES);
  });
});

describe('refusalOf', () => {
  it.each([
    ['BidiGenerateContent session is already connected to an existing client', 'attached'],
    ['BidiGenerateContent session not found or expired', 'gone'],
    ['internal', 'other'],
  ])('%s → %s', (reason, want) => expect(refusalOf(reason)).toBe(want));
});
