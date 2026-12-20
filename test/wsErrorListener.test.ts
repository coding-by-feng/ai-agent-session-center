// wsErrorListener.test.ts — every WebSocket the server accepts hears its own 'error' first (Dec 20 2026).
// ws emits 'error' for a bad frame (over maxPayload, invalid UTF-8) even on a socket being closed; with no listener it
// is an uncaught exception, and the desktop app quits (crashLogger). The voice call's audio socket and the origin
// refusals close early, before wsManager adds its own listener, so index.ts must add one before any of them.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

export function errorListenerFirst(source: string): boolean {
  const start = source.indexOf("wss.on('connection'");
  if (start < 0) return false;
  const body = source.slice(start);
  const listener = body.search(/ws\.on\(\s*'error'/);
  const firstExit = Math.min(...[body.indexOf('ws.close('), body.indexOf('voice.audioSocket(')].filter((i) => i >= 0));
  return listener >= 0 && listener < firstExit;
}

describe('the WebSocket connection handler', () => {
  it('adds an error listener before it closes or hands off any socket', () => {
    expect(errorListenerFirst(readFileSync(join(__dirname, '..', 'server', 'index.ts'), 'utf8'))).toBe(true);
  });

  it('the check itself fails when the listener comes after an early close', () => {
    const bad = "wss.on('connection', async (ws, req) => {\n  if (x) { ws.close(4001); return; }\n  ws.on('error', () => {});\n";
    expect(errorListenerFirst(bad)).toBe(false);
  });
});
