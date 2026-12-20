// voiceAudio.test.ts — the call's audio line (Dec 20 2026, Gemini through the Mac). The mic, player and socket are fakes.
import { describe, it, expect, vi } from 'vitest';
import {
  audioSocketUrl, base64ToBytes, bytesToBase64, CallAudioError, createCallAudio, createDownsampler, floatToPcm16, pcm16ToFloat,
  type AudioEnv,
} from './voiceAudio.js';
import type { CallSocket } from './native.js';

function fakeEnv(opts: { micRefused?: boolean; openFails?: boolean } = {}) {
  const track = { enabled: true, stop: vi.fn() };
  let chunk: ((b64: string) => void) | null = null;
  const capture = { stop: vi.fn() };
  const player = { play: vi.fn(), clear: vi.fn(), setSilent: vi.fn(), stop: vi.fn() };
  const sock = {
    url: null as string | null, pin: undefined as string | null | undefined, sent: [] as unknown[], close: vi.fn(),
    open: null as (() => void) | null, message: null as ((t: string) => void) | null, closed: null as ((c: number) => void) | null,
  };
  let releaseMic: (() => void) | null = null;
  const env: AudioEnv = {
    getMicrophone: vi.fn(async () => {
      if (opts.micRefused) throw new Error('denied');
      return { getAudioTracks: () => [track], getTracks: () => [track] };
    }),
    capture: (_s, onChunk) => { chunk = onChunk; return capture; },
    createPlayer: () => player,
    openSocket: (url, pin): CallSocket => {
      if (opts.openFails) throw new Error('no bridge');
      sock.url = url;
      sock.pin = pin;
      return {
        send: (text) => { sock.sent.push(JSON.parse(text)); },
        close: sock.close,
        onOpen: (l) => { sock.open = l; },
        onMessage: (l) => { sock.message = l; },
        onClose: (l) => { sock.closed = l; },
      };
    },
  };
  return {
    env, track, capture, player, sock, releaseMic,
    speak: (b64: string) => chunk?.(b64),
    frame: (f: unknown) => sock.message?.(JSON.stringify(f)),
  };
}

async function liveLine(t: ReturnType<typeof fakeEnv>) {
  const line = createCallAudio(t.env);
  await line.open();
  const connected = line.connect('ws://mac/api/voice/call/c/audio?ticket=k', null);
  t.sock.open?.();
  await connected;
  return line;
}

describe('createCallAudio', () => {
  it('sends the mic as audio frames only once the socket is open', async () => {
    const t = fakeEnv();
    const line = createCallAudio(t.env);
    await line.open();
    t.speak('AAAA');
    expect(t.sock.sent).toEqual([]);
    const connected = line.connect('ws://mac/x', 'pin1');
    t.sock.open?.();
    await connected;
    expect(t.sock).toMatchObject({ url: 'ws://mac/x', pin: 'pin1' });
    t.speak('BBBB');
    expect(t.sock.sent).toEqual([{ t: 'a', d: 'BBBB' }]);
  });

  it('plays AASC’s voice, drops it when interrupted, and passes transcript and close frames on', async () => {
    const t = fakeEnv();
    const line = await liveLine(t);
    const events: unknown[] = [];
    line.onEvent((e) => events.push(e));
    t.frame({ t: 'a', d: 'CCCC' });
    expect(t.player.play).toHaveBeenCalledWith('CCCC');
    t.frame({ t: 'int' });
    expect(t.player.clear).toHaveBeenCalled();
    t.frame({ t: 'tr', role: 'aasc', delta: 'Hi' });
    t.frame({ t: 'k' });
    t.sock.message?.('not json');
    expect(events).toEqual([{ t: 'tr', role: 'aasc', delta: 'Hi' }, { t: 'k' }]);
  });

  it('Mute stops sending and turns the track off; Pause also silences the voice, and Resume restores Mute', async () => {
    const t = fakeEnv();
    const line = await liveLine(t);
    line.setMuted(true);
    t.speak('AAAA');
    expect(t.sock.sent).toEqual([]);
    expect(t.track.enabled).toBe(false);
    line.setMuted(false);
    line.setPaused(true);
    t.speak('AAAA');
    expect(t.sock.sent).toEqual([]);
    expect(t.player.setSilent).toHaveBeenLastCalledWith(true);
    line.setMuted(true);
    line.setPaused(false);
    expect(t.track.enabled).toBe(false);
    expect(t.player.setSilent).toHaveBeenLastCalledWith(false);
  });

  it('close tells the Mac, then lets go of the mic, player and socket, once', async () => {
    const t = fakeEnv();
    const line = await liveLine(t);
    line.close();
    line.close();
    expect(t.sock.sent).toEqual([{ t: 'end' }]);
    expect(t.track.stop).toHaveBeenCalledTimes(1);
    expect(t.capture.stop).toHaveBeenCalledTimes(1);
    expect(t.player.stop).toHaveBeenCalledTimes(1);
    expect(t.sock.close).toHaveBeenCalledTimes(1);
  });

  it('reports a drop once when the socket closes under a live call, but not after the Mac said it ended', async () => {
    const t = fakeEnv();
    const line = await liveLine(t);
    const dropped = vi.fn();
    line.onDropped(dropped);
    t.sock.closed?.(1006);
    t.sock.closed?.(1006);
    expect(dropped).toHaveBeenCalledTimes(1);

    const u = fakeEnv();
    const ended = await liveLine(u);
    const drop2 = vi.fn();
    ended.onDropped(drop2);
    u.frame({ t: 'closed', reason: 'expired' });
    u.sock.closed?.(1000);
    expect(drop2).not.toHaveBeenCalled();
  });

  it('a hang-up does not count as a drop', async () => {
    const t = fakeEnv();
    const line = await liveLine(t);
    const dropped = vi.fn();
    line.onDropped(dropped);
    line.close();
    t.sock.closed?.(1000);
    expect(dropped).not.toHaveBeenCalled();
  });

  it('tells a refused microphone apart from a socket that never opened', async () => {
    await expect(createCallAudio(fakeEnv({ micRefused: true }).env).open()).rejects.toMatchObject({ code: 'microphone' });
    const t = fakeEnv();
    const line = createCallAudio(t.env);
    await line.open();
    const connected = line.connect('ws://mac/x', null);
    t.sock.closed?.(4001);
    await expect(connected).rejects.toBeInstanceOf(CallAudioError);
    await expect(createCallAudio(fakeEnv({ openFails: true }).env).connect('ws://mac/x', null)).rejects.toMatchObject({ code: 'setup' });
  });

  it('lets go of a microphone granted after the call was already hung up', async () => {
    const t = fakeEnv();
    const line = createCallAudio(t.env);
    const opening = line.open();
    line.close();
    await expect(opening).rejects.toMatchObject({ code: 'setup' });
    expect(t.track.stop).toHaveBeenCalled();
  });
});

