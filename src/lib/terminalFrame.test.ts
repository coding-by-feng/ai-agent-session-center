import { describe, it, expect } from 'vitest';
import { decodeTerminalFrame, readTerminalMessage, terminalPayloadBytes, mergeTerminalChunks } from './terminalFrame';

function frame(terminalId: string, bytes: number[]): ArrayBuffer {
  const id = [...terminalId].map((c) => c.charCodeAt(0));
  return new Uint8Array([1, id.length, ...id, ...bytes]).buffer;
}

describe('readTerminalMessage', () => {
  it('reads a JSON text message as the object it is', () => {
    expect(readTerminalMessage('{"type":"terminal_geometry","terminalId":"t1","cols":120}')).toEqual({ type: 'terminal_geometry', terminalId: 't1', cols: 120 });
  });

  it('reads a binary frame as terminal output carrying its bytes', () => {
    const msg = readTerminalMessage(frame('term-1', [27, 91, 65]));
    expect(msg?.type).toBe('terminal_output');
    expect(msg?.terminalId).toBe('term-1');
    expect(Array.from(msg?.data as Uint8Array)).toEqual([27, 91, 65]);
  });

  it('reads a frame handed over as a view into a larger buffer (how Node hands a socket message over)', () => {
    const pool = new Uint8Array(64);
    const bytes = new Uint8Array(frame('t9', [1, 2, 3]));
    pool.set(bytes, 20);
    const back = decodeTerminalFrame(pool.subarray(20, 20 + bytes.length));
    expect(back?.terminalId).toBe('t9');
    expect(Array.from(back!.bytes)).toEqual([1, 2, 3]);
  });

  it('gives null for what it cannot read: bad JSON, a non-object, an unknown frame, a Blob', () => {
    expect(readTerminalMessage('{not json')).toBeNull();
    expect(readTerminalMessage('42')).toBeNull();
    expect(readTerminalMessage(new Uint8Array([7, 1, 65]).buffer)).toBeNull();
    expect(readTerminalMessage(new Blob(['x']))).toBeNull();
    expect(decodeTerminalFrame(new ArrayBuffer(1))).toBeNull();
  });
});

describe('terminalPayloadBytes', () => {
  it('counts the bytes a payload carries, base64 or raw', () => {
    expect(terminalPayloadBytes(new Uint8Array(7))).toBe(7);
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'hello ☃ world']) {
      const bytes = new TextEncoder().encode(text);
      const b64 = btoa(String.fromCharCode(...bytes));
      expect(terminalPayloadBytes(b64)).toBe(bytes.length);
    }
  });
});

describe('mergeTerminalChunks', () => {
  it('joins base64 chunks and raw chunks in the order they arrived', () => {
    const merged = mergeTerminalChunks([btoa('ab'), new Uint8Array([99, 100]), btoa('e'), new Uint8Array([])]);
    expect(new TextDecoder().decode(merged)).toBe('abcde');
  });

  it('keeps every byte value', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    const merged = mergeTerminalChunks([btoa(String.fromCharCode(...all.subarray(0, 128))), all.subarray(128)]);
    expect(Array.from(merged)).toEqual(Array.from(all));
  });

  it('is empty for nothing', () => {
    expect(mergeTerminalChunks([]).length).toBe(0);
  });
});
