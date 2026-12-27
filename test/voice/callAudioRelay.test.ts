import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { audioPathCall, relayCallAudio, SEND_BUFFER_MAX, DEVICE_PING_MS, DEVICE_SILENT_MS, type DeviceSocketLike, type RelayedCall } from '../../server/voice/callAudioRelay.js';
import type { GeminiCall } from '../../server/voice/geminiLive.js';
import type { LiveEvent } from '../../server/voice/liveApi.js';

class FakeDevice extends EventEmitter implements DeviceSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | null = null;
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(code = 1000): void { this.closedWith = code; this.readyState = 3; }
  pings = 0;
  terminated = false;
  ping(): void { this.pings += 1; }
  terminate(): void { this.terminated = true; }
  frame(f: unknown): void { this.emit('message', Buffer.from(JSON.stringify(f))); }
}

function fakeLine() {
  const audio = new Set<(b: string) => void>();
  const ints = new Set<() => void>();
  const events = new Set<(e: LiveEvent) => void>();
  const states = new Set<(up: boolean) => void>();
  const line = {
    sendAudio: vi.fn(),
    onAudio: (l: (b: string) => void) => { audio.add(l); return () => audio.delete(l); },
    onInterrupted: (l: () => void) => { ints.add(l); return () => ints.delete(l); },
    onLineState: (l: (up: boolean) => void) => { states.add(l); return () => states.delete(l); },
    onEvent: (l: (e: LiveEvent) => void) => { events.add(l); return () => events.delete(l); },
  } as unknown as GeminiCall & { sendAudio: ReturnType<typeof vi.fn> };
  return {
    line,
    speak: (b: string) => { for (const l of [...audio]) l(b); },
    interrupt: () => { for (const l of [...ints]) l(); },
    emit: (e: LiveEvent) => { for (const l of [...events]) l(e); },
    lineState: (up: boolean) => { for (const l of [...states]) l(up); },
    listeners: () => audio.size + ints.size + events.size + states.size,
  };
}

