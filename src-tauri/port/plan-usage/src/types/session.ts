

import type { SessionCentralMarker } from './central.js';
import type { AlertLevel } from '../lib/attention.js';

// ---------------------------------------------------------------------------
// Enums / Literal Unions
// ---------------------------------------------------------------------------


export type SessionStatus =
  | 'connecting'
  | 'idle'
  | 'prompting'
  | 'working'
  | 'approval'
  | 'input'
  | 'waiting'
  | 'ended';


export type AnimationState =
  | 'Idle'
  | 'Walking'
  | 'Running'
  | 'Waiting'
  | 'Death'
  | 'Dance';


export type Emote = 'Wave' | 'ThumbsUp' | 'Jump' | 'Yes' | null;


export type EventType =
  // Claude
  | 'SessionStart'
  | 'SessionEnd'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'PermissionRequest'
  | 'Stop'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'TeammateIdle'
  | 'TaskCompleted'
  | 'PreCompact'
  | 'PostCompact'
  | 'Notification'
  // Codex
  | 'agent-turn-complete';



export type SessionHookLevel = 'lite';

export type SessionSource =
  | 'ssh'
  | 'vscode'
  | 'jetbrains'
  | 'iterm'
  | 'warp'
  | 'kitty'
  | 'ghostty'
  | 'alacritty'
  | 'wezterm'
  | 'hyper'
  | 'terminal'
  | 'tmux'
  | 'unknown';

// ---------------------------------------------------------------------------
// Sub-Records
// ---------------------------------------------------------------------------


export interface PromptEntry {
  text: string;
  timestamp: number;
}


export interface SessionRecap {
  
  state: 'running' | 'done' | 'error';
  
  text?: string;
  
  error?: string;
  
  at: number;
  
  promptAt: number;
}


export interface ToolLogEntry {
  tool: string;
  input: string;
  timestamp: number;
  failed?: boolean;
  error?: string;
  
  detail?: string;
  
  agentId?: string;
}


export type SubagentRunStatus = 'working' | 'done' | 'ended';


export interface SubagentRun {
  agentId: string;
  
  agentType: string;
  
  description: string | null;
  
  descriptionConfirmed: boolean;
  status: SubagentRunStatus;
  startedAt: number;
  endedAt: number | null;
  lastActivityAt: number;
  toolCount: number;
  
  currentTool: string | null;
  
  currentTarget: string | null;
}


export interface BackgroundTask {
  id?: string;
  type?: string;
  status?: string;
  description?: string;
  agent_type?: string;
}


export interface ResponseEntry {
  text: string;
  timestamp: number;
}


export interface SessionEvent {
  type: string;
  timestamp: number;
  detail: string;
}


export interface SshConfig {
  host: string;
  port: number;
  username?: string;
  authMethod?: 'key' | 'password';
  privateKeyPath?: string;
  workingDir?: string;
  command?: string;
  
  autoConfirmTrust?: false;
}



export interface ArchivedSession {
  sessionId: string;
  startedAt: number;
  endedAt: number | null;
  promptHistory: PromptEntry[];
}

// ---------------------------------------------------------------------------
// Interruption (transient-failure detection)
// ---------------------------------------------------------------------------



export type FaultKind = 'api_error' | 'rate_limit' | 'network' | 'usage_limit';


export interface SessionInterruption {
  kind: FaultKind;
  
  line: string;
  detectedAt: number;
}



export interface BackgroundItem {
  id: string;
  
  type: string;
  
  status: string;
  description: string | null;
  
  command: string | null;
  
  firstSeenAt: number;
}

export interface BackgroundTasks {
  
  items: BackgroundItem[];
  
  agents: number;
  shells: number;
  activeShells: number;
  
  at: number;
}

export interface BtwAnswer {
  question: string;
  answer: string;
  
  at: number;
}


export interface PromptSuggestion {
  text: string;
  
  at: number;
}


export interface SessionCompacting {
  since: number;
  
  trigger: 'auto' | 'manual' | null;
}

// ---------------------------------------------------------------------------
// Waiting requests (AASC-43): what a waiting session is asking, structured
// ---------------------------------------------------------------------------


export interface PendingRequestOption {
  label: string;
  description?: string;
}


export interface PendingRequestQuestion {
  header?: string;
  question: string;
  options: PendingRequestOption[];
  
  multiSelect?: true;
}


export interface PendingRequest {
  
  id: string;
  kind: 'permission' | 'question' | 'plan';
  cli: 'claude' | 'codex';
  
  cliVersion?: string;
  
  tool: string;
  
  input?: unknown;
  
  inputTruncated?: boolean;
  
  options?: PendingRequestOption[];
  
  questions?: PendingRequestQuestion[];
  
  canType?: true;
  
  canAlwaysAllow?: true;
  
  toolUseId?: string;
  
  agentId?: string;
  
  ambiguous?: boolean;
  raisedAt: number;
  
  source: 'permission_request' | 'notification' | 'pre_tool_use' | 'timer';
}

// ---------------------------------------------------------------------------
// Plan usage (the CLI's subscription limits — what `/usage` and `/status` show)
// ---------------------------------------------------------------------------


export type PlanCli = 'claude' | 'codex';


export interface PlanUsageWindow {
  
  minutes: number;
  
  usedPercent: number;
  
  resetsAt: number | null;
}


export interface PlanUsage {
  cli: PlanCli;
  
  windows: PlanUsageWindow[];
  
