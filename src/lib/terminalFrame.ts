/**
 * terminalFrame.ts — terminal output as a binary WebSocket frame (Nov 2026).
 *
 * Output used to travel only as `{"type":"terminal_output","terminalId":…,"data":"<base64>"}`: a third
 * more bytes than the output itself, and base64 hides the repetition that makes terminal text deflate
 * well. A device that connects with the `bin` capability gets this instead:
 *
 *   byte 0      1 (terminal output; any other value is a frame this version does not know)
 *   byte 1      n, the length of the terminal id
 *   n bytes     the terminal id (ASCII)
 *   the rest    the terminal's bytes, exactly as the PTY wrote them
 *
 * Every other message is still JSON text. The server builds frames (server/ptyOutput.ts).
 */

export const TERMINAL_FRAME_OUTPUT = 1;

export interface TerminalFrame {
  terminalId: string;
  bytes: Uint8Array;
}

export function decodeTerminalFrame(data: ArrayBuffer | Uint8Array): TerminalFrame | null {
  // A view is used as it is (Node hands a socket message over as a view into a larger buffer).
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (view.length < 2 || view[0] !== TERMINAL_FRAME_OUTPUT) return null;
  const idLength = view[1];
  if (idLength === 0 || view.length < 2 + idLength) return null;
  let terminalId = '';
  for (let i = 0; i < idLength; i += 1) terminalId += String.fromCharCode(view[2 + i]);
  return { terminalId, bytes: view.subarray(2 + idLength) };
}

/** What one terminal message looks like to the terminal's listeners, whichever way it travelled. */
export interface TerminalSocketMessage {
  type?: string;
  terminalId?: string;
  /** Terminal output: base64 text from a JSON message, or the raw bytes of a binary frame. */
  data?: string | Uint8Array;
  [key: string]: unknown;
}

/**
 * One WebSocket message as the terminal listeners read it: a JSON text message parsed, or a binary
 * frame as `{ type: 'terminal_output', terminalId, data: <bytes> }`. Null for anything else.
 */
export function readTerminalMessage(data: unknown): TerminalSocketMessage | null {
  if (typeof data === 'string') {
    try {
      const msg: unknown = JSON.parse(data);
      return typeof msg === 'object' && msg !== null ? (msg as TerminalSocketMessage) : null;
    } catch {
      return null;
    }
  }
  if (data instanceof ArrayBuffer) {
    const frame = decodeTerminalFrame(data);
    return frame ? { type: 'terminal_output', terminalId: frame.terminalId, data: frame.bytes } : null;
  }
  return null;
}

/** How many terminal bytes a `terminal_output` payload carries (base64 text or raw bytes). */
export function terminalPayloadBytes(data: string | Uint8Array): number {
  if (typeof data !== 'string') return data.length;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

/**
 * Join the output chunks a terminal has queued, base64 text and raw bytes alike, in arrival order: one
 * write to xterm instead of one per chunk.
 */
export function mergeTerminalChunks(chunks: ReadonlyArray<string | Uint8Array>): Uint8Array {
  const parts: Array<string | Uint8Array> = new Array(chunks.length);
  let total = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const part = typeof chunk === 'string' ? atob(chunk) : chunk;
    parts[i] = part;
    total += part.length;
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    if (typeof part === 'string') {
      for (let j = 0; j < part.length; j += 1) result[offset++] = part.charCodeAt(j);
    } else {
      result.set(part, offset);
      offset += part.length;
    }
  }
  return result;
}
