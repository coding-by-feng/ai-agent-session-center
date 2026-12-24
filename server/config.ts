// config.ts — Extracted session status & approval detection configuration
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { config as serverConfig } from './serverConfig.js';
import type { ToolCategory } from '../src/types/settings.js';

// ---- Tool Categories for Approval Detection ----
// When PreToolUse fires, we start a timer. If PostToolUse doesn't arrive
// within the timeout, the tool is likely pending user interaction.
// NOTE: PermissionRequest event (when available at medium+ density) provides
// a direct signal for approval-needed state, replacing the timeout heuristic.

export const TOOL_CATEGORIES: Record<ToolCategory, string[]> = {
  // Tools that complete instantly when auto-approved (3s timeout)
  fast: ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'NotebookEdit'],
  // Tools that ALWAYS require user interaction — not approval, but input (3s timeout)
  userInput: ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'],
  // Tools that can be slow but not minutes-slow (15s timeout)
  medium: ['WebFetch', 'WebSearch'],
  // Tools that can run for minutes but still need approval detection (8s timeout).
  // Tradeoff: auto-approved long-running commands (npm install, builds) will
  // briefly show as "approval" after 8s until PostToolUse clears it.
  slow: ['Bash', 'Task'],
};

export const TOOL_TIMEOUTS: Record<ToolCategory, number> = {
  fast: 3000,
  userInput: 3000,
  medium: 15000,
  slow: 8000,
};

// Status to set when each category's timeout fires
export const WAITING_REASONS: Record<ToolCategory, string> = {
  fast: 'approval',     // "NEEDS YOUR APPROVAL"
  userInput: 'input',   // "WAITING FOR YOUR ANSWER"
  medium: 'approval',   // "NEEDS YOUR APPROVAL"
  slow: 'approval',     // "NEEDS YOUR APPROVAL"
};

// Human-readable labels for waitingDetail per category
export const WAITING_LABELS: Record<string, (toolName: string, detail: string) => string> = {
  approval: (toolName: string, detail: string) =>
    detail ? `Approve ${toolName}: ${detail}` : `Approve ${toolName}`,
  input: (toolName: string, _detail: string) => {
    if (toolName === 'AskUserQuestion') return 'Waiting for your answer';
    if (toolName === 'EnterPlanMode') return 'Review plan mode request';
    if (toolName === 'ExitPlanMode') return 'Review plan';
    return `Waiting for input on ${toolName}`;
  },
};

// ---- Auto-Idle Timeouts ----
// Sessions transition to idle/waiting if no activity for these durations (ms)
export const AUTO_IDLE_TIMEOUTS: Record<string, number> = {
  // prompting -> waiting after this much hook AND terminal silence: a prompt
  // that never ran (e.g. blocked by a UserPromptSubmit hook). Not a user cancel
  // — sessionStore ends that turn from the transcript. A live turn keeps
  // printing, so it is left alone for as long as it prints (see autoIdleManager).
  prompting: 30_000,
  waiting: 300_000,     // waiting -> idle (5 min)
  // working -> idle is a pure SAFETY NET for a crashed/abandoned tool whose
  // Stop/PostToolUse hook was lost. A genuinely busy agent can think (or run a
  // single long tool) for minutes WITHOUT emitting any hook event — in the
  // Electron app the server never sees the streaming terminal output — so a
  // short timeout here mislabels a running session as green "Idle". Keep the
  // transition (the chain gate depends on decayed-idle NOT counting as a Stop
  // signal) but make it patient: 15 min covers real long turns.
  working: 900_000,     // working -> idle (15 min safety net)
  approval: 600_000,    // approval -> idle (10 min safety net)
  input: 600_000,       // input -> idle (10 min safety net)
};

// ---- Process Liveness Check ----
// How often to check if session PIDs are still alive (ms).
// When a user closes VS Code, JetBrains, or terminal abruptly, the SessionEnd
// hook never fires. This monitor detects dead processes and auto-ends sessions.
export const PROCESS_CHECK_INTERVAL: number = serverConfig.processCheckInterval || 15_000;

// ---- Animation State Mappings ----
export const STATUS_ANIMATIONS: Record<string, { animationState: string; emote: string | null }> = {
  idle:      { animationState: 'Idle',    emote: null },
  prompting: { animationState: 'Walking', emote: 'Wave' },
  working:   { animationState: 'Running', emote: null },
  approval:  { animationState: 'Waiting', emote: null },
  input:     { animationState: 'Waiting', emote: null },
  waiting:   { animationState: 'Waiting', emote: 'ThumbsUp' },
  ended:     { animationState: 'Death',   emote: null },
};

