/**
 * sessionPatch.ts — a session update sent as what changed (Nov 2026).
 *
 * The server used to resend a whole session on every hook. A device that connects with the `patch`
 * capability gets a `session_patch` instead: the fields that changed, the fields that went away, and
 * for a list (tool log, prompt history, events) how many entries fell off the front, how many of the
 * rest still stand, and what was added. Each patch names the revision it applies to (`base`) and the
 * one it produces (`rev`); a device holding any other revision ignores it and asks for a full copy.
 *
 * Pure, and shared: the server builds patches (server/sessionWire.ts), the page and the terminal
 * client apply them.
 */

export interface ListSplice {
  /** Entries removed from the front of the list. */
  drop: number;
  /** Entries after those that are unchanged; everything behind them is replaced by `push`. */
  keep: number;
  push: unknown[];
}

export interface SessionPatch {
  type: 'session_patch';
  sessionId: string;
  /** The revision this patch applies to. */
  base: number;
  /** The revision the session is at once it is applied. */
  rev: number;
  set?: Record<string, unknown>;
  del?: string[];
  splice?: Record<string, ListSplice>;
  /** Passed through as a full `session_update` carries it. */
  team?: unknown;
}

/** The session after `patch`. Never mutates `session`; unchanged values keep their identity. */
export function applySessionPatch<T extends object>(session: T, patch: SessionPatch): T {
  const next: Record<string, unknown> = { ...(session as Record<string, unknown>) };
  for (const key of patch.del ?? []) delete next[key];
  for (const [key, value] of Object.entries(patch.set ?? {})) next[key] = value;
  for (const [key, change] of Object.entries(patch.splice ?? {})) {
    const list = Array.isArray(next[key]) ? (next[key] as unknown[]) : [];
    next[key] = list.slice(change.drop, change.drop + change.keep).concat(change.push);
  }
  return next as T;
}
