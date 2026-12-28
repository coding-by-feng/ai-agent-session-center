/**
 * @module constants
 * Centralized magic strings for event types, session statuses, animation states,
 * and WebSocket message types. Shared by all server modules to eliminate string duplication.
 */

// The two central-session feed names live with the shared message types, so the server and the dashboard
// cannot spell them differently.
import { MCP_ACTIVITY, MCP_TASK_UPDATE } from '../src/types/mcpEvents.js';
import { MCP_CONFIRM, MCP_CONFIRM_RESOLVED } from '../src/types/mcpConfirm.js';
import { MCP_PHONE_CONFIRM, MCP_PHONE_CONFIRM_RESOLVED } from '../src/types/mcpPhoneConfirm.js';

// Hook event types (Claude Code lifecycle events)
export const EVENT_TYPES = {
  SESSION_START: 'SessionStart',
  SESSION_END: 'SessionEnd',
  USER_PROMPT_SUBMIT: 'UserPromptSubmit',
  PRE_TOOL_USE: 'PreToolUse',
  POST_TOOL_USE: 'PostToolUse',
  POST_TOOL_USE_FAILURE: 'PostToolUseFailure',
  PERMISSION_REQUEST: 'PermissionRequest',
  STOP: 'Stop',
  SUBAGENT_START: 'SubagentStart',
  SUBAGENT_STOP: 'SubagentStop',
  TEAMMATE_IDLE: 'TeammateIdle',
  TASK_COMPLETED: 'TaskCompleted',
  PRE_COMPACT: 'PreCompact',
  POST_COMPACT: 'PostCompact',
  NOTIFICATION: 'Notification',
  // Codex legacy notify channel — emits `Stop` / `agent-turn-complete` outside [[hooks.X]]
  AGENT_TURN_COMPLETE: 'agent-turn-complete',
} as const;

// All Claude hook events (used for hook density configuration)
export const ALL_CLAUDE_HOOK_EVENTS: string[] = [
  EVENT_TYPES.SESSION_START,
  EVENT_TYPES.USER_PROMPT_SUBMIT,
  EVENT_TYPES.PRE_TOOL_USE,
  EVENT_TYPES.POST_TOOL_USE,
  EVENT_TYPES.POST_TOOL_USE_FAILURE,
  EVENT_TYPES.PERMISSION_REQUEST,
  EVENT_TYPES.STOP,
  EVENT_TYPES.NOTIFICATION,
  EVENT_TYPES.SUBAGENT_START,
  EVENT_TYPES.SUBAGENT_STOP,
  EVENT_TYPES.TEAMMATE_IDLE,
  EVENT_TYPES.TASK_COMPLETED,
  EVENT_TYPES.PRE_COMPACT,
  EVENT_TYPES.SESSION_END,
];

// Codex official lifecycle events (openai/codex codex-rs/hooks/src/schema.rs).
// Codex has no `SessionEnd` — `Stop` is the terminal signal.
export const CODEX_HOOK_EVENTS: string[] = [
  EVENT_TYPES.SESSION_START,
  EVENT_TYPES.USER_PROMPT_SUBMIT,
  EVENT_TYPES.PRE_TOOL_USE,
  EVENT_TYPES.POST_TOOL_USE,
  EVENT_TYPES.PERMISSION_REQUEST,
  EVENT_TYPES.PRE_COMPACT,
  EVENT_TYPES.POST_COMPACT,
  EVENT_TYPES.SUBAGENT_START,
  EVENT_TYPES.SUBAGENT_STOP,
  EVENT_TYPES.STOP,
];

// Known event types set (all transports — Claude, Codex)
export const KNOWN_EVENTS: Set<string> = new Set([
  ...ALL_CLAUDE_HOOK_EVENTS,
  EVENT_TYPES.AGENT_TURN_COMPLETE,
  EVENT_TYPES.POST_COMPACT,
]);