// ---- Precomputed Tool -> Category Lookup ----
// Built once at import time for O(1) lookups in hot path
const _toolToCategory = new Map<string, ToolCategory>();
for (const [category, tools] of Object.entries(TOOL_CATEGORIES)) {
  for (const tool of tools) {
    _toolToCategory.set(tool, category as ToolCategory);
  }
}

/**
 * Get the category for a tool name.
 * @returns 'fast' | 'userInput' | 'medium' | 'slow' | null (no timeout)
 */
export function getToolCategory(toolName: string): ToolCategory | null {
  return _toolToCategory.get(toolName) || null;
}

/**
 * Get the approval/input timeout for a tool, or 0 if no detection applies.
 */
export function getToolTimeout(toolName: string): number {
  const cat = getToolCategory(toolName);
  return cat ? (TOOL_TIMEOUTS[cat] || 0) : 0;
}

/**
 * Get the waiting status to set when a tool's timeout fires.
 * @returns 'approval' | 'input' | null
 */
export function getWaitingStatus(toolName: string): string | null {
  const cat = getToolCategory(toolName);
  return cat ? (WAITING_REASONS[cat] || null) : null;
}

/**
 * Get the human-readable waitingDetail label for a tool.
 */
export function getWaitingLabel(toolName: string, detail: string): string | null {
  const cat = getToolCategory(toolName);
  if (!cat) return null;
  const status = WAITING_REASONS[cat];
  const labelFn = WAITING_LABELS[status];
  return labelFn ? labelFn(toolName, detail) : null;
}

// ---- Permission Flag Reconstruction ----

/**
 * Reconstruct Claude CLI permission flags from permissionMode if not already present
 * in the base command. This is a fallback for when startupCommand wasn't captured
 * (e.g. jq not installed, PID detection failed) or when restoring from workspace snapshot.
 *
 * Known permissionMode values from Claude Code:
 * - "default" / "plan" → no extra flags
 * - "bypassPermissions" / "dangerously_skip_permissions" → --dangerously-skip-permissions
 * - "auto-edit" / "auto_edit" → --permission-mode auto-edit (or "auto-accept edits")
 * - "full-auto" / "full_auto" → --permission-mode full-auto (or --yolo)
 *
 * The regex-based approach ensures we don't double-add flags already in the command.
 *
 * The recorded mode wins over the flags of a stored line (Dec 24 2026): a session started in Bypass and then lowered must
 * not come back in Bypass. It may still be switched to again (`--allow-…`), as before the relaunch.
 */
const CLAUDE_MODES: Readonly<Record<string, string>> = {
  default: 'default', manual: 'default', acceptedits: 'acceptEdits', auto: 'auto', plan: 'plan', dontask: 'dontAsk',
};
const BYPASS_FLAG_RE = /(^|\s)--dangerously-skip-permissions(?=\s|$)/gu;
const MODE_FLAG_RE = /\s+--permission-mode(?:\s+|=)\S+/u;

export function reconstructPermissionFlags(baseCmd: string, permissionMode?: string | null): string {
  if (!permissionMode) return baseCmd;

  const mode = permissionMode.toLowerCase().replace(/[_\s]+/g, '-');

  // --dangerously-skip-permissions (bypass, skip, dangerously, yolo)
  if (/bypass|dangerously|skip|yolo/.test(mode)) {
    if (!baseCmd.includes('--dangerously-skip-permissions')) {
      return `${baseCmd} --dangerously-skip-permissions`;
    }
    return baseCmd;
  }

  const named = CLAUDE_MODES[mode.replace(/-/g, '')];
  const lowered = named ? baseCmd.replace(BYPASS_FLAG_RE, '$1--allow-dangerously-skip-permissions') : baseCmd;
  if (named && (lowered !== baseCmd || MODE_FLAG_RE.test(baseCmd))) {
    return `${lowered.replace(MODE_FLAG_RE, '')} --permission-mode ${named}`;
  }

  // --permission-mode <value> variants
  // Already has a --permission-mode flag → don't add
  if (/--permission-mode/.test(baseCmd)) return baseCmd;

  if (/full-?auto/.test(mode)) {
    return `${baseCmd} --permission-mode full-auto`;
  }
  if (/auto-?edit/.test(mode)) {
    return `${baseCmd} --permission-mode auto-edit`;
  }

  // "default", "plan", or unknown → no flag needed
  return baseCmd;
}

