/**
 * Terminal output on its way to the devices watching it (Nov 2026).
 *
 * Three things changed from "base64 in JSON to every subscriber, whatever happens":
 *  - a device that says `caps=bin` gets the bytes as a binary frame (no base64, and it deflates better);
 *  - a device whose socket has megabytes queued stops being sent output until it has drained, then gets
 *    what it missed in one piece: the server's memory stays bounded, and the device jumps to now;
 *  - a device that reconnects says how far it got and is sent only the rest, not the whole scrollback.
 *
 * Pure: sockets are fakes, the ring is a function.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  createOutputStream, noteWritten, fanOutOutput, catchUpLaggards, subscribeToOutput, resetOutputStream,
  encodeTerminalFrame, LAG_HIGH_BYTES, LAG_LOW_BYTES, type OutputSubscriber,
} from '../server/ptyOutput.js';
import { decodeTerminalFrame } from '../src/lib/terminalFrame.js';

const ID = 'term-1794901196318-wdm4nk';

function socket(over: Partial<OutputSubscriber> & { binary?: boolean } = {}) {
  const sent: Array<string | Buffer> = [];
  const s = {
    readyState: 1,
    bufferedAmount: 0,
    _binaryTerminal: over.binary === true,
    send: vi.fn((data: string | Buffer) => { sent.push(data); }),
    ...over,
  } as OutputSubscriber & { send: ReturnType<typeof vi.fn> };
  /** The terminal bytes this socket was sent, in order, whatever the frame format. */
  const bytes = () => Buffer.concat(sent.map((m) => {
    if (typeof m !== 'string') return Buffer.from(decodeTerminalFrame(new Uint8Array(m).buffer)!.bytes);
    const msg = JSON.parse(m) as { type: string; data?: string };
    return msg.type === 'terminal_output' ? Buffer.from(msg.data!, 'base64') : Buffer.alloc(0);
  }));
  const json = () => sent.filter((m): m is string => typeof m === 'string').map((m) => JSON.parse(m) as Record<string, unknown>);
  return { s, sent, bytes, json };
}

/** A terminal: a ring that keeps the last `cap` bytes, a stream, and its subscribers. */
function terminal(cap = 1000) {
  let ring = Buffer.alloc(0);
  const stream = createOutputStream(0);
  const clients = new Set<OutputSubscriber>();
  const snapshot = () => ring;
  return {
    stream, clients, snapshot,
    write(text: string | Buffer) {
      const chunk = Buffer.isBuffer(text) ? text : Buffer.from(text);
      ring = Buffer.concat([ring, chunk]).subarray(-cap);
      noteWritten(stream, chunk.length);
      fanOutOutput(stream, clients, ID, chunk);
    },
    join(sock: OutputSubscriber, resume?: unknown) {
      clients.add(sock);
      return subscribeToOutput(stream, sock, ID, snapshot, resume);
    },
    clear() { ring = Buffer.alloc(0); resetOutputStream(stream, clients, 0); },
    catchUp() { return catchUpLaggards(stream, clients, ID, snapshot); },
  };
}

describe('frames', () => {
  it('round-trips a binary frame: the terminal id, then the bytes untouched', () => {
    const payload = Buffer.from([0, 27, 91, 255, 10, 13]);
    const frame = encodeTerminalFrame(ID, payload);
    expect(frame.length).toBe(2 + ID.length + payload.length);
    const back = decodeTerminalFrame(new Uint8Array(frame).buffer);
    expect(back?.terminalId).toBe(ID);
    expect(Buffer.from(back!.bytes)).toEqual(payload);
  });

  it('refuses a frame it does not understand', () => {
    expect(decodeTerminalFrame(new Uint8Array([9, 1, 65, 66]).buffer)).toBeNull(); // unknown kind
    expect(decodeTerminalFrame(new Uint8Array([1, 40, 65]).buffer)).toBeNull(); // id runs past the end
    expect(decodeTerminalFrame(new ArrayBuffer(0))).toBeNull();
  });
});