export const CODEX_DENSITY_EVENTS: Record<string, string[]> = {
  high: CODEX_HOOK_EVENTS,
  medium: [
    EVENT_TYPES.SESSION_START,
    EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.PRE_TOOL_USE,
    EVENT_TYPES.POST_TOOL_USE,
    EVENT_TYPES.PERMISSION_REQUEST,
    // The phone's "Compacting" hint: rare, cheap, and the only start signal.
    EVENT_TYPES.PRE_COMPACT,
    EVENT_TYPES.POST_COMPACT,
    EVENT_TYPES.STOP,
  ],
  low: [
    EVENT_TYPES.SESSION_START,
    EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.PERMISSION_REQUEST,
    EVENT_TYPES.STOP,
  ],
};

// Hook density presets — which events to register at each density level
export const DENSITY_EVENTS: Record<string, string[]> = {
  high: ALL_CLAUDE_HOOK_EVENTS,
  medium: [
    EVENT_TYPES.SESSION_START,
    EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.PRE_TOOL_USE,
    EVENT_TYPES.POST_TOOL_USE,
    EVENT_TYPES.POST_TOOL_USE_FAILURE,
    EVENT_TYPES.PERMISSION_REQUEST,
    EVENT_TYPES.STOP,
    EVENT_TYPES.NOTIFICATION,
    EVENT_TYPES.SUBAGENT_START,
    EVENT_TYPES.SUBAGENT_STOP,
    EVENT_TYPES.TASK_COMPLETED,
    EVENT_TYPES.PRE_COMPACT,
    EVENT_TYPES.SESSION_END,
  ],
  low: [
    EVENT_TYPES.SESSION_START,
    EVENT_TYPES.USER_PROMPT_SUBMIT,
    EVENT_TYPES.PERMISSION_REQUEST,
    EVENT_TYPES.STOP,
    EVENT_TYPES.SESSION_END,
  ],
};

// Session statuses
export const SESSION_STATUS = {
  IDLE: 'idle',
  PROMPTING: 'prompting',
  WORKING: 'working',
  APPROVAL: 'approval',
  INPUT: 'input',
  WAITING: 'waiting',
  ENDED: 'ended',
  CONNECTING: 'connecting',
} as const;

// Animation states
export const ANIMATION_STATE = {
  IDLE: 'Idle',
  WALKING: 'Walking',
  RUNNING: 'Running',
  WAITING: 'Waiting',
  DEATH: 'Death',
  DANCE: 'Dance',
} as const;

// Emote names
export const EMOTE = {
  WAVE: 'Wave',
  THUMBS_UP: 'ThumbsUp',
  JUMP: 'Jump',
  YES: 'Yes',
} as const;