/**
 * Effort levels accepted by Claude Code's `--effort` launch flag. `ultracode` is
 * NOT in this set — it is a menu-only level (xhigh effort + standing multi-agent
 * permission) and the flag silently falls back to the default when given it.
 * Instead, ultracode launches at its valid base level `--effort xhigh` (see
 * `applyClaudeLaunchFlags`) and is upgraded to true ultracode via a post-startup
 * `/effort ultracode` slash command (see sshManager auto-inject).
 */
export const FLAG_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * Safe charset for a CLI `--model` value — mirrors the `model` field in the
 * session-creation Zod schema (`apiRouter.ts`). The value is interpolated
 * **unquoted** into the `--model` launch flag, so anything outside this set is a
 * shell-injection / glob hazard.
 */
const SAFE_MODEL_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * Recover the model id a launch command pins via `--model <id>` / `--model=<id>`
 * / `-m <id>`, or `''` when the command carries none.
 *
 * Exists so callers can derive a model for a CLI that never sends hooks WITHOUT
 * falling back to stamping the whole command into `Session.model`. That fallback
 * produced live sessions whose model was
 * `/opt/homebrew/…/bin/codex --dangerously-bypass-approvals-and-sandbox`, which
 * renders as a multi-line wall of path in the session card's model slot, would be
 * re-emitted as an unquoted `--model <whole command>` by
 * {@link applyClaudeLaunchFlags} on fork/resume/clone, and is silently dropped by
 * `buildSnapshot`'s safe-charset filter (losing the user's pinned model on
 * restore). The extracted value still goes through {@link sanitizeModelId}, so a
 * path, a following flag, or a bracket-contaminated token yields `''` rather than
 * a hazard.
 */
