/**
 * WebSocket message types for AI Agent Session Center.
 * Discriminated unions for type-safe message handling.
 */

import type { CentralSummary } from './central.js';
import type { McpActivityMessage, McpTaskUpdateMessage } from './mcpEvents.js';
import type { McpConfirmMessage, McpConfirmResolvedMessage } from './mcpConfirm.js';
import type { McpPhoneConfirmMessage, McpPhoneConfirmResolvedMessage } from './mcpPhoneConfirm.js';
import type { SkillNoteOpMessage } from './skillNoteOps.js';
import type { AgendaSyncConflict } from './agendaSync.js';
import type { Session } from './session.js';
import type { TeamSerialized } from './team.js';
import type { Room, RoomOp } from './room.js';
import type { CliUpdateMessage } from './cliVersions.js';
import type { IncomingTransferRequest, TransferAsk } from './projectTransfer.js';
import type { AlertsUpdateMessage } from './alert.js';
import type { NotificationsUpdatePayload } from './notification.js';
import type { QueueItemSend } from './queue.js';

// ---------------------------------------------------------------------------
// Hook Stats (broadcast via HookStatsMessage)
// ---------------------------------------------------------------------------

export interface HookTimingStats {
  avg: number;
  min: number;
  max: number;
  p95: number;
}

export interface HookEventStats {
  count: number;
  rate: number;
  latency: HookTimingStats;
  processing: HookTimingStats;
}

export interface HookStats {
  totalHooks: number;
  hooksPerMin: number;
  events: Record<string, HookEventStats>;
  sampledAt: number;
}

// ---------------------------------------------------------------------------
// Server -> Client Messages
// ---------------------------------------------------------------------------

/** Full state snapshot sent on initial WebSocket connection */
export interface SnapshotMessage {
  type: 'snapshot';
  sessions: Record<string, Session>;
  teams: Record<string, TeamSerialized>;
  seq: number;
  /** Sessions left out because they are not shared with this device (sessionVisibility.ts); 0 or absent on this machine. */
  hiddenCount?: number;
}

/** Session state update (delta) */
export interface SessionUpdateMessage {
  type: 'session_update';
  session: Session;
  team?: TeamSerialized;
}

/** Session removed from memory */
export interface SessionRemovedMessage {
  type: 'session_removed';
  sessionId: string;
}

/**
 * A session's SHARED prompt queue changed on some device.
 *
 * Carries the full items + automation rather than a "go re-fetch" nudge, so a
 * receiving device applies it with no follow-up request. `originClientId` is
 * the sender's WINDOW origin id (`<device id>:<window nonce>`, see
 * `getWindowOriginId`), echoed back by the server so that window can ignore its
 * own broadcast instead of re-saving it in a loop. It is per window, not per
 * device: another window of the same device has a different one, and its update
 * must be applied. The server sends this only to clients the session is visible
 * to (see `broadcastSubject` in `wsManager.ts`).
 */
export interface QueueUpdateMessage {
  type: 'queue_update';
  sessionId: string;
  items: unknown[];
  automation: unknown | null;
  updatedAt: number;
  originClientId: string | null;
}

/**
 * One queue item's mark changed: the Mac is sending it, or the agent didn't take it (server/queueItemSend.ts). The
 * list itself is as it was, so only the mark travels. `prevUpdatedAt` is the version the queue had before: a window
 * that isn't at it missed something and reads the whole queue again.
 */
export interface QueueItemMessage {
  type: 'queue_item';
  sessionId: string;
  itemId: number;
  send: QueueItemSend | null;
  updatedAt: number;
  prevUpdatedAt: number;
}

/** Team structure update */
export interface TeamUpdateMessage {
  type: 'team_update';
  team: TeamSerialized;
}

/** Hook performance statistics */
export interface HookStatsMessage {
  type: 'hook_stats';
  stats: HookStats;
}

/** Terminal output data (base64-encoded from SSH pty) */
export interface TerminalOutputMessage {
  type: 'terminal_output';
  terminalId: string;
  data: string;
}

/** Terminal is ready for input */
export interface TerminalReadyMessage {
  type: 'terminal_ready';
  terminalId: string;
  /** The output stream this terminal is on; a new one starts when its history is rewritten (Nov 2026). */
  stream?: string;
  /** The stream position at which the bytes that follow begin. */
  offset?: number;
  /** `full`: the whole replay ring follows. `tail`: only what came after the position the device named. */
  mode?: 'full' | 'tail';
}

