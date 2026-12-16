/**
 * Central-session types shared by the server (server/mcp/) and the client.
 *
 * A central is an agent session AASC launched with an MCP token, so it can read and drive other
 * sessions through the server's /mcp endpoint. These two types are the part of that the rest of the
 * app sees: what a central can reach, and the marker a terminal config and a session card carry.
 * Everything else (the registry record, the token) stays in server/mcp/types.ts.
 */

/** What a central can reach: every session, one room's, one project folder's, or the person's agenda and no session. */
export type CentralKind = 'global' | 'room' | 'project' | 'agenda' | 'self';
// `self` (Dec 10 2026): not a central. Every plain agent session AASC launches gets one seat on its own terminal, so it
// can queue for itself and read its own card (server/mcp/launch.ts `selfWiringFor`). Never listed, kept or shown.

/**
 * How far a plain session's own tools reach (Dec 15 2026; Settings → ADVANCED, server/mcp/selfReach.ts): its own card,
 * also the sessions in its project folder, or every session.
 */
export const EVERY_SESSION_REACHES = ['self', 'project', 'all'] as const;
export type EverySessionReach = (typeof EVERY_SESSION_REACHES)[number];

/** The two seats AASC provides itself (server/mcp/builtinSeats.ts), one of each. */
/** Dec 8 2026: `cleanup`, a global-scope central whose job is tidying sessions (server/mcp/builtinSeats.ts). */
export type BuiltinSeatId = 'global' | 'agenda' | 'cleanup';

/**
 * What a session carries to say "I am a central". It survives the re-key from `term-*` to the
 * CLI's own session id, so the registry can still find the central behind a renamed session.
 * `scopeRef` is the room id or the normalized project folder; null for a global central.
 */
export interface SessionCentralMarker {
  centralId: string;
  kind: CentralKind;
  scopeRef: string | null;
  /** A global central's own name (src/lib/centralName.ts); a card from before several could run has none. */
  name?: string;
}

/**
 * Start the session as a central: POST /api/terminals' `central`. A room central names its room; a
 * project central's folder defaults to the launch's own. `centralId` is only for a relaunch of one that
 * already exists (a session's own marker can be sent as it is).
 */
export interface CentralLaunchRequest {
  kind: CentralKind;
  scopeRef?: string | null;
  centralId?: string;
  /** A new global central's name; left out, the server picks a free one. */
  name?: string;
}

/**
 * One live central as the dashboard sees it: a row of GET /api/mcp/centrals and of the `centrals_update`
 * message. The server builds it field by field (server/mcp/http.ts), so it carries no token, no terminal
 * id and nothing else the registry holds. `sessionId` is the card the central runs in, as found when the
 * list was read or sent: null until the card exists, and the list is not sent again when the card appears.
 * A window that wants the card of a central reads the `central` marker on the card itself.
 */
export interface CentralSummary {
  centralId: string;
  kind: CentralKind;
  scopeRef: string | null;
  /** The agent it runs; `opencode` since Dec 17 2026. */
  cli: 'claude' | 'codex' | 'opencode';
  sessionId: string | null;
  toolsets: string[];
  createdAt: number;
  /** The built-in seat this central holds; left out when it holds none. */
  builtin?: BuiltinSeatId;
  /** A global central's name; null for a room or project one, or from a server that has no names. */
  name?: string | null;
  /** How many of the sessions this central opened itself are live (P4); 0 from a server older than P4. */
  workerCount: number;
}