export function extractModelFromCommand(command: string | null | undefined): string {
  const match = (command || '').match(/(?:^|\s)(?:--model|-m)(?:=|\s+)("[^"]*"|'[^']*'|\S+)/);
  if (!match) return '';
  const value = match[1].replace(/^["']|["']$/g, '');
  // `--model --yolo` means no model was supplied; a real id never starts with a
  // dash, and the safe charset alone would happily accept the next flag.
  if (value.startsWith('-')) return '';
  return sanitizeModelId(value);
}

/**
 * Clean a possibly-contaminated model id before it is interpolated into a
 * launch command. Forks/popups inherit `origin.model`, and an older session can
 * carry a model polluted with a stripped ANSI bold escape (e.g.
 * `claude-opus-4-8[1m]`, captured from a bold-rendered model id with the ESC
 * byte lost) or a real `\x1b[1m…\x1b[0m` wrapper / trailing newline. Left as-is,
 * `--model claude-opus-4-8[1m]` reaches the shell unquoted and zsh treats
 * `[1m]` as a glob → "no matches found" → the launch fails.
 *
 * Strips real ANSI escapes and their ESC-stripped SGR leftovers, collapses to
 * the first whitespace-delimited token, and returns it only if it matches the
 * safe charset — otherwise `''` (caller drops the flag and the CLI uses its
 * default model).
 */
export function sanitizeModelId(model: string | null | undefined): string {
  if (!model) return '';
  const cleaned = model
    // Real ANSI escape sequences (CSI + OSC).
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b\].*?(?:\x07|\x1b\\)/g, '')
    // ESC-stripped SGR leftovers: "[1m", "[0m]", "[1;32m" — a real model id
    // never contains a bracket, so these can be removed wholesale.
    .replace(/\[[0-9;]*[A-Za-z]\]?/g, '')
    // Drop control chars / trailing junk, then keep the first token.
    .trim()
    .split(/\s+/)[0] ?? '';
  return SAFE_MODEL_RE.test(cleaned) ? cleaned : '';
}

/**
 * Clean any `--model <value>` (or `--model=<value>`) token already baked into a
 * command string — e.g. a stored `startupCommand` reused by clone/resume/fork, or
 * one launched before {@link sanitizeModelId} existed. The value is recovered to a
 * safe token (`claude-opus-4-8[1m]` → `claude-opus-4-8`), or the flag is dropped
 * when nothing safe remains. Without this, a contaminated `--model` survives into
 * the launch command unquoted and zsh treats `[1m]` as a glob → the spawn fails.
 *
 * It also drops the status-line tap's `--settings` flag ({@link stripStatusLineTap}).
 * This is the one function every ingest of a stored command already passes through —
 * the hook's `ps` capture (`session.startupCommand`), a workspace import, and the start
 * of {@link applyClaudeLaunchFlags} — so a stored command can never carry the flag: it
 * is added again, correctly quoted, only when a launch line is typed.
 */
export function sanitizeModelInCommand(command: string): string {
  return stripStatusLineTap(command).replace(/\s*--model(?:=|\s+)(\S+)/g, (_full, value: string) => {
    const clean = sanitizeModelId(value);
    return clean ? ` --model ${clean}` : '';
  });
}

/**
 * Env defaults for every dashboard-spawned PTY that may run Claude Code.
 *
 * Claude Code ≥ 2.1.150 defaults to its "fullscreen" alt-screen renderer,
 * which enables xterm mouse tracking (DECSET 1000/1002/1003/1006). Inside the
 * dashboard's xterm.js terminals that captures every drag, so text selection —
 * and with it the select-to-translate/explain AI popup — stops working, and
 * scrollback-based features (bookmarks, find, REVIEW snapshots) degrade.
 * `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` is the official opt-out: it forces
 * the classic main-screen renderer (no alt screen, no mouse capture) and takes
 * precedence over the user's `tui` setting. External terminals are unaffected —
 * this only applies to PTYs the dashboard spawns.
 *
 * `DISABLE_AUTO_UPDATE=true` is for the shell, not Claude: oh-my-zsh's
 * "Would you like to update? [Y/n]" reads ONE key, and that key is the first
 * character of the launch line the dashboard types — `codex …` ran as `odex …`
 * ("command not found"). With it, oh-my-zsh skips its update check entirely
 * (its `disabled` mode). Not `DISABLE_UPDATE_PROMPT`: that one means `auto`,
 * an unasked upgrade on the shell's start. A `zstyle ':omz:update' mode` in the
 * user's .zshrc still wins.
 */
export const CLAUDE_TUI_ENV_DEFAULTS: Record<string, string> = {
  CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1',
  DISABLE_AUTO_UPDATE: 'true',
  // Claude's next-prompt suggestion feeds the app's input boxes (promptSuggestionCapture.ts). Claude
  // backs off ("Showing fewer prompt suggestions") after a run it counts as unused, and one taken
  // from the app is typed into the PTY, so it reads as unused. "true" turns the back-off off.
  CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'true',
};

/**
 * Return a new env with CLAUDE_TUI_ENV_DEFAULTS applied for keys not already
 * present. A pre-existing value (e.g. a user exporting
 * CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=0 to opt back into fullscreen) wins.
 */
export function withClaudeTuiEnvDefaults(env: Record<string, string>): Record<string, string> {
  const defaults = Object.fromEntries(
    Object.entries(CLAUDE_TUI_ENV_DEFAULTS).filter(([key]) => !(key in env)),
  );
  return { ...env, ...defaults };
}

/**
 * Env markers a Claude Code session exports into its child processes. They must
 * be removed from every PTY the dashboard spawns, because a dashboard terminal
 * is a NEW top-level session — not a child of whatever launched the app.
 *
 * `CLAUDE_CODE_CHILD_SESSION` is the load-bearing one: Claude Code ≥ 2.1.x reads
 * an inherited marker as "I am a nested child/subagent session" and DISABLES
 * transcript persistence ("⚠ Transcript saving is off — inherited
 * CLAUDE_CODE_CHILD_SESSION marker"). No `~/.claude/projects/<enc>/<id>.jsonl`
 * is written, so every later `claude --resume <id>` / `--fork-session` dies with
 * "No conversation found with session ID: <id>" — the AI popup's fork lands on a
 * dead shell, workspace restore silently starts fresh instead of resuming, and
 * the Conversation tab / translate-answer have nothing to read. The app inherits
 * the marker whenever it is started from inside a Claude Code session, i.e. the
 * normal dev loop (an agent running `npm run electron:build`, `npm run dev`, or
 * `open`ing the built app), which is why this fails invisibly in development but
 * not for a Finder launch.
 *
 * `CLAUDE_CODE_SESSION_ID` is dropped for the same ownership reason: a spawned
 * agent must never advertise its launcher's session id. Entrypoint/execpath
 * describe the parent process, and the child recomputes both on startup.
 *
 * Deliberately NOT stripped: credentials (`ANTHROPIC_API_KEY`, …), config-dir
 * overrides (`CLAUDE_CONFIG_DIR`), user feature flags, and
 * `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN` (see CLAUDE_TUI_ENV_DEFAULTS).
 */
export const INHERITED_CLAUDE_SESSION_ENV_KEYS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
] as const;

