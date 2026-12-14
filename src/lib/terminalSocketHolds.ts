/**
 * terminalSocketHolds — who on this page holds a terminal subscription on one WebSocket (Dec 4 2026).
 *
 * The server keeps one subscription per (socket, terminal): `terminal_subscribe` adds the socket and
 * replays the whole scrollback to it, `terminal_disconnect` removes it. Two parts of one page share the
 * socket: the desktop's xterm (useTerminal) and the chat's terminal peek (useTerminalPeek, which the
 * desktop Formatted view mounts over the xterm). When the Formatted view closed, the peek's disconnect
 * removed the xterm's subscription too: its output stopped and every key was dropped as
 * "Blocked terminal_input to unsubscribed terminal" (screenshot 4, Dec 3 2026).
 *
 * So a disconnect is sent only by the last holder (`releaseTerminal` → true), and the peek subscribes
 * only when nobody holds the terminal yet (a second subscribe would replay the scrollback into the
 * xterm again). The xterm always subscribes: it needs its own replay.
 */
const holds = new WeakMap<object, Map<string, Set<object>>>();

function holdersOf(ws: object, terminalId: string): Set<object> | undefined {
  return holds.get(ws)?.get(terminalId);
}

/** Is `terminalId` held on `ws` by anyone other than `except`? */
export function isTerminalHeld(ws: object, terminalId: string, except?: object): boolean {
  const holders = holdersOf(ws, terminalId);
  if (!holders) return false;
  for (const h of holders) if (h !== except) return true;
  return false;
}

/** `holder` holds `terminalId` on `ws`. Idempotent. */
export function holdTerminal(ws: object, terminalId: string, holder: object): void {
  const byTerminal = holds.get(ws) ?? new Map<string, Set<object>>();
  if (!holds.has(ws)) holds.set(ws, byTerminal);
  const holders = byTerminal.get(terminalId) ?? new Set<object>();
  holders.add(holder);
  byTerminal.set(terminalId, holders);
}

/**
 * `holder` lets go of `terminalId` on `ws`. True when nobody holds it any more (never held counts
 * too), meaning the caller should send `terminal_disconnect`.
 */
export function releaseTerminal(ws: object, terminalId: string, holder: object): boolean {
  const byTerminal = holds.get(ws);
  const holders = byTerminal?.get(terminalId);
  if (!byTerminal || !holders) return true;
  holders.delete(holder);
  if (holders.size > 0) return false;
  byTerminal.delete(terminalId);
  return true;
}
