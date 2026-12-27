// nativeCallAudio.test.ts — a call whose sound runs in the app itself (Dec 27 2026, iPhone and iPad).
import { describe, expect, it, vi } from 'vitest';
import { shareNativeAudio } from './nativeCallAudio.js';
import type { NativeAudioSocket, NativeCallAudio } from './native.js';

class FakeSocket implements NativeAudioSocket {
  sent: unknown[] = [];
  audio: Array<{ mic: boolean; voice: boolean }> = [];
  closed = false;
  opened: () => void = () => undefined;
  message: (text: string) => void = () => undefined;
  gone: (code: number) => void = () => undefined;
  send(text: string): void { this.sent.push(JSON.parse(text)); }
  setAudio(on: { mic: boolean; voice: boolean }): void { this.audio.push(on); }
  close(): void { this.closed = true; }
  onOpen(l: () => void): void { this.opened = l; }
  onMessage(l: (text: string) => void): void { this.message = l; }
  onClose(l: (code: number) => void): void { this.gone = l; }
}

function setup(open: () => Promise<'on' | 'denied' | 'failed'> = async () => 'on') {
  const sockets: FakeSocket[] = [];
  const native = {
    open: vi.fn(open),
    retry: vi.fn(async () => true),
    close: vi.fn(),
    openSocket: vi.fn(() => { const s = new FakeSocket(); sockets.push(s); return s; }),
    onMicrophone: vi.fn(),
  } satisfies NativeCallAudio;
  return { native, sockets, shared: shareNativeAudio(native) };
}

async function live(t: ReturnType<typeof setup>) {
  const line = t.shared.line();
  await line.open();
  const up = line.connect('ws://mac/x', null);
  const socket = t.sockets.at(-1) as FakeSocket;
  socket.opened();
  await up;
  return { line, socket };
}

describe('shareNativeAudio', () => {
  it('opens the phone\'s microphone, then a socket that carries the sound both ways', async () => {
    const t = setup();
    const { socket } = await live(t);
    expect(t.native.open).toHaveBeenCalledTimes(1);
    expect(t.native.openSocket).toHaveBeenCalledWith('ws://mac/x', null);
    expect(socket.audio).toEqual([{ mic: true, voice: true }]);
  });

  it('says whether the microphone was refused or could not start', async () => {
    await expect(setup(async () => 'denied').shared.line().open()).rejects.toMatchObject({ code: 'microphone' });
    await expect(setup(async () => 'failed').shared.line().open()).rejects.toMatchObject({ code: 'setup' });
    await expect(setup(async () => { throw new Error('bridge'); }).shared.line().open()).rejects.toMatchObject({ code: 'setup' });
  });

  it('Mute stops the mic only; Pause stops both, and Resume puts Mute back', async () => {
    const { line, socket } = await live(setup());
    line.setMuted(true);
    line.setPaused(true);
    line.setMuted(true);
    line.setPaused(false);
    line.setMuted(false);
    expect(socket.audio.slice(1)).toEqual([
      { mic: false, voice: true }, { mic: false, voice: false }, { mic: false, voice: false }, { mic: false, voice: true }, { mic: true, voice: true },
    ]);
  });

  it('a call paused before its socket opens starts silent', async () => {
    const t = setup();
    const line = t.shared.line();
    await line.open();
    line.setPaused(true);
    void line.connect('ws://mac/x', null).catch(() => undefined);
    expect(t.sockets[0].audio).toEqual([{ mic: false, voice: false }]);
  });

  it('passes the transcript on, and tells an end from a drop', async () => {
    const a = await live(setup());
    const events: unknown[] = [];
    const drops = vi.fn();
    a.line.onEvent((e) => events.push(e));
    a.line.onDropped(drops);
    a.socket.message('{"t":"tr","role":"you","delta":"hi"}');
    a.socket.message('not json');
    a.socket.message('{"t":"closed","reason":"expired"}');
    a.socket.gone(1000);
    expect(events).toEqual([{ t: 'tr', role: 'you', delta: 'hi' }, { t: 'closed', reason: 'expired' }]);
    expect(drops).not.toHaveBeenCalled();

    const b = await live(setup());
    b.line.onDropped(drops);
    b.socket.gone(1006);
    b.socket.gone(1006);
    expect(drops).toHaveBeenCalledTimes(1);
  });

  it('a socket that never opens fails the call', async () => {
    const t = setup();
    const line = t.shared.line();
    await line.open();
    const up = line.connect('ws://mac/x', null);
    t.sockets[0].gone(1006);
    await expect(up).rejects.toMatchObject({ code: 'setup' });
  });

  it('hanging up tells the Mac, closes the socket once and reports no drop', async () => {
    const { line, socket } = await live(setup());
    const drops = vi.fn();
    line.onDropped(drops);
    line.close();
    line.close();
    socket.gone(1000);
    expect(socket.sent).toEqual([{ t: 'end' }]);
    expect(socket.closed).toBe(true);
    expect(drops).not.toHaveBeenCalled();
  });

  it('hung up while iOS was still asking for the microphone: it is let go again', async () => {
    let answer: (v: 'on') => void = () => undefined;
    const t = setup(() => new Promise((r) => { answer = r; }));
    const line = t.shared.line();
    const opening = line.open();
    line.close();
    t.shared.release();
    answer('on');
    await expect(opening).rejects.toMatchObject({ code: 'setup' });
    expect(t.native.close).toHaveBeenCalledTimes(2);
  });

  it('a hung-up call never takes the microphone from the next one', async () => {
    const answers: Array<(v: 'on') => void> = [];
    const t = setup(() => new Promise((r) => { answers.push(r); }));
    const first = t.shared.line();
    const one = first.open();
    first.close();
    t.shared.release();
    const two = t.shared.line().open();
    for (const a of answers) a('on');
    await expect(one).rejects.toMatchObject({ code: 'setup' });
    await two;
    expect(t.native.close).toHaveBeenCalledTimes(1);
  });
});