/**
 * The server's own identity, which a spawned terminal must not inherit either: `npm start` typed in
 * a dashboard terminal would otherwise start as headless (AASC_HEADLESS), never free its port
 * (AASC_NO_PORT_KILL), read a test hook queue (AASC_TEST_QUEUE_DIR), or open this server's data
 * folder, where the folder lock refuses it (APP_USER_DATA, set by Electron and aasc-server). No child
 * the server spawns reads any of them: hooks, the status-line tap, centrals and CLI updates don't.
 */
export const INHERITED_SERVER_ENV_KEYS = [
  'AASC_HEADLESS',
  'AASC_NO_PORT_KILL',
  'AASC_TEST_QUEUE_DIR',
  'APP_USER_DATA',
] as const;

/**
 * Return a new env without the launching Claude Code session's markers and the
 * server's own (and without unset keys, so the result is a plain string env for
 * node-pty).
 */
export function stripInheritedClaudeSessionEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const stripped = new Set<string>([...INHERITED_CLAUDE_SESSION_ENV_KEYS, ...INHERITED_SERVER_ENV_KEYS]);
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !stripped.has(entry[0]),
    ),
  );
}

/** Codex's `model_reasoning_effort` levels the dashboard passes on (no Claude-only `max`). */
const CODEX_EFFORT_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

// A flag's value is never another flag: `codex --model --yolo` must keep `--yolo`.
const CLAUDE_MODEL_FLAG_RE = /\s+--model(?:=\S*|\s+(?!-)\S+|(?=\s|$))/g;
const CLAUDE_EFFORT_FLAG_RE = /\s+--effort(?:=\S*|\s+(?!-)\S+|(?=\s|$))/g;
const CODEX_MODEL_FLAG_RE = /\s+(?:--model|-m)(?:=\S*|\s+(?!-)\S+|(?=\s|$))/g;
const CODEX_EFFORT_FLAG_RE =
  /\s+(?:-c|--config)(?:=|\s+)(?:'model_reasoning_effort=[^']*'|"model_reasoning_effort=(?:[^"\\]|\\.)*"|model_reasoning_effort=\S+)/g;

export interface LaunchFlagOptions {
  /**
   * The given model/effort replace the ones the command already carries. For resume /
   * fork / clone: their stored command is the live CLI's `ps` args, so it still holds
   * the flags the session was LAUNCHED with, while `model` / `effortLevel` follow the
   * session's latest `/model` and `/effort`. A baked model with no valid replacement
   * is kept; a baked effort is always dropped first — no effort means the model's own
   * saved level (an effort the CLI reported as unknown must not fall back to it).
   */
  replace?: boolean;
}

/**
 * Append supported launch flags before the first prompt runs: Claude receives
 * `--model` + `--effort`, while Codex receives `--model` + a
 * `model_reasoning_effort` config override. The historical function name is
 * retained because it is used across create/resume/fork flows. Flags are inserted
 * after the leading CLI token and skipped when already set, unless
 * `options.replace` asks for the given values to win.
 */