function fakeCall() {
  const ended = new Set<(r: string) => void>();
  const call: RelayedCall & { end: ReturnType<typeof vi.fn>; fire: (r: string) => void } = {
    end: vi.fn(),
    onEnded: (l) => { ended.add(l); return () => ended.delete(l); },
    fire: (r) => { for (const l of [...ended]) l(r); },
  };
  return call;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('audioPathCall', () => {
  it('reads the call id and ticket from a call audio path only', () => {
    expect(audioPathCall('/api/voice/call/call_abc-1/audio?ticket=t1')).toEqual({ callId: 'call_abc-1', ticket: 't1' });
    expect(audioPathCall('/api/voice/call/call_abc/audio')).toEqual({ callId: 'call_abc', ticket: '' });
    expect(audioPathCall('/api/voice/call/../x/audio')).toBeNull();
    expect(audioPathCall('/api/voice/call/a/progress')).toBeNull();
    expect(audioPathCall('/')).toBeNull();
    expect(audioPathCall(undefined)).toBeNull();
  });
});

describe('relayCallAudio', () => {
  it('tells the device when the line to Google goes down and comes back (Dec 27 2026)', () => {
    const dev = new FakeDevice();
    const g = fakeLine();
    relayCallAudio(dev, g.line, fakeCall());
    g.lineState(false);
    g.lineState(true);
    expect(dev.sent).toEqual([{ t: 'line', up: false }, { t: 'line', up: true }]);
  });

  // Dec 20 2026 (review): the device can be gone before the relay listens (a slow hosted check): its 'close' already fired.
  it('ends the call at once when the device socket is already closed', () => {
    const dev = new FakeDevice();
    dev.readyState = 3;
    const call = fakeCall();
    const g = fakeLine();
    relayCallAudio(dev, g.line, call);
    expect(call.end).toHaveBeenCalled();
    expect(g.listeners()).toBe(0);
  });

  it('passes valid base64 audio from the device to Gemini and drops anything else', () => {
    const dev = new FakeDevice();
    const g = fakeLine();
    relayCallAudio(dev, g.line, fakeCall());
    dev.frame({ t: 'a', d: 'AAAA' });
    dev.frame({ t: 'a', d: 'not base64!' });
    dev.frame({ t: 'a', d: 'A'.repeat(70_000) });
    dev.frame({ t: 'x', d: 'BBBB' });
    dev.emit('message', Buffer.from('garbage'));
    expect(g.line.sendAudio.mock.calls).toEqual([['AAAA']]);
  });

  it('sends Gemini\'s audio, transcripts and interruptions to the device', () => {
    const dev = new FakeDevice();
    const g = fakeLine();
    relayCallAudio(dev, g.line, fakeCall());
    g.speak('CCCC');
    g.emit({ type: 'session.input_transcript.delta', delta: 'hi' });
    g.emit({ type: 'session.output_transcript.delta', delta: 'Hello.' });
    g.emit({ type: 'session.delegation.created', delegation: { id: 'x' } });
    g.interrupt();
    expect(dev.sent).toEqual([
      { t: 'a', d: 'CCCC' },
      { t: 'tr', role: 'you', delta: 'hi' },
      { t: 'tr', role: 'aasc', delta: 'Hello.' },
      { t: 'int' },
    ]);
  });

  it('drops audio for a device that is too far behind, but keeps the transcript', () => {
    const dev = new FakeDevice();
    const g = fakeLine();
    relayCallAudio(dev, g.line, fakeCall());
    dev.bufferedAmount = SEND_BUFFER_MAX + 1;
    g.speak('DDDD');
    g.emit({ type: 'session.output_transcript.delta', delta: 'x' });
    expect(dev.sent).toEqual([{ t: 'tr', role: 'aasc', delta: 'x' }]);
  });

  it('ends the call when the device hangs up or its socket closes', () => {
    const dev = new FakeDevice();
    const call = fakeCall();
    relayCallAudio(dev, fakeLine().line, call);
    dev.frame({ t: 'end' });
    expect(call.end).toHaveBeenCalledTimes(1);
    const dev2 = new FakeDevice();
    const call2 = fakeCall();
    const g2 = fakeLine();
    relayCallAudio(dev2, g2.line, call2);
    dev2.emit('close');
    expect(call2.end).toHaveBeenCalledTimes(1);
    expect(g2.listeners()).toBe(0);
  });

  it('tells the device the call ended, closes its socket and stops listening', () => {
    const dev = new FakeDevice();
    const call = fakeCall();
    const g = fakeLine();
    relayCallAudio(dev, g.line, call);
    call.fire('idle');
    expect(dev.sent).toEqual([{ t: 'closed', reason: 'idle' }]);
    expect(dev.closedWith).toBe(1000);
    expect(g.listeners()).toBe(0);
  });

  it('keeps a quiet device socket alive with a keepalive frame', () => {
    const dev = new FakeDevice();
    relayCallAudio(dev, fakeLine().line, fakeCall(), 1_000);
    vi.advanceTimersByTime(1_000);
    expect(dev.sent).toEqual([{ t: 'k' }]);
  });
});

describe('a device that vanished (Dec 24 2026)', () => {
  it('ends the call once nothing has come back for a while', () => {
    const device = new FakeDevice();
    const call = fakeCall();
    relayCallAudio(device, fakeLine().line, call);
    vi.advanceTimersByTime(DEVICE_SILENT_MS - 1_000);
    expect(device.pings).toBeGreaterThan(0);
    expect(call.end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DEVICE_PING_MS + 1_000);
    expect(call.end).toHaveBeenCalledTimes(1);
    expect(device.terminated).toBe(true);
  });

  it('is not fooled by a Mac that slept: time without a ping does not count', () => {
    const device = new FakeDevice();
    const call = fakeCall();
    relayCallAudio(device, fakeLine().line, call);
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    vi.advanceTimersByTime(DEVICE_PING_MS);
    expect(call.end).not.toHaveBeenCalled();
  });

  it('keeps a quiet, paused call whose device answers the pings', () => {
    const device = new FakeDevice();
    const call = fakeCall();
    relayCallAudio(device, fakeLine().line, call);
    for (let i = 0; i < 20; i += 1) {
      vi.advanceTimersByTime(DEVICE_PING_MS);
      device.emit('pong');
    }
    expect(call.end).not.toHaveBeenCalled();
  });
});