/** Terminal has been closed */
export interface TerminalClosedMessage {
  type: 'terminal_closed';
  terminalId: string;
  reason?: string;
}

/** A terminal's output was cleared (the toolbar's "Clear output"): the server
 *  emptied its replay ring; every subscriber clears its screen and scrollback. */
export interface TerminalClearedMessage {
  type: 'terminal_cleared';
  terminalId: string;
}

/** Signal to browsers to clear their IndexedDB */
export interface ClearBrowserDbMessage {
  type: 'clearBrowserDb';
}

// ---------------------------------------------------------------------------
// Multi-device presence
// ---------------------------------------------------------------------------

/** A device with at least one open WebSocket. */
export interface DevicePresence {
  clientId: string;
  label: string;
  address: string;
  /** True when connected over loopback — the desktop app or a local browser. */
  isLocal: boolean;
  /** Signed in through a pairing (Dec 28 2026); absent from an older server. */
  paired?: boolean;
  connections: number;
  connectedAt: number;
  lastSeenAt: number;
}

/** Who holds the write baton for one session. */
export interface ControlHolderView {
  sessionId: string;
  clientId: string;
  label: string;
  since: number;
  lastActivityAt: number;
  /** False when the holder has disconnected — the session is then free to take. */
  online: boolean;
}

/** Full presence state; sent on connect and on every device/baton change. */
export interface PresenceUpdateMessage {
  type: 'presence_update';
  devices: DevicePresence[];
  controllers: ControlHolderView[];
  /** Device that owns the one-shot workspace restore for this server lifetime. */
  restoreOwner: string | null;
  /** The single device permitted to persist the shared workspace snapshot. */
  workspaceWriter: string | null;
}

/**
 * This client tried to write to a session another device controls. Throttled
 * server-side (once per session per few seconds) because `terminal_input`
 * fires per keystroke.
 */
export interface ControlDeniedMessage {
  type: 'control_denied';
  sessionId: string;
  terminalId: string;
  by: string | null;
  byClientId: string | null;
}

/** Another device is asking the current holder to hand over a session. */
export interface ControlRequestedMessage {
  type: 'control_requested';
  sessionId: string;
  fromClientId: string;
  fromLabel: string;
  /** The holder being asked — other clients ignore the message. */
  toClientId: string;
}

/** Union of all server-to-client messages */
/** The prompt queue sent a prompt to this session (AASC-20): the CONVERSATION badge record. */
export interface QueueSentMessage {
  type: 'queue_sent';
  sessionId: string;
  /** The normalized head of the prompt (lib/queueSentLog.ts). */
  text: string;
  sentAt: number;
}

/** A session's transcript grew while a chat reads it (Oct 22 2026): the cue to re-read it. */
export interface ChatGrewMessage {
  type: 'chat_grew';
  sessionId: string;
}

/** How many sessions are not shared with this device changed (Dec 29 2026): the snapshot's `hiddenCount`, kept true. */
export interface HiddenCountMessage {
  type: 'hidden_count';
  hiddenCount: number;
}

/** An agenda task was added, changed or deleted (Dec 2026): the cue to re-read the list. */
export interface AgendaUpdateMessage {
  type: 'agenda_update';
  /** Agenda cloud sync (Dec 8 2026): edits made here that lost to another computer's, for the Undo toast. */
  conflicts?: AgendaSyncConflict[];
}

/** The saved-prompt library changed on the Mac (AASC-20): the whole list. */
export interface SnippetsUpdateMessage {
  type: 'snippets_update';
  /** Newer lists replace older ones; a lower revision is a late broadcast. */
  revision: number;
  snippets: Array<{ id: number; text: string; label: string; useCount: number; lastUsedAt: number | null; createdAt: number }>;
}

/**
 * The Mac's room list changed (AASC-20): the whole list as this device may see
 * it. A remote device's copy leaves out every session not shared with it, and
 * every room holding only such sessions (server/roomsMirror.ts).
 */
export interface RoomsUpdateMessage {
  type: 'rooms_update';
  /** Newer lists replace older ones; a lower revision is a late broadcast. */
  revision: number;
  rooms: Room[];
}

/**
 * Server → the workspace writer only: another device asked for a room change
 * (POST /api/rooms/ops), already checked against what that device may see. The
 * writer applies it with its room store and its next push carries the result.
 */
export interface RoomOpMessage {
  type: 'room_op';
  opId: string;
  op: RoomOp;
}