export function applyClaudeLaunchFlags(
  command: string,
  model?: string | null,
  effortLevel?: string | null,
  options: LaunchFlagOptions = {},
): string {
  const codexMatch = command.match(/^(?:\S*\/)?codex\b/);
  if (codexMatch) {
    const safeModel = sanitizeModelId(model);
    const codexEffort = effortLevel && CODEX_EFFORT_LEVELS.has(effortLevel) ? effortLevel : '';
    let cleaned = sanitizeModelInCommand(command);
    if (options.replace && safeModel) cleaned = cleaned.replace(CODEX_MODEL_FLAG_RE, '');
    if (options.replace) cleaned = cleaned.replace(CODEX_EFFORT_FLAG_RE, '');
    const flags: string[] = [];
    if (safeModel && !/(?:^|\s)(?:--model(?:=|\s)|-m(?:=|\s))/.test(cleaned)) flags.push(`--model ${safeModel}`);
    if (codexEffort && !/model_reasoning_effort/.test(cleaned)) {
      flags.push(`-c 'model_reasoning_effort="${codexEffort}"'`);
    }
    if (flags.length === 0) return cleaned;
    return cleaned.replace(codexMatch[0], `${codexMatch[0]} ${flags.join(' ')}`);
  }
  if (!command.startsWith('claude')) return command;
  // First scrub any contaminated --model already present in the command (clone /
  // resume / fork reuse the stored startupCommand), then add flags only if still
  // missing — so a baked-in `claude-opus-4-8[1m]` can't reach the unquoted flag.
  let cleaned = sanitizeModelInCommand(command);
  const safeModel = sanitizeModelId(model);
  // ultracode can't be an --effort value; launch at its base (xhigh) so effort is
  // still a real CLI parameter, then /effort ultracode upgrades it once ready.
  const flagEffort = effortLevel === 'ultracode' ? 'xhigh' : effortLevel;
  const validEffort = flagEffort && FLAG_EFFORT_LEVELS.has(flagEffort) ? flagEffort : '';
  if (options.replace && safeModel) cleaned = cleaned.replace(CLAUDE_MODEL_FLAG_RE, '');
  if (options.replace) cleaned = cleaned.replace(CLAUDE_EFFORT_FLAG_RE, '');
  const flags: string[] = [];
  if (safeModel && !/--model\b/.test(cleaned)) flags.push(`--model ${safeModel}`);
  if (validEffort && !/--effort\b/.test(cleaned)) flags.push(`--effort ${validEffort}`);
  if (flags.length === 0) return cleaned;
  return cleaned.replace(/^claude\b/, `claude ${flags.join(' ')}`);
}

// ---------------------------------------------------------------------------
// Status-line tap — how the dashboard learns Claude's plan limits
// ---------------------------------------------------------------------------

/**
 * Where hooks/dashboard-statusline.sh is installed (server/hookInstaller.js). Claude
 * runs a status-line command through a shell, which expands the `~`.
 */
export const STATUS_LINE_TAP_COMMAND = '~/.claude/hooks/dashboard-statusline.sh';
const STATUS_LINE_TAP_SCRIPT = 'dashboard-statusline.sh';

/**
 * The settings a launch is given so Claude pipes its status JSON — the only place it
 * reports plan limits — to the tap. Inline JSON rather than a settings file, so a launch
 * can never fail on a missing file. It holds no space and no single quote: it is typed
 * inside single quotes, and `ps` shows it bare (see {@link stripStatusLineTap}).
 */
export const STATUS_LINE_TAP_SETTINGS = JSON.stringify({
  statusLine: { type: 'command', command: STATUS_LINE_TAP_COMMAND },
});

export const STATUS_LINE_TAP_FLAG = ` --settings '${STATUS_LINE_TAP_SETTINGS}'`;

/**
 * The opt-out. The tap replaces a session's own status line (it chains to it), which is a
 * change to how someone's Claude looks and runs; `AASC_DISABLE_STATUSLINE_TAP=1` in the
 * dashboard's environment launches Claude exactly as before and the plan-usage chip shows
 * only what the Codex/other sessions report. Only an explicit `1` counts: an empty or `0`
 * must not switch off something the user did not mean to.
 */
export function isStatusLineTapEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AASC_DISABLE_STATUSLINE_TAP !== '1';
}

/** The tap script is only synced once the hooks are installed; a launch must not name a script that is not there. */
export function isStatusLineTapInstalled(home: string = homedir()): boolean {
  return existsSync(join(home, '.claude', 'hooks', STATUS_LINE_TAP_SCRIPT));
}

const STATUS_LINE_TAP_MARKER = 'dashboard-statusline';

/**
 * Every spelling the tap's settings flag can take in a stored command: the quoted flag as
 * typed, the bare JSON the hook's `ps` capture shows (the shell has eaten the quotes),
 * a double-quoted form, and a settings-file path. All name the script, which is what
 * identifies them — a user's own `--settings` never contains it.
 */
const STATUS_LINE_TAP_FLAG_RE = new RegExp(
  String.raw`\s*--settings(?:=|\s+)(?:'[^']*${STATUS_LINE_TAP_MARKER}[^']*'|"(?:[^"\\]|\\.)*${STATUS_LINE_TAP_MARKER}(?:[^"\\]|\\.)*"|\S*${STATUS_LINE_TAP_MARKER}\S*)`,
  'g',
);

