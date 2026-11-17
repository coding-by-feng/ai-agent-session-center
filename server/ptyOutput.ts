/**
 * @module ptyOutput
 *
 * A terminal's output on its way to the devices watching it (Nov 2026). `ptySubscribers.ts` still fans
 * every OTHER terminal message out; output goes through here, because output is where the bytes are.
 *
 *  - **Format per device.** A device that connected with `caps=bin` gets a binary frame
 *    (src/lib/terminalFrame.ts); the rest get the old `{type:'terminal_output', data: base64}` JSON.
 *
 *  - **A slow device is not fed.** `ws` queues what the socket cannot take, without limit. A device on a
 *    slow link behind a fast-printing terminal used to grow that queue for as long as the output lasted.
 *    Past `LAG_HIGH_BYTES` queued, a device stops being sent output; once its queue is down to
 *    `LAG_LOW_BYTES` it gets exactly the bytes it missed in one piece (or the whole ring, when they no
 *    longer fit in it) and follows live again.
 *
 *  - **A reconnect asks for the rest, not for everything.** The stream has an id and counts every byte.
 *    A device that says how far it got (`resume`) is sent only what came after. A stream id it does not
 *    know, or a position the ring no longer holds, gets the whole ring as before.
 *
 * Kept free of `ws` and node-pty so it is unit-tested with fakes (test/ptyOutput.test.ts).
 */
import { randomBytes } from 'crypto';
import { WS_CLOSED, WS_CLOSING, WS_OPEN, type SubscriberSocket } from './ptySubscribers.js';
import { TERMINAL_FRAME_OUTPUT } from '../src/lib/terminalFrame.js';

/** A subscriber with more than this queued stops being sent output until it has drained. */
export const LAG_HIGH_BYTES = 2 * 1024 * 1024;
/** …and is caught up once its queue is down to this. */
export const LAG_LOW_BYTES = 256 * 1024;

/** The slice of a WebSocket the output path needs. */
export interface OutputSubscriber extends Omit<SubscriberSocket, 'send'> {
  send(data: string | Buffer): void;
  bufferedAmount: number;
  /** Set at connect from `caps=bin`: this device takes output as a binary frame. */
  _binaryTerminal?: boolean;
}

interface SubscriberState {
  /** The stream position this socket has been sent up to. -1: it must be sent the whole ring. */
  sent: number;
  lagging: boolean;
}

export interface OutputStream {
  /** Changes whenever the ring's history is rewritten (a clear, a restored scrollback). */
  id: string;
  /** Bytes written since `id` began; the ring holds the last `ring length` of them. */
  total: number;
  subs: WeakMap<OutputSubscriber, SubscriberState>;
  laggards: Set<OutputSubscriber>;
}

const newStreamId = (): string => randomBytes(8).toString('hex');

/** A stream for a ring that already holds `ringLength` bytes. */
export function createOutputStream(ringLength: number): OutputStream {
  return { id: newStreamId(), total: ringLength, subs: new WeakMap(), laggards: new Set() };
}

/** `bytes` more were appended to the ring. Call before `fanOutOutput` for the same chunk. */
export function noteWritten(stream: OutputStream, bytes: number): void {
  stream.total += bytes;
}

export function encodeTerminalFrame(terminalId: string, payload: Buffer): Buffer {
  const id = Buffer.from(terminalId, 'latin1');
  if (id.length === 0 || id.length > 255) throw new Error('terminal id does not fit a frame');
  return Buffer.concat([Buffer.from([TERMINAL_FRAME_OUTPUT, id.length]), id, payload]);
}

function jsonOutput(terminalId: string, payload: Buffer): string {
  return JSON.stringify({ type: 'terminal_output', terminalId, data: payload.toString('base64') });
}

/** Both encodings of one chunk, each built at most once however many devices take it. */
function encoder(terminalId: string, payload: Buffer): (client: OutputSubscriber) => string | Buffer {
  let json: string | null = null;
  let binary: Buffer | null = null;
  return (client) => (client._binaryTerminal
    ? (binary ??= encodeTerminalFrame(terminalId, payload))
    : (json ??= jsonOutput(terminalId, payload)));
}

function stateOf(stream: OutputStream, client: OutputSubscriber, sentIfNew: number): SubscriberState {
  let state = stream.subs.get(client);
  if (!state) {
    state = { sent: sentIfNew, lagging: false };
    stream.subs.set(client, state);
  }
  return state;
}

/**
 * Send one chunk (already in the ring, already counted by `noteWritten`) to every OPEN subscriber that
 * is keeping up. Prune rules as `fanOutToSockets`: CONNECTING is never pruned; a throwing send prunes
 * and the loop goes on.
 */