/**
 * Server → the workspace writer only: a central asked to turn keep-awake on or off (POST /api/keep-awake/ops). The
 * writer's desktop window sets its `keepAwakeWhileWorking` setting (whose effect tells the server, as the person's own
 * switch does) and answers POST /api/keep-awake/ops/<opId>/result with a `SkillNoteOpResult`-shaped `{ ok, error? }`.
 */
export const KEEP_AWAKE_OP = 'keep_awake_op' as const;
export interface KeepAwakeOpMessage {
  type: typeof KEEP_AWAKE_OP;
  opId: string;
  on: boolean;
}

/**
 * The live central sessions changed (server/mcp/http.ts): the whole list, with no token in it. Sent to this
 * Mac's own windows only: the rows name session ids, and a remote device never learns a central exists.
 */
export interface CentralsUpdateMessage {
  type: 'centrals_update';
  centrals: CentralSummary[];
}

/**
 * Pending Allow requests from other computers sending a project here (Nov 27 2026,
 * server/projectTransfer/wiring.ts): the full list each time, to this computer's own windows.
 */
export interface ProjectTransferRequestsMessage {
  type: 'project_transfer_requests';
  requests: IncomingTransferRequest[];
}

/** A phone's Copy / Move, for this computer's own windows: one of them carries it out (src/lib/transferAsks.ts). */
export interface ProjectTransferAskMessage {
  type: 'project_transfer_ask';
  ask: TransferAsk;
}

export type ServerMessage =
  | ProjectTransferAskMessage
  | ProjectTransferRequestsMessage
  | CliUpdateMessage
  | QueueSentMessage
  | ChatGrewMessage
  | HiddenCountMessage
  | AgendaUpdateMessage
  | SnippetsUpdateMessage
  | RoomsUpdateMessage
  | RoomOpMessage
  | AlertsUpdateMessage
  | NotificationsUpdatePayload
  | CentralsUpdateMessage
  | McpActivityMessage
  | McpTaskUpdateMessage
  | McpConfirmMessage
  | McpConfirmResolvedMessage
  | McpPhoneConfirmMessage
  | McpPhoneConfirmResolvedMessage
  | SkillNoteOpMessage
  | KeepAwakeOpMessage
  | SnapshotMessage
  | SessionUpdateMessage
  | SessionRemovedMessage
  | QueueUpdateMessage
  | QueueItemMessage
  | TeamUpdateMessage
  | HookStatsMessage
  | TerminalOutputMessage
  | TerminalReadyMessage
  | TerminalClosedMessage
  | TerminalClearedMessage
  | ClearBrowserDbMessage
  | PresenceUpdateMessage
  | ControlDeniedMessage
  | ControlRequestedMessage;

// ---------------------------------------------------------------------------
// Client -> Server Messages
// ---------------------------------------------------------------------------

/** Send terminal input data */
export interface TerminalInputMessage {
  type: 'terminal_input';
  terminalId: string;
  data: string;
}

/** Resize terminal dimensions */
export interface TerminalResizeMessage {
  type: 'terminal_resize';
  terminalId: string;
  cols: number;
  rows: number;
}

/** Disconnect (close) a terminal */
export interface TerminalDisconnectMessage {
  type: 'terminal_disconnect';
  terminalId: string;
}

/** Subscribe to terminal output */
export interface TerminalSubscribeMessage {
  type: 'terminal_subscribe';
  terminalId: string;
  /** A reconnect of a terminal that is still on screen: send only what came after this position. */
  resume?: { stream: string; offset: number };
}

/** Clear a terminal's output for every device (its replay ring included).
 *  Same gate as input: subscribed, and holding the session's baton. */
export interface TerminalClearMessage {
  type: 'terminal_clear';
  terminalId: string;
}

/** Update the prompt queue count for a session */
export interface UpdateQueueCountMessage {
  type: 'update_queue_count';
  sessionId: string;
  count: number;
}

/** A `session_patch` did not apply to the revision this page holds: send the session whole (sessionMirror.ts). */
export interface SessionResyncMessage {
  type: 'session_resync';
  sessionId: string;
}

/** Union of all client-to-server messages */
export type ClientMessage =
  | TerminalInputMessage
  | TerminalResizeMessage
  | TerminalDisconnectMessage
  | TerminalSubscribeMessage
  | TerminalClearMessage
  | UpdateQueueCountMessage
  | SessionResyncMessage;