/**
 * Remove the tap's `--settings` flag from a command. The flag must never be stored:
 * the hook records `ps -o args=` as the session's `startupCommand`, where the JSON has
 * lost its quotes, and replayed into a shell it is brace-expanded into garbage — a
 * resume that cannot start. A user's own `--settings` is left alone.
 */
export function stripStatusLineTap(command: string): string {
  return command.replace(STATUS_LINE_TAP_FLAG_RE, '');
}

export interface ShellWord {
  start: number;
  end: number;
}

/**
 * Split a shell line into its simple commands, each a list of words. Only as much shell
 * as the launch lines this server builds need: quotes, backslash escapes, and the
 * separators `; & | ( )` and newline. A quoted `claude` (a session title is untrusted
 * text) is part of a word, never a command.
 */
export function simpleCommands(line: string): ShellWord[][] {
  const commands: ShellWord[][] = [[]];
  let wordStart = -1;
  let quote: '"' | "'" | null = null;

  const endWord = (at: number): void => {
    if (wordStart < 0) return;
    commands[commands.length - 1].push({ start: wordStart, end: at });
    wordStart = -1;
  };
  const startCommand = (): void => {
    if (commands[commands.length - 1].length > 0) commands.push([]);
  };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i++; // an escaped character inside double quotes
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') {
      if (wordStart < 0) wordStart = i;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (wordStart < 0) wordStart = i;
      quote = ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      endWord(i);
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')') {
      endWord(i);
      startCommand();
      continue;
    }
    if (wordStart < 0) wordStart = i;
  }
  endWord(line.length);
  return commands;
}

/**
 * Point every `claude` command on a launch line at the status-line tap:
 * `claude --model opus` → `claude --settings '<json>' --model opus`.
 *
 * Works on a whole line, not just a command — a resume is typed as
 * `claude … --resume 'id' || claude …`, after a `cd … &&` on remote hosts, and ends in the
 * carriage return that submits it — and decides per command, so each half of a fallback is
 * tapped. It leaves alone anything that is not a bare `claude` (the same rule as
 * {@link applyClaudeLaunchFlags}: Codex, a path to claude, `echo claude`), a command that
 * already has a `--settings` of the user's own, and everything on Windows (the tap is a
 * bash script). Idempotent.
 *
 * Call it only for the string about to be typed into a LOCAL terminal whose
 * {@link isStatusLineTapInstalled} is true, and never store the result.
 */
export function applyStatusLineTap(command: string): string {
  if (process.platform === 'win32') return command;
  let result = '';
  let copied = 0;
  for (const [first, ...args] of simpleCommands(command)) {
    if (!first || command.slice(first.start, first.end) !== 'claude') continue;
    if (args.some((w) => /^--settings(?:=|$)/.test(command.slice(w.start, w.end)))) continue;
    result += command.slice(copied, first.end) + STATUS_LINE_TAP_FLAG;
    copied = first.end;
  }
  return result + command.slice(copied);
}

/**
 * Newlines and control characters collapse to a single space. A raw newline in a
 * title would terminate the command line and turn the remainder into a SECOND
 * shell command; the rest are invisible junk in a terminal title.
 */
const CONTROL_CHARS_RE = /[\x00-\x1F\x7F]+/g;

/**
 * Quote a session title for a `-n "…"` argument.
 *
 * **The title is untrusted.** `buildAutoTitle` derives it from the first 60
 * characters of the user's first prompt (`makeShortTitle` does no shell
 * sanitizing), and workspace-snapshot import carries titles in from a shared
 * JSON file — so prompt text reaches a live shell here. Escaping only `"` (the
 * previous behaviour) left `$(…)`, backticks and `$VAR` fully live inside the
 * double quotes: a session titled ``a`id`b`` executed `id` on every resume,
 * clone, fork and pinned respawn.
 *
 * Inside double quotes the shell treats exactly four characters as special —
 * `\`, `$`, `` ` `` and `"`. **Backslash must be escaped first**, or escaping
 * `"` into `\"` would itself be re-escaped and could forge a quote break.
 *
 * Double quotes (rather than single) are deliberate: `stripClaudeSessionName`
 * and `extractSessionName` parse the `"…"` form, and single-quote escaping
 * (`'\''`) would break both round-trips for any title containing an apostrophe.
 */
