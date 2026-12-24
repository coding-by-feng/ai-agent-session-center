// voiceAudio.release.test.ts — `releaseMicWhenPaused` (Dec 24 2026, desktop only): a paused desktop call lets go of
// its microphone and capture graph and suspends its player, so ten paused calls are not ten open mics. The phone never
// passes it: its background-audio session relies on the mic staying open, and its behaviour is pinned here too.
import { describe, it, expect, vi } from 'vitest';
import { createCallAudio, type AudioEnv, type MediaStreamLike } from './voiceAudio.js';
import type { CallSocket } from './native.js';

function fakeEnv() {
  const streams: { track: { enabled: boolean; stop: ReturnType<typeof vi.fn> } }[] = [];
  const captures: { stop: ReturnType<typeof vi.fn>; onChunk: (b64: string) => void }[] = [];
  const player = { play: vi.fn(), clear: vi.fn(), setSilent: vi.fn(), stop: vi.fn(), suspend: vi.fn() };
  const sent: unknown[] = [];
  let opened: (() => void) | null = null;
  let micDenied = false;
  const env: AudioEnv = {
    getMicrophone: vi.fn(async (): Promise<MediaStreamLike> => {
      if (micDenied) throw new Error('denied');
      const track = { enabled: true, stop: vi.fn() };
      streams.push({ track });
      return { getAudioTracks: () => [track], getTracks: () => [track] };
    }),
    capture: (_s, onChunk) => {
      const c = { stop: vi.fn(), onChunk };
      captures.push(c);
      return c;
    },
    createPlayer: () => player,
    openSocket: (): CallSocket => ({
      send: (text) => { sent.push(JSON.parse(text)); },
      close: vi.fn(),
      onOpen: (l) => { opened = l; },
      onMessage: () => {},
      onClose: () => {},
    }),
  };
  return { env, streams, captures, player, sent, open: () => opened?.(), denyMic: () => { micDenied = true; } };
}

async function live(t: ReturnType<typeof fakeEnv>, releaseMicWhenPaused?: boolean) {
  const line = createCallAudio(t.env, releaseMicWhenPaused === undefined ? undefined : { releaseMicWhenPaused });
  await line.open();
  const c = line.connect('ws://mac/api/voice/call/c/audio?ticket=k', null);
  t.open();
  await c;
  return line;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('releaseMicWhenPaused (desktop)', () => {
  it('pause stops the capture and the mic tracks and suspends the player; resume reopens them', async () => {
    const t = fakeEnv();
    const line = await live(t, true);
    line.setPaused(true);
    expect(t.captures[0].stop).toHaveBeenCalled();
    expect(t.streams[0].track.stop).toHaveBeenCalled();
    expect(t.player.suspend).toHaveBeenLastCalledWith(true);
    expect(t.player.setSilent).toHaveBeenLastCalledWith(true);
    line.setPaused(false);
    await flush();
    expect(t.env.getMicrophone).toHaveBeenCalledTimes(2);
    expect(t.captures).toHaveLength(2);
    expect(t.player.suspend).toHaveBeenLastCalledWith(false);
    expect(t.player.setSilent).toHaveBeenLastCalledWith(false);
    // The new mic is what is sent.
    t.captures[1].onChunk('BBBB');
    expect(t.sent).toContainEqual({ t: 'a', d: 'BBBB' });
  });

  it('resume keeps Mute as it was', async () => {
    const t = fakeEnv();
    const line = await live(t, true);
    line.setMuted(true);
    line.setPaused(true);
    line.setPaused(false);
    await flush();
    expect(t.streams[1].track.enabled).toBe(false);
    t.captures[1].onChunk('CCCC');
    expect(t.sent).not.toContainEqual({ t: 'a', d: 'CCCC' });
  });

  it('paused again before the mic came back: the new mic is let go at once', async () => {
    const t = fakeEnv();
    const line = await live(t, true);
    line.setPaused(true);
    line.setPaused(false);
    line.setPaused(true);
    await flush();
    expect(t.streams[1].track.stop).toHaveBeenCalled();
    expect(t.captures).toHaveLength(1);
  });

  it('hung up while paused: nothing is reopened', async () => {
    const t = fakeEnv();
    const line = await live(t, true);
    line.setPaused(true);
    line.close();
    line.setPaused(false);
    await flush();
    expect(t.env.getMicrophone).toHaveBeenCalledTimes(1);
  });

  it('the mic refused on resume: the line reports itself dropped', async () => {
    const t = fakeEnv();
    const line = await live(t, true);
    const dropped = vi.fn();
    line.onDropped(dropped);
    line.setPaused(true);
    t.denyMic();
    line.setPaused(false);
    await flush();
    expect(dropped).toHaveBeenCalledTimes(1);
  });
});

describe('without it (the phone)', () => {
  it('pause keeps the mic and capture open, only disabled and silent', async () => {
    const t = fakeEnv();
    const line = await live(t);
    line.setPaused(true);
    expect(t.captures[0].stop).not.toHaveBeenCalled();
    expect(t.streams[0].track.stop).not.toHaveBeenCalled();
    expect(t.streams[0].track.enabled).toBe(false);
    expect(t.player.suspend).not.toHaveBeenCalled();
    line.setPaused(false);
    await flush();
    expect(t.env.getMicrophone).toHaveBeenCalledTimes(1);
    expect(t.streams[0].track.enabled).toBe(true);
  });
});