describe('fanning output out', () => {
  it('sends base64 JSON to a device that asked for nothing, and a binary frame to one that asked for it', () => {
    const t = terminal();
    const legacy = socket();
    const modern = socket({ binary: true });
    t.join(legacy.s);
    t.join(modern.s);
    legacy.sent.length = 0; modern.sent.length = 0;
    t.write('hello \x1b[31mworld\x1b[0m');
    expect(legacy.json()).toEqual([{ type: 'terminal_output', terminalId: ID, data: Buffer.from('hello \x1b[31mworld\x1b[0m').toString('base64') }]);
    expect(Buffer.isBuffer(modern.sent[0])).toBe(true);
    expect(modern.bytes().toString()).toBe('hello \x1b[31mworld\x1b[0m');
  });

  it('prunes a closed socket and carries on with the rest; a connecting one is left alone', () => {
    const t = terminal();
    const closed = socket({ readyState: 3 });
    const connecting = socket({ readyState: 0 });
    const open = socket();
    t.clients.add(closed.s); t.clients.add(connecting.s); t.join(open.s);
    open.sent.length = 0;
    t.write('x');
    expect(t.clients.has(closed.s)).toBe(false);
    expect(t.clients.has(connecting.s)).toBe(true);
    expect(open.bytes().toString()).toBe('x');
  });

  it('prunes a socket whose send throws, without starving the next one', () => {
    const t = terminal();
    const broken = socket();
    const fine = socket();
    t.join(broken.s); t.join(fine.s);
    broken.s.send = vi.fn(() => { throw new Error('closed under us'); });
    fine.sent.length = 0;
    t.write('y');
    expect(t.clients.has(broken.s)).toBe(false);
    expect(fine.bytes().toString()).toBe('y');
  });
});

describe('a slow device', () => {
  it('stops being sent output once megabytes are queued for it; the others go on', () => {
    const t = terminal(100_000);
    const slow = socket();
    const fast = socket();
    t.join(slow.s); t.join(fast.s);
    slow.sent.length = 0; fast.sent.length = 0;
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    t.write('a'.repeat(500));
    t.write('b'.repeat(500));
    expect(slow.sent).toHaveLength(0);
    expect(fast.bytes().length).toBe(1000);
  });

  it('is sent exactly what it missed once its queue has drained, and then follows live again', () => {
    const t = terminal(100_000);
    const slow = socket();
    t.join(slow.s);
    t.write('one ');
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    t.write('two ');
    t.write('three ');
    slow.s.bufferedAmount = LAG_LOW_BYTES + 1; // still draining: nothing yet
    expect(t.catchUp()).toBe(1);
    expect(slow.bytes().toString()).toBe('one ');
    slow.s.bufferedAmount = LAG_LOW_BYTES;
    expect(t.catchUp()).toBe(0);
    t.write('four');
    expect(slow.bytes().toString()).toBe('one two three four');
  });

  it('is sent the whole ring when what it missed no longer fits in it', () => {
    const t = terminal(10);
    const slow = socket();
    t.join(slow.s);
    t.write('0123');
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    t.write('456789ABCDEFGHIJ'); // 16 more bytes through a 10-byte ring
    slow.sent.length = 0;
    slow.s.bufferedAmount = 0;
    t.catchUp();
    expect(slow.json()[0]).toMatchObject({ type: 'terminal_ready', terminalId: ID, mode: 'full', offset: 10 });
    expect(slow.bytes().toString()).toBe('ABCDEFGHIJ');
  });

  // Review finding (Nov 2026): when the terminal closes there is no later. A device that was waiting to be
  // caught up must get what it missed first, or the last output (often the error that explains the exit)
  // never reaches it.
  it('is sent what it missed at once when told there is no later, however much is queued', () => {
    const t = terminal(100_000);
    const slow = socket();
    t.join(slow.s);
    slow.sent.length = 0;
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    t.write('the error that explains the exit');
    expect(catchUpLaggards(t.stream, t.clients, ID, t.snapshot)).toBe(1); // still queued: not yet
    expect(catchUpLaggards(t.stream, t.clients, ID, t.snapshot, { force: true })).toBe(0);
    expect(slow.bytes().toString()).toBe('the error that explains the exit');
  });

  it('is dropped from the waiting list when it leaves', () => {
    const t = terminal();
    const slow = socket();
    t.join(slow.s);
    slow.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    t.write('x');
    t.clients.delete(slow.s);
    expect(t.catchUp()).toBe(0);
  });
});