describe('PCM helpers', () => {
  it('round-trips base64', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });

  it('turns floats into little-endian 16-bit PCM, clamped, and back', () => {
    const pcm = floatToPcm16(new Float32Array([0, 1, -1, 2, -2]));
    const view = new DataView(pcm.buffer);
    expect([0, 1, 2, 3, 4].map((i) => view.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767, -32768]);
    const back = pcm16ToFloat(pcm);
    expect(back[1]).toBeCloseTo(1, 3);
    expect(back[2]).toBe(-1);
    expect(pcm16ToFloat(new Uint8Array([1, 0, 9])).length).toBe(1);
  });

  it('downsamples 48 kHz to 16 kHz by averaging, carrying the remainder between chunks', () => {
    const down = createDownsampler(48_000);
    expect(Array.from(down(new Float32Array([0.3, 0.3, 0.3, 0.6, 0.6])))).toEqual([expect.closeTo(0.3, 5)]);
    // The two left over (0.6, 0.6) join the next chunk's first sample.
    expect(Array.from(down(new Float32Array([0.6, 0, 0, 0])))).toEqual([expect.closeTo(0.6, 5), 0]);
    expect(Array.from(createDownsampler(16_000)(new Float32Array([0.5])))).toEqual([0.5]);
  });
});

describe('audioSocketUrl', () => {
  it('turns the call line’s origin into ws or wss with the ticket escaped', () => {
    expect(audioSocketUrl('http://100.64.0.2:3334', '/api/voice/call/c1/audio', 'a/b+c')).toBe('ws://100.64.0.2:3334/api/voice/call/c1/audio?ticket=a%2Fb%2Bc');
    expect(audioSocketUrl('https://192.168.1.5:3443', '/api/voice/call/c1/audio', 't')).toBe('wss://192.168.1.5:3443/api/voice/call/c1/audio?ticket=t');
  });

  it('refuses anything but a call audio path on an http(s) origin', () => {
    expect(audioSocketUrl('', '/api/voice/call/c1/audio', 't')).toBeNull();
    expect(audioSocketUrl('file:///x', '/api/voice/call/c1/audio', 't')).toBeNull();
    expect(audioSocketUrl('http://mac', '//evil.example/api/voice/call/c1/audio', 't')).toBeNull();
    expect(audioSocketUrl('http://mac', '/api/voice/call/../../x/audio', 't')).toBeNull();
  });
});
