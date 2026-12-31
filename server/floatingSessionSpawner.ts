/**
 * Spawn a floating "fork" session pre-loaded with a synthesized prompt.
 *
 * Reuses the existing fork mechanism (createTerminal + createTerminalSession +
 * writeWhenReady) — the only addition is building a prompt string from the
 * caller's mode + selection/file content and feeding it to the CLI as a
 * positional argument.
 *
 * Modes (prompt synthesis + labels live in ./floatingPrompt.ts):
 *   explain-learning             — explain the selected text in the learning lang
 *   explain-native               — explain the selected text in the native lang
 *   translate-selection-learning — direct translation of the selection → learning
 *   translate-selection-native   — direct translation of the selection → native
 *   translate-answer             — translate the origin's last assistant message → native
 *   translate-file               — translate the supplied file content → native
 *   custom                       — user's own instruction + the selection → fresh session
 *
 * For `translate-answer`, the previous assistant message is read from the
 * Claude transcript or the Codex rollout (server/extractPreviousAnswer.ts), and
 * for OpenCode and Antigravity from the card's own log.
 *
 * The popup runs the origin's own agent. OpenCode and Antigravity (Dec 29 2026)
 * take a prompt at launch but have no fork flag, so theirs is always a fresh
 * session on the agent's defaults, whatever `inheritContext` says.
 */
import { getSession, getSessionByTerminalId, createTerminalSession, resumableIdOf } from './sessionStore.js';
import { createTerminal, consumePendingLink, writeWhenReady, injectClaudeCommandsWhenReady } from './sshManager.js';
import { readClaudeLastAssistant, readCodexLastAssistant, resolveResumableClaudeSessionId } from './extractPreviousAnswer.js';
import { findCodexRollout } from './codexRollout.js';
import { reconstructPermissionFlags, applyClaudeLaunchFlags, sanitizeModelId } from './config.js';
import {
  buildPrompt,
  floatLabel,
  customFloatLabel,
  MAX_PROMPT_BYTES,
  type SpawnFloatingArgs,
} from './floatingPrompt.js';
import log from './logger.js';
import type { TerminalConfig } from '../src/types/terminal.js';
import type { Session } from '../src/types/session.js';
import { agentKindOfSession } from './agentCli.js';
import { agentKindInfo, withOpencodeStandalone, type AgentKind } from '../src/lib/agentKinds.js';

// Re-exported so existing importers (apiRouter) keep their import paths.
export type { FloatingMode, SpawnFloatingArgs } from './floatingPrompt.js';

export interface SpawnFloatingResult {
  terminalId: string;
  label: string;
}