describe('subscribing', () => {
  it('replays the whole ring to a device with nothing, and says where the stream stands', () => {
    const t = terminal(8);
    t.write('0123456789'); // the ring keeps the last 8 of 10
    const fresh = socket();
    expect(t.join(fresh.s)).toBe('full');
    expect(fresh.json()[0]).toEqual({ type: 'terminal_ready', terminalId: ID, stream: t.stream.id, offset: 2, mode: 'full' });
    expect(fresh.bytes().toString()).toBe('23456789');
  });

  it('sends a reconnecting device only what it has not seen', () => {
    const t = terminal(100);
    t.write('seen-already|');
    const back = socket({ binary: true });
    t.write('missed');
    expect(t.join(back.s, { stream: t.stream.id, offset: 13 })).toBe('tail');
    expect(back.json()[0]).toEqual({ type: 'terminal_ready', terminalId: ID, stream: t.stream.id, offset: 13, mode: 'tail' });
    expect(back.bytes().toString()).toBe('missed');
    t.write('+live');
    expect(back.bytes().toString()).toBe('missed+live');
  });

  it('sends a device that missed nothing no bytes at all', () => {
    const t = terminal(100);
    t.write('all seen');
    const back = socket();
    expect(t.join(back.s, { stream: t.stream.id, offset: 8 })).toBe('tail');
    expect(back.bytes().length).toBe(0);
  });

  it.each([
    ['another stream (the terminal was cleared or restarted)', (t: ReturnType<typeof terminal>) => ({ stream: 'not-this-one', offset: 4 })],
    ['bytes the ring no longer holds', (t: ReturnType<typeof terminal>) => ({ stream: t.stream.id, offset: 1 })],
    ['bytes that were never written', (t: ReturnType<typeof terminal>) => ({ stream: t.stream.id, offset: 99 })],
    ['a malformed position', (t: ReturnType<typeof terminal>) => ({ stream: t.stream.id, offset: -3 })],
    ['a position that is not a number', (t: ReturnType<typeof terminal>) => ({ stream: t.stream.id, offset: '6' })],
    ['nothing usable', () => 'resume please'],
  ])('falls back to the whole ring for %s', (_what, resume) => {
    const t = terminal(8);
    t.write('0123456789');
    const back = socket();
    expect(t.join(back.s, resume(t))).toBe('full');
    expect(back.bytes().toString()).toBe('23456789');
  });

  // Security review (Nov 2026): every subscribe sent the whole ring at once, whatever was already queued.
  it('holds the replay back from a device with megabytes already queued, and sends it once that has drained', () => {
    const t = terminal(1000);
    t.write('scrollback');
    const busy = socket();
    busy.s.bufferedAmount = LAG_HIGH_BYTES + 1;
    expect(t.join(busy.s)).toBe('deferred');
    expect(busy.json().map((m) => m.type)).toEqual([]);
    expect(busy.bytes().length).toBe(0);
    t.write(' and more');
    busy.s.bufferedAmount = 0;
    expect(t.catchUp()).toBe(0);
    expect(busy.json()[0]).toMatchObject({ type: 'terminal_ready', mode: 'full' });
    expect(busy.bytes().toString()).toBe('scrollback and more');
  });

  it('starts a new stream when the history is rewritten: an old position gets the whole ring', () => {
    const t = terminal(100);
    t.write('before the clear');
    const old = t.stream.id;
    t.clear();
    expect(t.stream.id).not.toBe(old);
    t.write('after');
    const back = socket();
    expect(t.join(back.s, { stream: old, offset: 5 })).toBe('full');
    expect(back.bytes().toString()).toBe('after');
  });
});