  plan?: string;
  
  limitReached?: boolean;
  
  asOf: number;
}

// ---------------------------------------------------------------------------
// Core Session
// ---------------------------------------------------------------------------



export interface SessionRuntime {
  model?: string;
  modelAt?: number;
  
  launchModel?: string;
  launchModelAt?: number;
  effort?: string;
  effortAt?: number;
  
  effortSet?: boolean;
  
  modelKeptAt?: number;
  effortKeptAt?: number;
  
  context?: SessionContextUsage;
  contextAt?: number;
}

export interface SessionContextUsage {
  
  pct: number;
  
  size?: number;
  
  tokens?: number;
  
  estimated?: boolean;
  
  parts?: SessionContextParts;
}


export interface SessionUsageTotals {
  
  steps: number;
  
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}


export interface SessionUsageDetails {
  totals?: SessionUsageTotals;
  
  costUsd?: number;
  
  terminal?: { cols: number; rows: number };
}

export interface SessionContextParts {
  
  input?: number;
  
  cacheWrite?: number;
  
  cacheRead?: number;
  
  output?: number;
}

export interface Session {
  sessionId: string;
  status: SessionStatus;
  animationState: AnimationState;
  emote: Emote;

  // Project
  projectName: string;
  projectPath: string;
  title: string;
  summary?: string;
  
  recap?: SessionRecap;
  
  remark?: string;
  accentColor?: string;
  characterModel?: string;

  // Source / origin
  source: SessionSource | string;
  
  cliSource?: string;
  
  model: string;
  
  effortLevel?: string;
  
  runtime?: SessionRuntime;
  transcriptPath?: string;
  permissionMode?: string | null;

  // Timing
  startedAt: number;
  lastActivityAt: number;
  endedAt: number | null;

  // Prompt & tool tracking
  currentPrompt: string;
  promptHistory: PromptEntry[];
  toolUsage: Record<string, number>;
  totalToolCalls: number;
  toolLog: ToolLogEntry[];
  responseLog: ResponseEntry[];
  events: SessionEvent[];

  // Approval detection
  pendingTool: string | null;
  pendingToolDetail?: string | null;
  waitingDetail: string | null;

  
  interruption?: SessionInterruption | null;
  
  btwAnswers?: BtwAnswer[];
  
  promptSuggestion?: PromptSuggestion | null;
  
  compacting?: SessionCompacting | null;
  
  stopHooksSince?: number | null;
  
  approvalSource?: 'permission_request' | 'notification' | 'timer' | null;
  
  pendingRequest?: PendingRequest | null;

  
  planUsage?: PlanUsage | null;

  
  userCancelledAt?: number | null;

  
  pendingProceedAt?: number | null;

  // Subagents
  subagentCount: number;
  
  backgroundTaskCount?: number;
  
  backgroundTasks?: BackgroundTasks | null;
  lastSubagentName?: string;
  
  subagents?: SubagentRun[];

  // Team
  teamId?: string | null;
  teamRole?: 'leader' | 'member';
  parentSessionId?: string | null;
  isSubagent?: boolean;
  agentName?: string;
  agentType?: string;
  teamName?: string;
  agentColor?: string;
  tmuxPaneId?: string;
  backendType?: string;

  // Terminal / SSH linkage
  terminalId: string | null;
  opsTerminalId?: string | null;
  hadOpsTerminal?: boolean;
  lastTerminalId?: string | null;
  cachedPid: number | null;
  sshHost?: string;
  sshCommand?: string;
  sshConfig?: SshConfig;
  startupCommand?: string;

  // Resume / re-key
  replacesId?: string;
  
  launchResumeId?: string;
  previousSessions?: ArchivedSession[];
  isHistorical?: boolean;

  // Misc
  archived: number;
  queueCount: number;
  colorIndex?: number;
  muted?: boolean;
  pinned?: boolean;
  
  pinOrder?: number;
  
  asleepAt?: number;
  
  remoteVisible?: boolean;
  
  aiPopupEnabled?: boolean;
  
  alerted?: boolean;
  
  alertLevel?: AlertLevel;
  
  isFork?: boolean;
  
  isFloating?: boolean;
  
  originSessionId?: string;
  
  central?: SessionCentralMarker;
  
  handsOff?: boolean;
  
  hookLevel?: SessionHookLevel;
  
  startHeard?: boolean;
  
  isExternal?: boolean;
}

// ---------------------------------------------------------------------------
// Ring Buffer & Event Results
// ---------------------------------------------------------------------------


export interface BufferedEvent {
  seq: number;
  type: string;
  data: unknown;
  timestamp: number;
}


export interface HandleEventResult {
  session: Session;
  team?: import('./team.js').TeamSerialized;
}

// ---------------------------------------------------------------------------
// Pending Resume / Link helpers
// ---------------------------------------------------------------------------


export interface PendingResume {
  oldSessionId: string;
  timestamp: number;
}


export interface PendingLink {
  terminalId: string;
  host: string;
  createdAt: number;
  
  cli?: string;
}

// ---------------------------------------------------------------------------
// Snapshot (persistence across server restarts)
// ---------------------------------------------------------------------------


export interface SessionSnapshot {
  version: number;
  savedAt: number;
  eventSeq: number;
  mqOffset: number;
  sessions: Record<string, Session>;
  projectSessionCounters: Record<string, number>;
  pidToSession: Record<string, string>;
  pendingResume: Record<string, PendingResume>;
}