export function fanOutOutput(stream: OutputStream, clients: Set<OutputSubscriber>, terminalId: string, chunk: Buffer): void {
  const encode = encoder(terminalId, chunk);
  const before = stream.total - chunk.length;
  for (const client of clients) {
    if (client.readyState === WS_OPEN) {
      const state = stateOf(stream, client, before);
      if (state.lagging) continue;
      if (client.bufferedAmount > LAG_HIGH_BYTES) {
        state.lagging = true;
        stream.laggards.add(client);
        continue;
      }
      try {
        client.send(encode(client));
        state.sent = stream.total;
      } catch {
        clients.delete(client);
        stream.laggards.delete(client);
      }
    } else if (client.readyState === WS_CLOSING || client.readyState === WS_CLOSED) {
      clients.delete(client);
      stream.laggards.delete(client);
    }
  }
}

function ready(terminalId: string, stream: OutputStream, offset: number, mode: 'full' | 'tail'): string {
  return JSON.stringify({ type: 'terminal_ready', terminalId, stream: stream.id, offset, mode });
}

/** The whole ring, announced as such. */
function sendWhole(stream: OutputStream, client: OutputSubscriber, terminalId: string, ring: Buffer): void {
  client.send(ready(terminalId, stream, stream.total - ring.length, 'full'));
  if (ring.length > 0) client.send(encoder(terminalId, ring)(client));
}

/**
 * Bring every subscriber that fell behind and has drained back to now. Returns how many are still
 * waiting; the caller keeps calling while that is above zero.
 *
 * `force`: there is no later (the terminal is closing), so each one is sent what it missed now, however
 * much is still queued for it. Otherwise the last output, often the error that explains the exit, would
 * never reach a device that was waiting.
 */
export function catchUpLaggards(
  stream: OutputStream,
  clients: Set<OutputSubscriber>,
  terminalId: string,
  snapshot: () => Buffer,
  { force = false }: { force?: boolean } = {},
): number {
  for (const client of [...stream.laggards]) {
    const state = stream.subs.get(client);
    if (!state || !clients.has(client) || client.readyState !== WS_OPEN) {
      stream.laggards.delete(client);
      if (client.readyState === WS_CLOSING || client.readyState === WS_CLOSED) clients.delete(client);
      continue;
    }
    if (!force && client.bufferedAmount > LAG_LOW_BYTES) continue;
    try {
      const ring = snapshot();
      const ringStart = stream.total - ring.length;
      if (state.sent >= ringStart && state.sent <= stream.total) {
        const missed = ring.subarray(state.sent - ringStart);
        if (missed.length > 0) client.send(encoder(terminalId, missed)(client));
      } else {
        sendWhole(stream, client, terminalId, ring);
      }
      state.sent = stream.total;
      state.lagging = false;
      stream.laggards.delete(client);
    } catch {
      clients.delete(client);
      stream.laggards.delete(client);
    }
  }
  return stream.laggards.size;
}

/** `{ stream, offset }` from a device, when it is one. */
function resumePoint(resume: unknown): { stream: string; offset: number } | null {
  if (typeof resume !== 'object' || resume === null) return null;
  const { stream, offset } = resume as { stream?: unknown; offset?: unknown };
  if (typeof stream !== 'string' || stream.length === 0 || stream.length > 64) return null;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return null;
  return { stream, offset };
}

/**
 * A device joins (it is already in `clients`). It is sent `terminal_ready`, then either the whole ring
 * or, when it names this stream and a position the ring still holds, only the bytes after that position.
 * `deferred`: nothing was sent yet (see below).
 */
export function subscribeToOutput(
  stream: OutputStream,
  client: OutputSubscriber,
  terminalId: string,
  snapshot: () => Buffer,
  resume?: unknown,
): 'full' | 'tail' | 'deferred' {
  // Megabytes already wait for this device: adding the ring to them would let repeated subscribes grow
  // the queue without limit. It joins as a subscriber that is behind, and gets the whole ring once it
  // has drained (the caller keeps calling `catchUpLaggards` while any subscriber waits).
  if (client.bufferedAmount > LAG_HIGH_BYTES) {
    stream.subs.set(client, { sent: -1, lagging: true });
    stream.laggards.add(client);
    return 'deferred';
  }
  const ring = snapshot();
  const ringStart = stream.total - ring.length;
  const point = resumePoint(resume);
  stream.laggards.delete(client);
  stream.subs.set(client, { sent: stream.total, lagging: false });
  if (point && point.stream === stream.id && point.offset >= ringStart && point.offset <= stream.total) {
    client.send(ready(terminalId, stream, point.offset, 'tail'));
    const missed = ring.subarray(point.offset - ringStart);
    if (missed.length > 0) client.send(encoder(terminalId, missed)(client));
    return 'tail';
  }
  sendWhole(stream, client, terminalId, ring);
  return 'full';
}

/**
 * The ring's history was rewritten (cleared, or a saved scrollback put in front): positions in the old
 * stream mean nothing now. Subscribers that were keeping up stay current; one that was behind is sent
 * the whole ring when it catches up.
 */
export function resetOutputStream(stream: OutputStream, clients: Set<OutputSubscriber>, ringLength: number): void {
  stream.id = newStreamId();
  stream.total = ringLength;
  for (const client of clients) {
    const state = stream.subs.get(client);
    if (!state) continue;
    state.sent = state.lagging ? -1 : stream.total;
  }
}
