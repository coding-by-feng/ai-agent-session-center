/**
 * API request/response types for AI Agent Session Center.
 * Covers all REST endpoints in apiRouter.
 */

import type { CentralLaunchRequest } from './central.js';
import type { SessionSource } from './session.js';
import type { TeamConfig } from './team.js';
import type { HookStats } from './websocket.js';
import type { TerminalInfo, TmuxSessionInfo, SshKeyInfo } from './terminal.js';

// ---------------------------------------------------------------------------
// Generic
// ---------------------------------------------------------------------------

export interface ApiResponse<T = unknown> {
  success?: boolean;
  ok?: boolean;
  error?: string;
  data?: T;
}

// ---------------------------------------------------------------------------
// Hook Stats (GET /api/hook-stats)
// ---------------------------------------------------------------------------

export type HookStatsResponse = HookStats;

// ---------------------------------------------------------------------------
// Hook Density (GET/POST /api/hooks/status, /api/hooks/install)
// ---------------------------------------------------------------------------

export type HookDensity = 'high' | 'medium' | 'low';

export interface HooksStatusResponse {
  installed: boolean;
  density: HookDensity | 'off' | 'custom';
  events: string[];
  enabledClis?: string[];
  clis?: Record<string, {
    installed: boolean;
    density: HookDensity | 'off' | 'custom';
    events: string[];
    legacyNotify?: boolean;
  }>;
}

export interface HooksInstallRequest {
  density: HookDensity;
  enabledClis?: Array<'claude' | 'codex' | 'opencode' | 'antigravity'>;
}

export interface HooksInstallResponse {
  ok: boolean;
  density: HookDensity;
  events: string[];
  output: string;
}

// ---------------------------------------------------------------------------
// MQ Stats (GET /api/mq-stats)
// ---------------------------------------------------------------------------

export interface MqStatsResponse {
  enabled: boolean;
  messagesProcessed?: number;
  errors?: number;
  lastOffset?: number;
  fileSize?: number;
}

// ---------------------------------------------------------------------------
// Reset (POST /api/reset)
// ---------------------------------------------------------------------------

