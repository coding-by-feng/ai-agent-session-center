import { describe, expect, it, vi } from 'vitest';
import { ABNORMAL_CLOSE, makeOpenAudioSocket, makeOpenCallSocket, type CallSocketPlugin } from './callSocketAdapter.js';

type Listener = (data: Record<string, unknown>) => void;

function fakePlugin(opts: { openResult?: () => Promise<{ id: string }> } = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const sent: Array<{ id: string; text: string }> = [];
  const closed: string[] = [];
  let resolveOpen: ((v: { id: string }) => void) | null = null;
  let rejectOpen: ((e: Error) => void) | null = null;
  const plugin = {
    open: vi.fn((_o: { url: string; pin?: string }) =>
      opts.openResult
        ? opts.openResult()
        : new Promise<{ id: string }>((res, rej) => {
            resolveOpen = res;
            rejectOpen = rej;
          }),
    ),
    send: vi.fn(async (o: { id: string; text: string }) => { sent.push(o); }),
    close: vi.fn(async (o: { id: string }) => { closed.push(o.id); }),
    setAudio: vi.fn(async (_o: { id: string; mic: boolean; voice: boolean }) => undefined),
    addListener: vi.fn(async (event: string, l: Listener) => {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(l);
      listeners.set(event, set);
      return { remove: async () => { set.delete(l); } };
    }),
  };
  const emit = (event: string, data: Record<string, unknown>) => {
    for (const l of [...(listeners.get(event) ?? [])]) l(data);
  };
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return {
    plugin: plugin as unknown as CallSocketPlugin & typeof plugin,
    emit,
    sent,
    closed,
    count,
    resolve: (id: string) => resolveOpen?.({ id }),
    reject: () => rejectOpen?.(new Error('refused')),
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe('makeOpenCallSocket', () => {
  it('passes the pin only when given', async () => {
    const f = fakePlugin();
    makeOpenCallSocket(f.plugin)('wss://192.168.1.2:3334/x', 'a'.repeat(64));
    makeOpenCallSocket(f.plugin)('ws://192.168.1.2:3333/x', null);
    await flush();
    expect(f.plugin.open).toHaveBeenNthCalledWith(1, { url: 'wss://192.168.1.2:3334/x', pin: 'a'.repeat(64) });
    expect(f.plugin.open).toHaveBeenNthCalledWith(2, { url: 'ws://192.168.1.2:3333/x' });
  });

  it('queues sends until open, then sends in order', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const opened = vi.fn();
    s.onOpen(opened);
    s.send('a');
    s.send('b');
    await flush();
    f.resolve('s1');
    await flush();
    expect(f.sent).toEqual([]);
    f.emit('open', { id: 's1' });
    expect(opened).toHaveBeenCalledTimes(1);
    s.send('c');
    await flush();
    expect(f.sent).toEqual([{ id: 's1', text: 'a' }, { id: 's1', text: 'b' }, { id: 's1', text: 'c' }]);
  });

  it("keeps only its own socket's events", async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const got = vi.fn();
    const closed = vi.fn();
    s.onMessage(got);
    s.onClose(closed);
    await flush();
    f.resolve('mine');
    await flush();
    f.emit('open', { id: 'mine' });
    f.emit('message', { id: 'other', text: 'no' });
    f.emit('message', { id: 'mine', text: 'yes' });
    f.emit('close', { id: 'other', code: 1000 });
    expect(got.mock.calls).toEqual([['yes']]);
    expect(closed).not.toHaveBeenCalled();
  });

  it('replays events that arrived before open() answered', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const opened = vi.fn();
    const got = vi.fn();
    s.onOpen(opened);
    s.onMessage(got);
    s.send('q');
    await flush();
    f.emit('open', { id: 'early' });
    f.emit('message', { id: 'early', text: 'hi' });
    f.emit('open', { id: 'someone-else' });
    f.resolve('early');
    await flush();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(got.mock.calls).toEqual([['hi']]);
    expect(f.sent).toEqual([{ id: 'early', text: 'q' }]);
  });

  it('tells close once, drops later sends and removes its listeners', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const closed = vi.fn();
    s.onClose(closed);
    await flush();
    f.resolve('s');
    await flush();
    f.emit('open', { id: 's' });
    f.emit('close', { id: 's', code: 1000 });
    f.emit('close', { id: 's', code: 1006 });
    s.send('late');
    await flush();
    expect(closed.mock.calls).toEqual([[1000]]);
    expect(f.sent).toEqual([]);
    expect(f.count()).toBe(0);
  });

  it('a failed open is a 1006 close', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ftp://h/', null);
    const closed = vi.fn();
    s.onClose(closed);
    await flush();
    f.reject();
    await flush();
    expect(closed.mock.calls).toEqual([[ABNORMAL_CLOSE]]);
    expect(f.count()).toBe(0);
  });

  it('close() before open() answered closes once the id arrives', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const closed = vi.fn();
    s.onClose(closed);
    await flush();
    s.send('dropped');
    s.close();
    s.close();
    f.resolve('late-id');
    await flush();
    expect(f.closed).toEqual(['late-id']);
    f.emit('open', { id: 'late-id' });
    f.emit('close', { id: 'late-id', code: 1000 });
    await flush();
    expect(f.sent).toEqual([]);
    expect(closed.mock.calls).toEqual([[1000]]);
  });

  it('close() while still listening never opens', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const closed = vi.fn();
    s.onClose(closed);
    s.close();
    await flush();
    expect(f.plugin.open).not.toHaveBeenCalled();
    expect(closed.mock.calls).toEqual([[ABNORMAL_CLOSE]]);
  });

  it('close() after open sends the native close and waits for its event', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const closed = vi.fn();
    s.onClose(closed);
    await flush();
    f.resolve('s');
    await flush();
    f.emit('open', { id: 's' });
    s.close();
    await flush();
    expect(f.closed).toEqual(['s']);
    expect(closed).not.toHaveBeenCalled();
    f.emit('close', { id: 's', code: 1000 });
    expect(closed.mock.calls).toEqual([[1000]]);
  });

  it('a close without a code is 1006', async () => {
    const f = fakePlugin();
    const s = makeOpenCallSocket(f.plugin)('ws://h:1/', null);
    const closed = vi.fn();
    s.onClose(closed);
    await flush();
    f.resolve('s');
    await flush();
    f.emit('close', { id: 's' });
    expect(closed.mock.calls).toEqual([[ABNORMAL_CLOSE]]);
  });
});

// Dec 27 2026: on iOS the app plays and records the call itself; the socket says which way sound may go.
describe('makeOpenAudioSocket', () => {
  it('asks for a socket that carries the sound, and sends the latest setting once it has an id', async () => {
    const f = fakePlugin();
    const s = makeOpenAudioSocket(f.plugin)('ws://192.168.1.2:3334/x', null);
    s.setAudio({ mic: true, voice: true });
    s.setAudio({ mic: false, voice: true });
    await flush();
    expect(f.plugin.open).toHaveBeenCalledWith({ url: 'ws://192.168.1.2:3334/x', audio: true });
    expect(f.plugin.setAudio).not.toHaveBeenCalled();
    f.resolve('s');
    await flush();
    expect(f.plugin.setAudio.mock.calls).toEqual([[{ id: 's', mic: false, voice: true }]]);
    s.setAudio({ mic: true, voice: true });
    expect(f.plugin.setAudio).toHaveBeenLastCalledWith({ id: 's', mic: true, voice: true });
    f.emit('close', { id: 's', code: 1000 });
    s.setAudio({ mic: false, voice: false });
    expect(f.plugin.setAudio).toHaveBeenCalledTimes(2);
  });
});