// WebSocket message types
export const WS_TYPES = {
  SESSION_UPDATE: 'session_update',
  SESSION_REMOVED: 'session_removed',
  /** Server -> a device that takes patches: a session update as only what changed (sessionWire.ts). */
  SESSION_PATCH: 'session_patch',
  /** Device -> server: a patch did not apply; send the session whole. */
  SESSION_RESYNC: 'session_resync',
  TEAM_UPDATE: 'team_update',
  HOOK_STATS: 'hook_stats',
  SNAPSHOT: 'snapshot',
  TERMINAL_OUTPUT: 'terminal_output',
  TERMINAL_READY: 'terminal_ready',
  TERMINAL_CLOSED: 'terminal_closed',
  TERMINAL_INPUT: 'terminal_input',
  TERMINAL_RESIZE: 'terminal_resize',
  TERMINAL_DISCONNECT: 'terminal_disconnect',
  TERMINAL_SUBSCRIBE: 'terminal_subscribe',
  /** Server → client: the PTY's real cols/rows. Sent on subscribe and after
   *  any resize, so a client too narrow to drive the PTY can still render at
   *  the PTY's width and pan instead of soft-wrapping mid-word. */
  TERMINAL_GEOMETRY: 'terminal_geometry',
  /** Client → server: clear this terminal's output (the toolbar's "Clear
   *  output"). Same gate as input: subscribed, and holding the session's baton. */
  TERMINAL_CLEAR: 'terminal_clear',
  /** Server → every subscriber: the terminal's replay ring was just emptied;
   *  clear the screen and scrollback at this point of the output stream. */
  TERMINAL_CLEARED: 'terminal_cleared',
  /** Server -> clients: a session's shared prompt queue changed. Carries the
   *  full items + automation so a receiver needs no follow-up fetch, plus the
   *  originating device id so the sender can ignore its own echo. */
  QUEUE_UPDATE: 'queue_update',
  /** Server -> clients: one queue item's mark changed (being sent, or not taken). Small: the whole list, which can
   *  carry megabytes of photos, stays home. Gated like queue_update. */
  QUEUE_ITEM: 'queue_item',
  /** The prompt queue sent a prompt (AASC-20): the CONVERSATION badge record, per session. */
  QUEUE_SENT: 'queue_sent',
  /** Server -> clients: a session's transcript grew while a phone reads its chat (Oct 22 2026).
   *  Carries only the `sessionId`: the cue to re-read, gated like queue_update. */
  CHAT_GREW: 'chat_grew',
  /** Server -> remote clients: how many sessions are not shared with them now (the snapshot's `hiddenCount`, Dec 29 2026).
   *  Only the number, sent when it changes. */
  HIDDEN_COUNT: 'hidden_count',
  /** The agenda changed (Dec 2026): a cue to re-read it, with no task text in it. */
  AGENDA_UPDATE: 'agenda_update',
  /** The saved-prompt library changed (AASC-20): the whole list with its revision. */
  SNIPPETS_UPDATE: 'snippets_update',
  /** The Mac's room list changed (AASC-20): the whole list, cut per device for
   *  what it may see (server/roomsMirror.ts), with its revision. */
  ROOMS_UPDATE: 'rooms_update',
  /** Server -> the workspace writer only: a room change another device asked
   *  for (POST /api/rooms/ops), for the writer to apply with its room store. */
  ROOM_OP: 'room_op',
  /** Server -> clients: an agent CLI's update moved on (Settings ▸ ADVANCED ▸ Agent CLIs, Oct 25 2026).
   *  Carries that CLI's whole version info; not about a session, so every device gets it. */
  CLI_UPDATE: 'cli_update',
  /** Server -> this Mac's own windows only: the live central sessions (server/mcp/http.ts), the whole
   *  list with no token in it. Never sent to a remote device: the rows name session ids. */
  CENTRALS_UPDATE: 'centrals_update',
  /** Server -> this Mac's own windows only: a new row of a central's activity log (every write a central
   *  made, every refusal of one, every change of a task it handed out). One row, no token in it. */
  MCP_ACTIVITY,
  /** Server -> this Mac's own windows only: a task a central handed a session changed state. A view with
   *  no answer, prompt key or terminal id. */
  MCP_TASK_UPDATE,
  /** Server -> this Mac's own windows only: a central's tool asked the person (server/mcp/confirm.ts). The card's
   *  view: its card id, AASC's summary, the detail; never the central's confirmId, the arguments or a token. */
  MCP_CONFIRM,
  /** Server -> this Mac's own windows only: a confirmation was answered, expired or withdrawn (its card id). */
  MCP_CONFIRM_RESOLVED,
  /** Server -> paired phones only: a card a phone may answer (P5-15, server/mcp/phoneConfirmRoutes.ts), sent only when
   *  the central's card and its target are shared. The same view the Mac gets; never a confirmId or the arguments. */
  MCP_PHONE_CONFIRM,
  /** Server -> paired phones only: a phone-answerable card was answered, expired or withdrawn (its card id). */
  MCP_PHONE_CONFIRM_RESOLVED,
  UPDATE_QUEUE_COUNT: 'update_queue_count',
  CLEAR_BROWSER_DB: 'clearBrowserDb',
  // Multi-device coordination
  PRESENCE_UPDATE: 'presence_update',
  CONTROL_REQUESTED: 'control_requested',
  CONTROL_DENIED: 'control_denied',
} as const;

// Session sources
export const SESSION_SOURCE = {
  SSH: 'ssh',
  VSCODE: 'vscode',
  JETBRAINS: 'jetbrains',
  ITERM: 'iterm',
  WARP: 'warp',
  KITTY: 'kitty',
  GHOSTTY: 'ghostty',
  ALACRITTY: 'alacritty',
  WEZTERM: 'wezterm',
  HYPER: 'hyper',
  TERMINAL: 'terminal',
  TMUX: 'tmux',
  UNKNOWN: 'unknown',
} as const;