export interface ResetResponse {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// Session Control
// ---------------------------------------------------------------------------

// POST /api/sessions/:id/kill
export interface KillSessionRequest {
  confirm: boolean;
}

export interface KillSessionResponse {
  ok: boolean;
  pid: number | null;
  source: SessionSource | string;
  /** Canonical ID after resolving any stale/re-keyed card ID. */
  sessionId?: string;
  /** Canonical managed terminal that owned the process before it was killed. */
  terminalId?: string | null;
  /** True when the terminal was closed without signaling a shared Codex host PID. */
  processShared?: boolean;
  /** Shared host PID deliberately left running for sibling Codex threads. */
  sharedProcessPid?: number | null;
  /** Sibling thread IDs returned when an unsafe terminal-less kill is rejected. */
  sharedSessionIds?: string[];
}

// PUT /api/sessions/:id/title
export interface UpdateTitleRequest {
  title: string;
}

// PUT /api/sessions/:id/accent-color
export interface UpdateAccentColorRequest {
  color: string;
}

// POST /api/sessions/:id/summarize
export interface SummarizeRequest {
  context: string;
  promptTemplate?: string;
  custom_prompt?: string;
}

export interface SummarizeResponse {
  ok: boolean;
  summary: string;
}

// POST /api/sessions/:id/resume
export interface ResumeSessionResponse {
  ok: boolean;
  terminalId: string;
  newTerminal?: boolean;
}

// DELETE /api/sessions/:id
export interface DeleteSessionResponse {
  ok: boolean;
  removed: boolean;
}

// GET /api/sessions/:id/source
export interface SessionSourceResponse {
  source: SessionSource | string;
}

// ---------------------------------------------------------------------------
// SSH / Terminals
// ---------------------------------------------------------------------------

/** SSH connection base config (shared between terminal and tmux requests) */
export interface SshConnectionConfig {
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  privateKeyPath?: string;
  authMethod?: 'key' | 'password';
  passphrase?: string;
}

// POST /api/terminals
export interface CreateTerminalRequest extends SshConnectionConfig {
  workingDir?: string;
  command?: string;
  apiKey?: string;
  tmuxSession?: string;
  useTmux?: boolean;
  sessionTitle?: string;
  enableOpsTerminal?: boolean;
  forceNew?: boolean;
  /** Answer 400 for a missing local folder instead of falling back to the home folder (the phone's form always sends it). */
  requireExistingDir?: boolean;
  /** Effort level to auto-apply after Claude Code starts (low/medium/high/xhigh/max/ultracode) */
  effortLevel?: string;
  /** Claude’s run mode, from a paired phone: its Mac adds the flag to the command (phoneProfile.ts). */
  permissionMode?: string;
  /** Model launch override for Claude or Codex. */
  model?: string;
  /** If set, run `/remote-control <name>` automatically after Claude Code starts. */
  remoteControlName?: string;
  /** Start it as a central session (server/mcp). This Mac only: the server answers 403 for another device. */
  central?: CentralLaunchRequest;
}

export interface CreateTerminalResponse {
  ok: boolean;
  terminalId: string;
}

// GET /api/claude/models — the installed Claude CLI's `/model` list
export interface ClaudeModelOption {
  /** What `--model` / `/model` takes: a tier alias (`opus`) or a full ID. */
  id: string;
  /** The model the ID means today (`opus` → `claude-opus-5-5`). */
  resolvedModel: string;
  displayName: string;
  description: string;
}

export interface ListClaudeModelsResponse {
  models: ClaudeModelOption[];
  refreshedAt: string;
  source: 'claude-cli' | 'memory-cache' | 'stale-memory-cache';
  stale: boolean;
}

// GET /api/codex/models
/** One reasoning level a Codex model offers (its `model/list` reply, Dec 10 2026). */
export interface CodexEffortOption {
  id: string;
  description: string;
}

export interface CodexModelOption {
  id: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  /** This model's own levels, in Codex's order; absent when Codex sends none (older CLIs). */
  efforts?: CodexEffortOption[];
  /** The level Codex uses for this model unless told otherwise. */
  defaultEffort?: string;
}

export interface ListCodexModelsResponse {
  models: CodexModelOption[];
  refreshedAt: string;
  source: 'codex-app-server' | 'memory-cache' | 'stale-memory-cache';
  stale: boolean;
}

/** A model OpenCode or Antigravity offers (server/agentModels.ts). */
export interface AgentModelOption {
  /** agy: the slug without its effort. OpenCode: `provider/id`. */
  id: string;
  label: string;
  /** OpenCode only: whose model it is. */
  provider?: string;
  /** The efforts this model takes, weakest first; empty when it has none. */
  efforts: string[];
}

// GET /api/sessions/:id/agent-models
export interface AgentModelsResponse {
  agent: 'opencode' | 'antigravity';
  models: AgentModelOption[];
  /** What the session runs now, or null when the agent doesn't say. */
  current: { model: string; effort: string | null } | null;
}

// GET /api/terminals
export interface ListTerminalsResponse {
  terminals: TerminalInfo[];
}

// GET /api/ssh-keys
export interface ListSshKeysResponse {
  keys: SshKeyInfo[];
}

// POST /api/tmux-sessions
export type TmuxSessionsRequest = SshConnectionConfig;

export interface TmuxSessionsResponse {
  sessions: TmuxSessionInfo[];
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

// GET /api/teams/:teamId/config
export interface TeamConfigResponse {
  teamName: string;
  config: TeamConfig | null;
}

// POST /api/teams/:teamId/members/:sessionId/terminal
export interface TeamMemberTerminalResponse {
  ok: boolean;
  terminalId: string;
  tmuxPaneId: string;
}

// ---------------------------------------------------------------------------
// DB / History
// ---------------------------------------------------------------------------

/** DB session row (from SQLite, different from in-memory Session) */
export interface DbSessionRow {
  id: string;
  project_path: string;
  project_name: string;
  title: string;
  model: string;
  status: string;
  source: string;
  label: string | null;
  summary: string | null;
  remark: string | null;
  team_id: string | null;
  team_role: string | null;
  character_model: string | null;
  accent_color: string | null;
  started_at: number | null;
  ended_at: number | null;
  last_activity_at: number | null;
  total_prompts: number;
  total_tool_calls: number;
  archived: number;
  /** When it was archived (Archive in the kill dialog); null/absent for any other session. */
  archived_at?: number | null;
  /** The room it was archived from, as JSON `{id,name,path}`; null when it was in no room. */
  archive_room?: string | null;
  /** 1 when it was shared with remote devices as it was archived (Dec 19 2026, plan D12); 0 or absent otherwise. */
  remote_visible?: number | null;
}

export interface DbPromptRow {
  id: number;
  session_id: string;
  text: string;
  timestamp: number;
}

export interface DbResponseRow {
  id: number;
  session_id: string;
  text_excerpt: string;
  timestamp: number;
}

export interface DbToolCallRow {
  id: number;
  session_id: string;
  tool_name: string;
  tool_input_summary: string;
  timestamp: number;
}

export interface DbEventRow {
  id: number;
  session_id: string;
  event_type: string;
  detail: string;
  timestamp: number;
}

export interface DbNoteRow {
  id: number;
  session_id: string;
  text: string;
  created_at: number;
  updated_at: number;
}

/** GET /api/db/sessions/:id — full session detail */
export interface SessionDetailResponse {
  session: DbSessionRow;
  prompts: DbPromptRow[];
  responses: DbResponseRow[];
  tool_calls: DbToolCallRow[];
  events: DbEventRow[];
  notes: DbNoteRow[];
}

/** GET /api/db/sessions — paginated session list */
export interface SessionSearchResponse {
  sessions: DbSessionRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** GET /api/db/sessions query parameters */
export interface SessionSearchParams {
  query?: string;
  project?: string;
  status?: string;
  dateFrom?: number;
  dateTo?: number;
  archived?: boolean | string | number;
  sortBy?: 'started_at' | 'last_activity_at' | 'project_name' | 'status' | 'total_prompts' | 'total_tool_calls';
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

/** GET /api/db/search — full-text search */
export interface FullTextSearchResult {
  session_id: string;
  project_name: string;
  type: 'prompt' | 'response';
  text: string;
  timestamp: number;
}

export interface FullTextSearchResponse {
  results: FullTextSearchResult[];
  total: number;
  page: number;
  pageSize: number;
}

// ---------------------------------------------------------------------------
// Prompt trace (GET /api/db/prompts) — the global record of every prompt sent
// ---------------------------------------------------------------------------

/**
 * Which prompts to include.
 *
 * ~10% of the rows in `prompts` were never typed by a human: the harness posts
 * `<task-notification>`, `<observed_from_primary_session>`, `<system-reminder>`
 * and friends through the same `UserPromptSubmit` hook. Every one of those
 * starts with `<`, which is what the `agent` facet keys off.
 *
 * - `mine`  — everything the human sent (prose + slash/`$` commands). Default.
 * - `cmd`   — only slash (`/…`) or Codex skill (`$…`) invocations.
 * - `agent` — only harness/agent-injected turns.
 * - `all`   — no filtering, blanks included.
 */
export type PromptKind = 'mine' | 'cmd' | 'agent' | 'all';

/** One prompt, joined to the session it was sent in. */
export interface PromptTraceRow {
  id: number;
  session_id: string;
  text: string;
  timestamp: number;
  /** Null when the session row is gone (LEFT JOIN — the prompt still counts). */
  project_name: string | null;
  project_path: string | null;
  session_title: string | null;
}

/** GET /api/db/prompts query parameters */
export interface PromptSearchParams {
  query?: string;
  /** Filter by `sessions.project_path`. */
  project?: string;
  /** Filter to a single session id. */
  session?: string;
  kind?: PromptKind;
  dateFrom?: number;
  dateTo?: number;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

/** GET /api/db/prompts — paginated prompt trace */
export interface PromptSearchResponse {
  prompts: PromptTraceRow[];
  total: number;
  page: number;
  pageSize: number;
}

/** POST /api/db/sessions/:id/notes */
export interface AddNoteRequest {
  text: string;
}