function quoteSessionTitle(sessionTitle: string): string {
  const escaped = sessionTitle
    .replace(CONTROL_CHARS_RE, ' ')
    // An interactive zsh or bash expands `!` history references even inside
    // double quotes, and no escape works the same in both. The title is a
    // display name, so the full-width ！ stands in (titles are phone-editable).
    .replace(/!/g, '\uFF01')
    .replace(/[\\$`"]/g, (c) => `\\${c}`);
  return `"${escaped}"`;
}

/**
 * Append `-n "title"` to a Claude command for session naming, shell-quoting the
 * title (see `quoteSessionTitle`). Only applies to Claude CLI commands.
 *
 * When the command already carries a `-n`/`--name`, it is **replaced** rather
 * than left alone. The old code bailed out on any existing flag, which is what
 * made a malformed name permanent: one command containing an unquoted
 * `-n KTS Deployment` propagated through every later resume / clone / fork /
 * respawn unrepaired, and `claude` kept reading `Deployment` as a stray
 * positional argument (i.e. an initial prompt). Normalizing here means those
 * stored commands self-heal the next time they pass through.
 */
export function appendSessionName(command: string, sessionTitle?: string | null): string {
  // Only Claude CLI supports the -n flag.
  if (!command.startsWith('claude')) return command;
  const title = sessionTitle?.replace(CONTROL_CHARS_RE, ' ').trim();
  // No replacement title: leave whatever the command already has untouched.
  if (!title) return command;
  const stripped = stripClaudeSessionName(command).replace(STRAY_FORK_TITLE_RE, (_, quoted?: string) => quoted ?? '');
  return `${stripped} -n ${quoteSessionTitle(title)}`;
}

/**
 * One more word of an unquoted value (a title or prompt as `ps` prints it): anything but the next flag or `--`. A lone
 * `-` belongs to the value ("SMS - prod"), and so do `&&` and `||`: left behind, the rest of the title would run.
 */
export const LOOSE_WORD = String.raw`(?!--?[A-Za-z]|--(?:\s|$))\S+`;

/**
 * A fork's title loose in the command. Until Dec 24 2026 a resume dropped `--fork-session` together with the `-n`
 * after it, so `claude` read "Fork" as a prompt, and the broken line was stored and typed again on every restart.
 * Quoted arguments match first and are put back, so the cut never lands inside one.
 */
const STRAY_FORK_TITLE_RE = new RegExp(
  String.raw`('[^']*'|"(?:[^"\\]|\\.)*")|\s+Fork of(?:\s+${LOOSE_WORD})+`,
  'g',
);

/**
 * Strip `-n <value>` / `--name <value>` (and `=` form) from a Claude command,
 * along with its quoted-or-unquoted argument. Used when cloning/forking a
 * session so the new session can be given its own name (e.g. "Clone of X")
 * instead of inheriting the original session's `-n` flag.
 */
/**
 * The `-n`/`--name` flag plus its value. The double-quoted alternative accepts
 * backslash escapes (`(?:[^"\\]|\\.)*`) — a bare `[^"]*` stops at the first
 * `\"` produced by `quoteSessionTitle`, which would leave the tail of an
 * escaped title stranded in the command as loose shell words. The unquoted
 * alternative is kept only to parse LEGACY malformed commands.
 */
const SESSION_NAME_VALUE = String.raw`(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+(?:\s+${LOOSE_WORD})*))`;
const STRIP_SESSION_NAME_RE = new RegExp(
  String.raw`\s+(?:-n|--name)(?:\s+|=)` + SESSION_NAME_VALUE,
  'g',
);
const EXTRACT_SESSION_NAME_RE = new RegExp(
  String.raw`(?:-n|--name)(?:\s+|=)` + SESSION_NAME_VALUE,
);

export function stripClaudeSessionName(command: string): string {
  return command.replace(STRIP_SESSION_NAME_RE, '').trim();
}

/**
 * Extracts the session name from a `-n`/`--name` flag in a command string.
 * Handles quoted (single/double) and unquoted multi-word values.
 * Returns null when no name flag is present.
 */
export function extractSessionName(command: string): string | null {
  const m = command.match(EXTRACT_SESSION_NAME_RE);
  if (!m) return null;
  // Only the double-quoted branch carries backslash escapes — undo them so the
  // extracted title round-trips back through `appendSessionName` unchanged
  // (`buildResumeCommand` does exactly this strip → re-append on every resume).
  if (m[1] !== undefined) return m[1].replace(/\\(.)/g, '$1').trim() || null;
  return (m[2] ?? m[3] ?? '').trim() || null;
}