function shellEscapeSingle(value: string): string {
  return value.replace(/'/g, `'"'"'`);
}

type CliKind = 'claude' | 'codex';

/** An answer in the card's log stops at this length (sessionStore.ts, on Stop): one that long lost its end. */
const LOGGED_ANSWER_CHARS = 2_000;

/** The last answer the card itself kept, saying so when its end is missing; null when there is none. */
function lastLoggedAnswer(session: Pick<Session, 'responseLog'>): string | null {
  const text = session.responseLog?.at(-1)?.text;
  if (!text) return null;
  return text.length >= LOGGED_ANSWER_CHARS ? `${text}\n\n[… the rest of this answer was cut off]` : text;
}

/** Sniff a CLI family from a launch command string (tolerates a leading path). */
function detectCliFromCommand(command: string | undefined | null): CliKind | null {
  const cmd = (command || '').toLowerCase().trim();
  if (/^(?:\S*\/)?codex(?:\s|$)/.test(cmd)) return 'codex';
  if (/^(?:\S*\/)?claude(?:\s|$)/.test(cmd)) return 'claude';
  return null;
}

/** Sniff a CLI family from a model id (e.g. gpt-5 → codex, opus → claude).
 *  Keyword set + order mirror the canonical client detector (src/lib/cliDetect.ts)
 *  to avoid backend/frontend divergence. */
function detectCliFromModel(model: string | undefined | null): CliKind | null {
  const m = (model || '').toLowerCase();
  if (!m) return null;
  if (m.includes('claude') || m.includes('opus') || m.includes('sonnet') || m.includes('haiku')) return 'claude';
  if (m.includes('gpt') || m.includes('codex') || m.includes('o1') || m.includes('o3') || m.includes('o4')) return 'codex';
  return null;
}

/**
 * Resolve which AI CLI an origin session is running so the popup spawns the same
 * one as its parent. Precedence mirrors the canonical client detector
 * (src/lib/cliDetect.ts):
 *   1. cliSource — authoritative (the codex hook sets it; inferCliSource fills it otherwise)
 *   2. launch command string
 *   3. model id
 * Falls back to 'claude' when nothing matches (the historical default).
 */
export function resolveOriginCli(origin: Pick<Session, 'cliSource' | 'startupCommand' | 'sshCommand' | 'sshConfig' | 'model'>): AgentKind {
  const explicit = (origin.cliSource || '').toLowerCase();
  if (explicit === 'claude' || explicit === 'codex') return explicit;
  const kind = agentKindOfSession(origin);
  if (kind === 'opencode' || kind === 'antigravity') return kind;
  return (
    detectCliFromCommand(origin.startupCommand || origin.sshCommand || origin.sshConfig?.command) ||
    detectCliFromModel(origin.model) ||
    'claude'
  );
}

export function buildLaunchCommand(cli: AgentKind, prompt: string, isRemote = false): string {
  const escaped = shellEscapeSingle(prompt);
  // This line is typed into a shell, past sshManager's launch hook, which gives a local OpenCode `--standalone`
  // (agentKinds.ts). Added to the bare word: read with the prompt, a "--server" in the selection would stop it.
  if (cli === 'opencode') return `${isRemote ? 'opencode' : withOpencodeStandalone('opencode')} --prompt '${escaped}'`;
  // Not `--prompt`: that is agy's print mode, which answers once and quits.
  if (cli === 'antigravity') return `agy --prompt-interactive '${escaped}'`;
  // Both Claude and Codex accept a positional prompt.
  return `${cli} '${escaped}'`;
}

/** Build a Claude/Codex fork-launch command that inherits the origin's history.
 *  - If `originSessionId` looks like a real CLI session id, pin to it.
 *  - Otherwise (e.g. dashboard `term-…` placeholder), fork the most recent
 *    session in the cwd.
 */
export function buildForkCommand(cli: 'claude' | 'codex', originSessionId: string, prompt: string): string {
  const escapedPrompt = shellEscapeSingle(prompt);
  const isInternalId = originSessionId.startsWith('term-');
  const safeId = /^[a-zA-Z0-9_\-]+$/.test(originSessionId) ? originSessionId : '';
  if (cli === 'codex') {
    if (safeId && !isInternalId) {
      return `codex fork '${safeId}' '${escapedPrompt}'`;
    }
    return `codex fork --last '${escapedPrompt}'`;
  }
  if (safeId && !isInternalId) {
    return `claude --resume '${safeId}' --fork-session '${escapedPrompt}'`;
  }
  return `claude --continue --fork-session '${escapedPrompt}'`;
}

/**
 * Build a new floating terminal session pre-loaded with the synthesized prompt.
 *
 * Throws on bad input (missing origin, bad mode payload, prompt too large) — the
 * caller is responsible for surfacing the error to the client.
 */
export interface SpawnFloatingOptions {
  /** Share the new session with remote devices: set when a remote device asked for it (AASC-20). False: never, whatever
   *  "share new sessions" says. Unset: that setting decides. */
  remoteVisible?: boolean;
}

export async function spawnFloatingSession(
  args: SpawnFloatingArgs,
  options: SpawnFloatingOptions = {},
): Promise<SpawnFloatingResult> {
  const origin = getSession(args.originSessionId);
  if (!origin) {
    throw new Error(`Origin session not found: ${args.originSessionId}`);
  }

  // Resolve previous answer (only for translate-answer)
  let prevAnswer: string | null = null;
  if (args.mode === 'translate-answer') {
    const projectPath = origin.projectPath || '';
    const cliKind = resolveOriginCli(origin);
    if (cliKind === 'claude' && projectPath) {
      prevAnswer = readClaudeLastAssistant(
        origin.sessionId || null,
        projectPath,
        origin.transcriptPath || null,
      );
    } else if (cliKind === 'codex') {
      // A Codex card's transcript is its rollout: the hook's path, else found by the thread id.
      const rollout = origin.transcriptPath || await findCodexRollout(resumableIdOf(origin));
      if (rollout) prevAnswer = readCodexLastAssistant(rollout);
    } else if (cliKind === 'opencode' || cliKind === 'antigravity') {
      prevAnswer = lastLoggedAnswer(origin);
      if (!prevAnswer) throw new Error(`${agentKindInfo(cliKind).label} has not given an answer in this session yet.`);
    }
    if (!prevAnswer) {
      throw new Error('Could not read the previous assistant answer for this session. Translation requires a Claude Code or Codex transcript.');
    }
  }

  const prompt = buildPrompt(args, prevAnswer);
  if (!prompt) {
    throw new Error(`Cannot build prompt for mode "${args.mode}" — required input is missing.`);
  }

  const promptBytes = Buffer.byteLength(prompt, 'utf8');
  if (promptBytes > MAX_PROMPT_BYTES) {
    throw new Error(`Prompt is too large (${(promptBytes / 1024).toFixed(0)}KB > ${MAX_PROMPT_BYTES / 1024}KB cap). Try selecting a smaller portion.`);
  }

  // Spawn the same CLI as the origin session (prefers the authoritative
  // cliSource so codex parents aren't misdetected as claude).
  const cliKind = resolveOriginCli(origin);
  // Popup "quick settings" override (SelectionPopup's Model/Effort row).
  // Empty/absent falls back to the origin's own model/effort — the
  // pre-existing inherit-only behavior. Raw strings only; the real allow-list
  // check happens downstream in applyClaudeLaunchFlags/sanitizeModelId.
  // OpenCode and Antigravity popups start on the agent's own default: the row offers Claude and Codex models only.
  const hasModelFlags = cliKind === 'claude' || cliKind === 'codex';
  const effectiveModel = hasModelFlags ? args.model || origin.model : undefined;
  const effectiveEffort = hasModelFlags ? args.effortLevel || origin.effortLevel : undefined;
  // Recursive fork: a popup spawned from inside a floating terminal forks from
  // that terminal's session — resolved here from spawnTerminalId — so context
  // chains down (root → A → B → …). Selections without a host terminal (e.g. the
  // project-tab markdown viewer) have no spawnTerminalId and fork from the root.
  const spawnParent = args.spawnTerminalId ? getSessionByTerminalId(args.spawnTerminalId) : null;
  const forkParentSession = spawnParent ?? origin;
  // A restored card still keyed by its terminal id forks the session its restore resumed (Session.launchResumeId):
  // a Codex sends no hook on `codex resume`, and a term-* id would fork `--last`, the newest thread in the folder.
  const forkParentId = resumableIdOf(spawnParent ?? origin);
  // Fork from (inherit the conversation context of) the parent session for ALL
  // popup modes on Claude/Codex origins — surrounding context improves
  // explanations, translations, and vocab sense. BUT only when that parent has a
  // resumable conversation: a brand-new session with no prompts yet has no
  // transcript, so `claude --resume <id> --fork-session` fails with "No
  // conversation found" — fall back to a fresh launch (the popup prompt is
  // self-contained anyway); an explicit
  // inheritContext:false (the Settings toggle) opts out.
  const parentHasConversation = (forkParentSession?.promptHistory?.length ?? 0) > 0;
  // promptHistory only proves the parent has been *used* — not that Claude
  // persisted a transcript for it. History survives workspace restore, /clear and
  // re-keys, and a session that never wrote a transcript (or whose transcript was
  // cleaned up) still reports prompts; forking it exits instantly with "No
  // conversation found with session ID" and leaves the popup on a dead shell. So
  // for local Claude parents, resolve the id --resume will actually find; a miss
  // downgrades to a fresh launch (the popup prompt is self-contained anyway).
  // Skipped for remote parents (their transcript lives on the far host) and for
  // dashboard-internal term-* ids, which keep the existing --continue fallback.
  const parentCfg = forkParentSession?.sshConfig;
  const parentIsRemote = !!(
    parentCfg?.username && parentCfg.host && parentCfg.host !== 'localhost' && parentCfg.host !== '127.0.0.1'
  );
  const parentIdIsInternal = forkParentId.startsWith('term-') || !/^[a-zA-Z0-9_\-]+$/.test(forkParentId);
  const resumeId = (cliKind === 'claude' && !parentIsRemote && !parentIdIsInternal)
    ? resolveResumableClaudeSessionId(
        forkParentId,
        forkParentSession?.projectPath || '',
        forkParentSession?.transcriptPath || null,
      )
    : forkParentId;
  const shouldInheritContext = (
    args.inheritContext !== false &&
    (cliKind === 'claude' || cliKind === 'codex') &&
    parentHasConversation &&
    !!resumeId
  );
  const cfg = origin.sshConfig;
  const isSsh = !!(cfg && cfg.username);
  const isRemote = isSsh && !!cfg!.host && cfg!.host !== 'localhost' && cfg!.host !== '127.0.0.1';
  const baseLaunchCmd = shouldInheritContext
    ? buildForkCommand(cliKind === 'codex' ? 'codex' : 'claude', resumeId || forkParentId, prompt)
    : buildLaunchCommand(cliKind, prompt, isRemote);
  const permsCmd = cliKind === 'claude'
    ? reconstructPermissionFlags(baseLaunchCmd, origin.permissionMode)
    : baseLaunchCmd;
  // Apply the popup's model + effort (override if the quick-settings row set
  // one, else the parent's own) as launch flags so they apply before the
  // popup's first prompt runs. ultracode launches as `--effort xhigh` (its valid
  // base) and is upgraded to true ultracode via the slash injection below.
  const launchCmd = applyClaudeLaunchFlags(permsCmd, effectiveModel, effectiveEffort);

  // Carry the same effective model/effort/characterModel onto the popup's own
  // session (display + recursive forks). Sanitize so either a contaminated
  // origin (e.g. a stripped-ANSI `claude-opus-4-8[1m]` from an older session)
  // or a bad override can't propagate down the fork chain or get displayed.
  const inherit = {
    model: sanitizeModelId(effectiveModel) || undefined,
    effortLevel: effectiveEffort,
    characterModel: origin.characterModel,
  };
  const newConfig: TerminalConfig = isSsh
    ? { ...cfg!, workingDir: cfg!.workingDir || '~', command: '', ...inherit }
    : { host: 'localhost', workingDir: origin.projectPath || '~', command: '', ...inherit };

  const terminalId = await createTerminal(newConfig, null);
  consumePendingLink(newConfig.workingDir || origin.projectPath || '');

  const label = args.mode === 'custom'
    ? customFloatLabel(args.customPrompt || '')
    : floatLabel(args.mode, args.nativeLanguage, args.learningLanguage);
  await createTerminalSession(terminalId, {
    ...newConfig,
    command: launchCmd,
    sessionTitle: `${label} · ${origin.title || origin.projectName || 'session'}`.slice(0, 200),
    isFork: true,
    isFloating: true,
    originSessionId: args.originSessionId,
    ...(options.remoteVisible === undefined ? {} : { remoteVisible: options.remoteVisible }),
  });

  let prefix = '';
  if (isRemote) {
    prefix += `export AGENT_MANAGER_TERMINAL_ID='${terminalId}' && `;
    if (cfg!.workingDir) {
      prefix += `cd '${shellEscapeSingle(cfg!.workingDir)}' && `;
    }
  }
  writeWhenReady(terminalId, `${prefix}${launchCmd}\r`);

  // ultracode launches as `--effort xhigh` (above); upgrade it to true ultracode
  // via /effort once Claude Code is ready (the raw flag rejects `ultracode`).
  if (cliKind === 'claude' && effectiveEffort === 'ultracode') {
    injectClaudeCommandsWhenReady(terminalId, ['/effort ultracode']);
  }

  if (parentHasConversation && !shouldInheritContext && cliKind === 'claude' && !parentIsRemote && !parentIdIsInternal) {
    log.warn('floating-spawn', `No resumable transcript for ${forkParentId} — launching a fresh session instead of forking (Claude never persisted this conversation; check for an inherited CLAUDE_CODE_CHILD_SESSION)`);
  }
  log.info('floating-spawn', `Spawned ${args.mode} float (terminalId=${terminalId}, cli=${cliKind}, originSession=${origin.sessionId}, model=${effectiveModel || '-'}${args.model ? ' (override)' : ' (inherited)'}, effort=${effectiveEffort || '-'}${args.effortLevel ? ' (override)' : ' (inherited)'}, forkParent=${forkParentId}, resumeId=${resumeId || '-'}, inheritContext=${shouldInheritContext})`);

  return { terminalId, label };
}
