import { describe, it, expect } from 'vitest';
import { holdTerminal, isTerminalHeld, releaseTerminal } from './terminalSocketHolds';

describe('terminalSocketHolds', () => {
  it('a release by one holder keeps the terminal while another holds it', () => {
    const ws = {};
    const xterm = {};
    const peek = {};
    holdTerminal(ws, 't1', xterm);
    expect(isTerminalHeld(ws, 't1', peek)).toBe(true);
    holdTerminal(ws, 't1', peek);
    // The Formatted view closes: its peek must not disconnect the xterm's subscription.
    expect(releaseTerminal(ws, 't1', peek)).toBe(false);
    expect(isTerminalHeld(ws, 't1')).toBe(true);
    expect(releaseTerminal(ws, 't1', xterm)).toBe(true);
    expect(isTerminalHeld(ws, 't1')).toBe(false);
  });

  it('holding is idempotent per holder', () => {
    const ws = {};
    const xterm = {};
    holdTerminal(ws, 't1', xterm);
    holdTerminal(ws, 't1', xterm);
    expect(releaseTerminal(ws, 't1', xterm)).toBe(true);
  });

  it('releasing what was never held says disconnect (the old behaviour)', () => {
    expect(releaseTerminal({}, 't9', {})).toBe(true);
  });

  it('a holder does not count against itself, and sockets are separate', () => {
    const a = {};
    const b = {};
    const peek = {};
    holdTerminal(a, 't1', peek);
    expect(isTerminalHeld(a, 't1', peek)).toBe(false);
    expect(isTerminalHeld(b, 't1')).toBe(false);
  });
});
