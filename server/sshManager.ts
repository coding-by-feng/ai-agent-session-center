// sshManager.ts — PTY-based terminal multiplexer using node-pty
// Manages terminal lifecycle for local and remote (via native ssh) sessions.
// Terminal I/O is relayed through WebSocket to xterm.js in the browser.

import pty from 'node-pty';
import type { IPty, IDisposable } from 'node-pty';
import { execFile, execSync } from 'child_process';
import { readdirSync, existsSync } from 'fs';
import { join } from 'path';
import { homedir, networkInterfaces, hostname as osHostname } from 'os';
import log from './logger.js';
import { reapPtyChildren, listChildPids, terminateProcessTree } from './processMonitor.js';
import { appendSessionName, applyClaudeLaunchFlags, applyStatusLineTap, isStatusLineTapEnabled, isStatusLineTapInstalled, withClaudeTuiEnvDefaults, stripInheritedClaudeSessionEnv } from './config.js';
import { applyCodexLaunchFlags, CODEX_LAUNCH_FLAGS, codexLaunchFlagSupport, hasCodexLaunch, isCodexLaunchFlagEnabled } from './codexNoDaemon.js';
import { centrals } from './mcp/centrals.js';
import { isAgendaFolder } from './mcp/runtime.js';
import { applyCentralLaunch, centralPtyEnv, centralWiringFor, releaseSelfSeat, restrictAgendaLaunch, selfWiringFor, selfWiringOn, stripCentralLaunch, wiredCliOf, type CentralWiring, type LaunchPlace } from './mcp/launch.js';
import type { ApiKeyEnv, Terminal, TerminalConfig, TerminalInfo, TmuxSessionInfo, SshKeyInfo } from '../src/types/terminal.js';
import { DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES, clampReplayBufferBytes } from '../src/types/terminal.js';
import { preferAsOomVictim } from './oomPriority.js';
import {
  catchUpLaggards, createOutputStream, fanOutOutput, noteWritten, resetOutputStream, subscribeToOutput,
  type OutputStream, type OutputSubscriber,
} from './ptyOutput.js';
import {
  createRing,
  ringWrite as writeRing,
  ringSnapshot as snapshotRing,
  ringLength as lengthOfRing,
  ringReset as resetRing,
} from './ptyRing.js';
import { fanOutToSockets, type SubscriberSocket } from './ptySubscribers.js';
import { hookLevelExport, withHookLevelEnv } from './sessionHookLevel.js';
import { flushOutputProbe } from './typingProbe.js';
import { scanChunk, clearFaultState } from './interruptionDetector.js';
import { scanUpdateBanner, forgetUpdateBanner } from './updateBannerDetector.js';
import { noteTerminalOutput, forgetTerminalOutput } from './terminalActivity.js';
import type { FaultMatch } from './interruptionDetector.js';
import { noteBtwChunk, clearBtwState, type BtwCaptureDeps } from './btwCapture.js';
import { apiKeyEnvForCommand } from './apiKeyEnv.js';
import { renderScreenCells, type ScreenCell } from './headlessScreen.js';
import { armSuggestionWatch, clearSuggestionState, disarmSuggestion, isTypingInput, noteSuggestionChunk, type SuggestionCaptureDeps } from './promptSuggestionCapture.js';
import type { BtwAnswer, PromptSuggestion } from '../src/types/session.js';
import type { PendingLink } from '../src/types/session.js';
import type WebSocket from 'ws';
import { inferCliSource, isOtherAgent } from './agentCli.js';
import { agentKindOfCommand, withOpencodeStandalone } from '../src/lib/agentKinds.js';
import { ensureCliHooksOnLaunch } from './cliHooksOnLaunch.js';
import { whenShellReady } from './shellReady.js';

// Callback type for notifying session store of terminal exit
type OnTerminalExitCallback = (terminalId: string) => void;
let onTerminalExitCallback: OnTerminalExitCallback | null = null;

/**
 * Register a callback invoked when a PTY exits, allowing the session store
 * to clear session.terminalId and broadcast the update.
 */
export function registerTerminalExitCallback(cb: OnTerminalExitCallback): void {
  onTerminalExitCallback = cb;
}

// The callback above is one slot, and the session store holds it. Anything else that needs to know
// a terminal is gone (a central's lifecycle, server/mcp/lifecycle.ts) subscribes to this feed.
type TerminalExitListener = (terminalId: string) => void;
const terminalExitListeners = new Set<TerminalExitListener>();

/**
 * Subscribe to terminals going away: `listener` is called with the terminal's id, once per terminal,
 * when its PTY exits by itself and when the terminal is closed on purpose (kill, close, delete,
 * restart). The second needs more than the PTY's exit handler: `closeTerminal` disposes it before the
 * PTY dies, so a deliberate close never reaches it. Both are announced from `cleanup`, the one place a
 * terminal leaves the map, which a PTY exit reaches right after the single-slot callback has run.
 * A listener that throws is logged and stops neither the others nor the exit. Returns the unsubscribe.
 */
export function onTerminalExit(listener: TerminalExitListener): () => void {
  // Wrapped, so the same function subscribed twice is two subscriptions that end separately.
  const subscription: TerminalExitListener = (terminalId) => listener(terminalId);
  terminalExitListeners.add(subscription);
  return () => {
    terminalExitListeners.delete(subscription);
  };
}

function notifyTerminalExit(terminalId: string): void {
  // A copy, so a listener may unsubscribe (itself or another) while this runs; one removed before
  // its turn is skipped.
  for (const listener of [...terminalExitListeners]) {
    if (!terminalExitListeners.has(listener)) continue;
    try {
      listener(terminalId);
    } catch (e: unknown) {
      log.warn('pty', `A terminal-exit listener failed for ${terminalId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// Callback type for notifying the session store that a terminal printed a
// transient-failure banner (API 5xx / rate limit / connection error).
type OnTerminalFaultCallback = (terminalId: string, fault: FaultMatch) => void;
/** Claude Code printed "Update installed · /restart to apply" (updateBannerDetector.ts), once per terminal. */
let onTerminalUpdateBannerCallback: ((terminalId: string) => void) | null = null;
export function registerTerminalUpdateBannerCallback(cb: (terminalId: string) => void): void {
  onTerminalUpdateBannerCallback = cb;
}
let onTerminalFaultCallback: OnTerminalFaultCallback | null = null;

/**
 * Register a callback invoked when a PTY prints a transient-failure banner.
 * The detection itself is edge-triggered inside `interruptionDetector`; this
 * only forwards the edge to the session store.
 */
export function registerTerminalFaultCallback(cb: OnTerminalFaultCallback): void {
  onTerminalFaultCallback = cb;
}

// Callback type for notifying the session store that a terminal showed a `/btw` answer.
type OnTerminalBtwCallback = (terminalId: string, answer: BtwAnswer) => void;
let onTerminalBtwCallback: OnTerminalBtwCallback | null = null;

/** Register a callback invoked when a PTY's screen shows a new or grown `/btw` answer (btwCapture.ts). */
export function registerTerminalBtwCallback(cb: OnTerminalBtwCallback): void {
  onTerminalBtwCallback = cb;
}

/** Every chunk an agent's terminal prints, for the watch that reads its questions (terminalQuestionWiring.ts). */
let onTerminalChunkCallback: ((terminalId: string, data: string) => void) | null = null;
export function registerTerminalChunkCallback(cb: (terminalId: string, data: string) => void): void {
  onTerminalChunkCallback = cb;
}

/** A terminal's output ring and size, for the screen readers; null once it is gone or empty. */
function screenSnapshot(terminalId: string): { bytes: Buffer; cols: number; rows: number } | null {
  const term = terminals.get(terminalId);
  const geometry = getTerminalGeometry(terminalId);
  if (!term || !geometry || ringLength(term) === 0) return null;
  return { bytes: ringSnapshot(term), ...geometry };
}

/**
 * A terminal's screen, cell by cell; null once it is gone or empty (inputBoxCapture.ts). As it is when the answer comes:
 * what the terminal prints while it is being read is on it too, because a key may be pressed by what it shows
 * (promptScreenGuard.ts).
 */
export async function readTerminalScreenCells(terminalId: string): Promise<ScreenCell[][] | null> {
  const screen = screenSnapshot(terminalId);
  return screen ? renderScreenCells(screen, (draw) => tapTerminalOutput(terminalId, draw)) : null;
}

const btwDeps: BtwCaptureDeps = {
  snapshot: screenSnapshot,
  onAnswer(terminalId, answer) {
    onTerminalBtwCallback?.(terminalId, answer);
  },
};

// Claude's suggested next prompt (promptSuggestionCapture.ts): found on the screen after a Stop,
// gone as soon as anyone types into the terminal.
type OnTerminalSuggestionCallback = (terminalId: string, suggestion: PromptSuggestion | null) => void;
let onTerminalSuggestionCallback: OnTerminalSuggestionCallback | null = null;

/** Register a callback for a suggestion appearing (or, with null, being typed over) in a terminal. */
export function registerTerminalSuggestionCallback(cb: OnTerminalSuggestionCallback): void {
  onTerminalSuggestionCallback = cb;
}

const suggestionDeps: SuggestionCaptureDeps = {
  snapshot: screenSnapshot,
  onSuggestion(terminalId, suggestion) {
    onTerminalSuggestionCallback?.(terminalId, suggestion);
  },
};

/** A turn ended in this terminal: watch it for Claude's next-prompt suggestion. */
export function watchTerminalForSuggestion(terminalId: string): void {
  if (onTerminalSuggestionCallback && terminals.has(terminalId)) armSuggestionWatch(terminalId, suggestionDeps);
}

type OutputTap = (chunk: string) => void;
const outputTaps = new Map<string, Set<OutputTap>>();

/**
 * Listen to a terminal's live PTY output from now on (never its replay ring, which a restore prefills). Returns
 * the unsubscribe. For short watches, such as a new Codex card waiting for its input row (codexReadyWatch.ts).
 */
export function tapTerminalOutput(terminalId: string, tap: OutputTap): () => void {
  const taps = outputTaps.get(terminalId) ?? new Set<OutputTap>();
  taps.add(tap);
  outputTaps.set(terminalId, taps);
  return () => {
    taps.delete(tap);
    if (taps.size === 0 && outputTaps.get(terminalId) === taps) outputTaps.delete(terminalId);
  };
}

/**
 * Run one PTY chunk past the interruption detector and forward any fault.
 * Called from every `onData` handler that owns an agent terminal. Kept tiny and
 * synchronous-but-cheap (regex only, no I/O) so it is safe on the hot path.
 */
function notePtyOutput(terminalId: string, data: string): void {
  // A live turn keeps printing (spinner, timer, streamed text); the prompting
  // auto-decay reads this to tell a busy turn from a prompt that never ran.
  noteTerminalOutput(terminalId);
  try {
    if (onTerminalFaultCallback) {
      const fault = scanChunk(terminalId, data);
      if (fault) onTerminalFaultCallback(terminalId, fault);
    }
    if (onTerminalUpdateBannerCallback && scanUpdateBanner(terminalId, data)) onTerminalUpdateBannerCallback(terminalId);
    if (onTerminalBtwCallback) noteBtwChunk(terminalId, data, btwDeps);
    if (onTerminalSuggestionCallback) noteSuggestionChunk(terminalId, data, suggestionDeps);
    onTerminalChunkCallback?.(terminalId, data);
    outputTaps.get(terminalId)?.forEach((tap) => tap(data));
  } catch (e: unknown) {
    // Detection is best-effort — it must never break terminal streaming.
    log.debug('pty', `Output scan failed for ${terminalId}: ${(e as Error).message}`);
  }
}

// ---- Input Validation Helpers ----

// Shell metacharacters that indicate injection attempts
const SHELL_META_RE = /[;|&$`\\!><()\n\r{}[\]]/;

// tmuxSession names: alphanumeric, dash, underscore, dot only
const TMUX_SESSION_RE = /^[a-zA-Z0-9_.\-]+$/;

function validateWorkingDir(dir: string | undefined): string | null {
  if (!dir) return null;
  if (typeof dir !== 'string') return 'workingDir must be a string';
  if (dir.length > 1024) return 'workingDir too long';
  // Allow ~ at start, then normal path chars
  if (SHELL_META_RE.test(dir.replace(/^~/, ''))) return 'workingDir contains invalid characters';
  return null;
}

function validateCommand(cmd: string | undefined): string | null {
  if (!cmd) return null;
  if (typeof cmd !== 'string') return 'command must be a string';
  if (cmd.length > 512) return 'command too long';
  // Allow known CLI commands with flags, but reject shell metacharacters
  if (/[;|&$`\\!><()\n\r{}[\]]/.test(cmd)) return 'command contains invalid shell characters';
  return null;
}

function validateTmuxSession(name: string | undefined): string | null {
  if (!name) return null;
  if (typeof name !== 'string') return 'tmuxSession must be a string';
  if (name.length > 128) return 'tmuxSession name too long';
  if (!TMUX_SESSION_RE.test(name)) return 'tmuxSession must be alphanumeric, dash, underscore, or dot only';
  return null;
}

function validatePid(pid: unknown): number | null {
  const n = parseInt(String(pid), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Escape a string for safe use inside single quotes in shell commands
function shellEscapeSingleQuote(str: string): string {
  return str.replace(/'/g, "'\\''");
}

// ---- Reading PTY output ----

// Match ANSI escape sequences (CSI + OSC) for stripping from PTY output
const ANSI_ESC_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\].*?(?:\x07|\x1b\\)/g;

// Common shell prompt endings: $ (bash/zsh), % (zsh), # (root), > (fish/powershell)
const SHELL_PROMPT_RE = /[#$%>]\s*$/;

// List available SSH keys from ~/.ssh/
export function listSshKeys(): SshKeyInfo[] {
  const sshDir = join(homedir(), '.ssh');
  try {
    return readdirSync(sshDir)
      .filter(f => !f.endsWith('.pub') && !f.startsWith('known_hosts') && !f.startsWith('config') && !f.startsWith('authorized_keys') && !f.startsWith('.'))
      .map(f => ({ name: f, path: join('~', '.ssh', f) }));
  } catch {
    return [];
  }
}

// Auto-generate session name: projectName #N (sequence counter per project)
const projectNameCounters = new Map<string, number>();
function autoSessionName(workDir: string): string {
  const projectName = workDir === homedir()
    ? 'Home'
    : workDir.split('/').filter(Boolean).pop() || 'Session';
  const counter = (projectNameCounters.get(projectName) || 0) + 1;
  projectNameCounters.set(projectName, counter);
  return `${projectName} #${counter}`;
}

// Active terminals: terminalId -> Terminal
const terminals = new Map<string, Terminal>();

// Ring buffer size for PTY output replay — how much scrollback is restored when
// a terminal reconnects / the app reloads / a session resumes. Configurable via
// Settings ▸ ADVANCED ▸ Terminal; pushed from the browser through
// POST /api/config/terminal-buffer → setReplayBufferBytes(). Applies to terminals
// created AFTER the change: each terminal captures this value as its ring's
// `cap` at create time. The ring itself starts at INITIAL_RING_BYTES and doubles
// toward that cap as output arrives, so idle terminals do not hold the full slab
// (see ./ptyRing.ts).
let replayBufferBytes = DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES;

/**
 * Set the replay buffer size (bytes) for newly created terminals. The value is
 * clamped to the valid range, so a bad client value can't allocate gigabytes.
 * Returns the clamped value actually applied.
 */
export function setReplayBufferBytes(bytes: number): number {
  replayBufferBytes = clampReplayBufferBytes(bytes);
  return replayBufferBytes;
}

// ---------------------------------------------------------------------------
// Ring-buffer helpers — lazily grown slab + write offset, O(1) append.
// Replaces the old Buffer.concat-every-chunk approach which was O(n) per write
// and allocated garbage for every PTY data event.
// ---------------------------------------------------------------------------

// Terminal-shaped adapters over ./ptyRing.ts, which owns the buffer mechanics
// (and is unit-tested in test/ptyRing.test.ts). Kept so the call sites below read
// as `ringWrite(term, chunk)` rather than reaching into `term.outputRing`.

function ringWrite(term: Terminal, chunk: Buffer): void {
  writeRing(term.outputRing, chunk);
}

function ringSnapshot(term: Terminal): Buffer {
  return snapshotRing(term.outputRing);
}

function ringLength(term: Terminal): number {
  return lengthOfRing(term.outputRing);
}

// ---------------------------------------------------------------------------
// Output on its way to the watching devices (./ptyOutput.ts): the frame format per device, the cap
// for a device that has fallen behind, and the stream position a reconnecting device resumes from.
// ---------------------------------------------------------------------------

/** Each terminal's stream: its id, how many bytes it has carried, and which subscribers are behind. */
const outputStreams = new WeakMap<Terminal, OutputStream>();
/** Terminals with a subscriber waiting to be caught up, checked every LAG_CHECK_MS until none is. */
const lagTimers = new Map<string, ReturnType<typeof setInterval>>();
const LAG_CHECK_MS = 250;

function streamOf(term: Terminal): OutputStream {
  let stream = outputStreams.get(term);
  if (!stream) {
    stream = createOutputStream(ringLength(term));
    outputStreams.set(term, stream);
  }
  return stream;
}

const subscribersOf = (term: Terminal): Set<OutputSubscriber> => term.wsClients as unknown as Set<OutputSubscriber>;

/** Append PTY bytes to the replay ring and count them in the stream (which must exist before the write). */
function recordOutput(term: Terminal, chunk: Buffer): void {
  const stream = streamOf(term);
  ringWrite(term, chunk);
  noteWritten(stream, chunk.length);
}

/** Send a chunk `recordOutput` has just taken to every subscriber that is keeping up. */
function sendOutput(term: Terminal, terminalId: string, chunk: Buffer): void {
  if (term.wsClients.size === 0) return;
  // The typing probe's reply goes just ahead of the output it timed (dev flag; a no-op otherwise).
  flushOutputProbe(terminalId);
  const stream = streamOf(term);
  fanOutOutput(stream, subscribersOf(term), terminalId, chunk);
  if (stream.laggards.size > 0) watchLaggards(terminalId);
}

/** Until every subscriber that fell behind has drained and been caught up, look again every 250 ms. */
function watchLaggards(terminalId: string): void {
  if (lagTimers.has(terminalId)) return;
  const timer = setInterval(() => {
    const term = terminals.get(terminalId);
    const waiting = term ? catchUpLaggards(streamOf(term), subscribersOf(term), terminalId, () => ringSnapshot(term)) : 0;
    if (waiting === 0) {
      clearInterval(timer);
      lagTimers.delete(terminalId);
    }
  }, LAG_CHECK_MS);
  timer.unref?.();
  lagTimers.set(terminalId, timer);
}

function ringReset(term: Terminal, preload?: Buffer): void {
  resetRing(term.outputRing, preload);
}

// Pending links: workingDir -> array of { terminalId, host, createdAt }.
// Used to match incoming SessionStart hooks to the terminal that launched Claude.
// Multiple terminals can share the same workDir (e.g. several sessions in the same
// project on workspace import); FIFO order preserves the launch sequence.
const pendingLinks = new Map<string, PendingLink[]>();

/** Append a pending link for a workDir, preserving any existing entries (FIFO). */
function addPendingLink(workDir: string, link: PendingLink): void {
  const arr = pendingLinks.get(workDir);
  if (arr) arr.push(link);
  else pendingLinks.set(workDir, [link]);
}

// Clean up stale pending links every 30s
setInterval(() => {
  const now = Date.now();
  for (const [key, arr] of pendingLinks) {
    const fresh = arr.filter(link => now - link.createdAt <= 60000);
    if (fresh.length === 0) {
      log.debug('pty', `Expired pending link for ${key}`);
      pendingLinks.delete(key);
    } else if (fresh.length !== arr.length) {
      pendingLinks.set(key, fresh);
    }
  }
}, 30000);

function resolveWorkDir(dir: string | undefined): string {
  if (!dir || dir === '~') return homedir();
  return dir.replace(/^~/, homedir());
}

// Cache the machine's own IP addresses so we can detect "local" connections
// even when the user accesses the dashboard via a LAN IP (e.g. 192.168.x.x).
const localAddresses = new Set<string>(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
try {
  const h = osHostname();
  localAddresses.add(h);
  localAddresses.add(`${h}.local`); // macOS mDNS
  const ifaces = networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      localAddresses.add(addr.address);
    }
  }
} catch { /* ignore — fallback to hardcoded set */ }

function isLocal(host: string | undefined): boolean {
  return !host || localAddresses.has(host);
}

/** Whether an SSH host is this machine (no host, a loopback name, or one of its own addresses). */
export function isLocalSshHost(host: string | undefined): boolean {
  return isLocal(host);
}

/**
 * Point a Claude launch line at the status-line tap, which is how the dashboard learns the
 * plan limits Claude reports nowhere else (see applyStatusLineTap). Only for a LOCAL terminal
 * and only once the script is installed: a remote host has no such script, and naming a
 * missing one would put an error in the session's footer. `AASC_DISABLE_STATUSLINE_TAP=1`
 * turns it off altogether (isStatusLineTapEnabled).
 *
 * Applied to the string typed into the PTY and nothing else, so the flag is never part of a
 * stored command: every launch path goes through here — createTerminal's auto-launch, and
 * writeWhenReady for the deferred ones (resume, fork, clone, restore, floating forks).
 */
function withStatusLineTap(local: boolean, line: string): string {
  return local && isStatusLineTapEnabled() && isStatusLineTapInstalled() ? applyStatusLineTap(line) : line;
}

/**
 * Where a launch's agent will run, for a central's token (server/mcp/launch.ts): a remote host is not
 * this Mac, and in tmux (a new session or an attach) the token would outlive the central, since a tmux
 * server keeps the environment it was started with for every session it creates later.
 */
function launchPlace(config: Pick<TerminalConfig, 'host' | 'useTmux' | 'tmuxSession'> | undefined): LaunchPlace {
  if (!isLocal(config?.host)) return 'remote';
  return config?.useTmux || config?.tmuxSession ? 'tmux' : 'local';
}

/**
 * Point a central's launch line at AASC's /mcp (server/mcp/launch.ts). `wiring` is what
 * `centralWiringFor` found for this launch: null for every launch that is not a local central's.
 * Those lines come out without any flag of this kind, which changes nothing for a line that has none
 * but matters for one rebuilt from a stored command (the hook records the live CLI's `ps` args, where
 * a central's flags are still present): a terminal with no token must not type a flag that names one.
 * Like withStatusLineTap, applied to the string typed into the PTY and nothing else, on the same two
 * paths (createTerminal's auto-launch, writeWhenReady for the deferred ones). The token is not in the
 * line: it is in the PTY's environment (createTerminal).
 */
function withCentralLaunch(wiring: CentralWiring | null, line: string, config: Pick<TerminalConfig, 'central' | 'workingDir'> | undefined): string {
  const wired = wiring ? applyCentralLaunch(line, { port: wiring.port }) : stripCentralLaunch(line);
  // By folder too: a fork, a popup or a HISTORY resume of the Agenda conversation carries no marker.
  return config?.central?.kind === 'agenda' || isAgendaFolder(config?.workingDir) ? restrictAgendaLaunch(wired) : wired;
}

/**
 * Tell a central's record which terminal it runs in. A central that could not be tied to its
 * terminal could never be revoked when that terminal closes, so if that fails the PTY (which holds
 * its token) is killed and the failure goes on to refuse the launch. It cannot happen while the
 * record was found a moment ago and the terminal id is new; this is the guard for when it does.
 */
function attachCentralTerminal(centralId: string, terminalId: string, ptyProcess: IPty): void {
  try {
    centrals.attachTerminal(centralId, terminalId);
  } catch (err: unknown) {
    killPty(terminalId, ptyProcess);
    throw err;
  }
}

/**
 * Start a LOCAL interactive Codex with:
 * - `--no-daemon` (AASC-59), so its lifecycle hooks are run by the TUI in this PTY (this
 *   terminal's tty and AGENT_MANAGER_TERMINAL_ID) instead of by Codex's shared app-server
 *   daemon, whose hooks carry no tty, the daemon's pid and a terminal id from whichever
 *   terminal started the daemon — nothing the matcher can bind to this card;
 * - `--no-alt-screen` (Nov 4 2026), so its history goes to the terminal's scrollback and the
 *   wheel scrolls back through it, instead of the alternate screen, which keeps none.
 * Each only once the installed Codex advertises it (an older one would refuse to start); a
 * Codex that no longer takes one gets that stored flag removed; "unknown" changes nothing,
 * and so does a flag's opt-out. A remote host's Codex is never probed, so remote lines are
 * left alone, as are Claude lines (no probe at all). Like withStatusLineTap, applied to the
 * typed string only.
 */
async function withCodexLaunchFlags(local: boolean, line: string): Promise<string> {
  // A local OpenCode TUI runs its agent in a private server on this PTY (agentKinds.ts withOpencodeStandalone):
  // on the shared background server its plugin would report another terminal's id, or none.
  if (local && agentKindOfCommand(line) === 'opencode') return withOpencodeStandalone(line);
  // A Codex with no hooks never reports to its card (cliHooksOnLaunch.ts): turn them on before it starts.
  if (local && hasCodexLaunch(line)) ensureCliHooksOnLaunch('codex');
  if (!local || process.platform === 'win32' || !hasCodexLaunch(line)) return line;
  const flags = CODEX_LAUNCH_FLAGS.filter((flag) => isCodexLaunchFlagEnabled(flag));
  if (flags.length === 0) return line;
  const support = await codexLaunchFlagSupport();
  return applyCodexLaunchFlags(line, {
    add: flags.filter((flag) => support[flag] === 'supported'),
    remove: flags.filter((flag) => support[flag] === 'unsupported'),
  });
}

function getDefaultShell(): string {
  return process.env.SHELL || '/bin/bash';
}

// Build SSH command args for remote connections (without -t for non-interactive)
function buildSshArgs(config: TerminalConfig, options: { allocatePty?: boolean } = {}): string[] {
  const args: string[] = [];
  if (options.allocatePty) args.push('-t');
  if (config.port && config.port !== 22) {
    args.push('-p', String(config.port));
  }
  if (config.privateKeyPath) {
    const keyPath = config.privateKeyPath.replace(/^~/, homedir());
    args.push('-i', keyPath);
  }
  args.push('-o', 'StrictHostKeyChecking=accept-new');
  args.push(`${config.username}@${config.host}`);
  return args;
}

// List tmux sessions on local or remote host
export function listTmuxSessions(config: TerminalConfig): Promise<TmuxSessionInfo[]> {
  return new Promise((resolve, reject) => {
    const tmuxFmt = 'tmux list-sessions -F "#{session_name}||#{session_attached}||#{session_created}||#{session_windows}" 2>/dev/null || echo "__no_tmux__"';

    let cmd: string;
    let args: string[];
    if (isLocal(config.host)) {
      cmd = 'bash';
      args = ['-c', tmuxFmt];
    } else {
      cmd = 'ssh';
      args = [...buildSshArgs(config), tmuxFmt];
    }

    execFile(cmd, args, { timeout: 10000 }, (err, stdout) => {
      if (err) {
        if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
          reject(new Error('Connection timed out'));
        } else {
          // tmux not installed or no sessions — not an error
          resolve([]);
        }
        return;
      }
      const output = stdout.toString();
      if (output.includes('__no_tmux__') || !output.trim()) {
        resolve([]);
        return;
      }
      const sessions = output.trim().split('\n').map(line => {
        const [name, attached, created, windows] = line.split('||');
        return {
          name,
          attached: attached === '1',
          created: parseInt(created) * 1000,
          windows: parseInt(windows) || 1,
        };
      }).filter(s => s.name);
      resolve(sessions);
    });
  });
}

export function createTerminal(config: TerminalConfig, wsClient: WebSocket | null): Promise<string> {
  return new Promise((resolve, reject) => {
    // Validate inputs before any shell interaction
    const wdErr = validateWorkingDir(config.workingDir);
    if (wdErr) return reject(new Error(wdErr));
    const cmdErr = validateCommand(config.command);
    if (cmdErr) return reject(new Error(cmdErr));
    const tmuxErr = validateTmuxSession(config.tmuxSession);
    if (tmuxErr) return reject(new Error(tmuxErr));

    const terminalId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const workDir = resolveWorkDir(config.workingDir);
    const baseCommand = config.command || 'claude';
    // Append -n "title" to Claude commands for session naming
    const sessionName = config.sessionTitle || autoSessionName(workDir);
    // Apply --model/--effort as launch flags (deterministic, before the prompt
    // runs). ultracode launches as `--effort xhigh` (its valid base) and is
    // upgraded to true ultracode via the /effort slash injection below.
    const local = isLocal(config.host);
    // A central (server/mcp) carries its MCP flags on this line and its token in the environment below.
    const wiring = centralWiringFor(config.central, launchPlace(config), { isTerminalLive: (id) => terminals.has(id) });
    // Every other local session gets its own `aasc` tools (a `self` seat, Dec 10 2026): same flags, its own token.
    const mcpWiring = wiring ?? selfWiringFor(config, launchPlace(config), terminalId, config.command === '' ? '' : baseCommand);
    const command = withCentralLaunch(
      mcpWiring,
      withStatusLineTap(
        local,
        applyClaudeLaunchFlags(
          appendSessionName(baseCommand, sessionName),
          config.model,
          config.effortLevel,
        ),
      ),
      config,
    );
    const skipAutoLaunch = config.command === '';

    try {
      let shell: string;
      let args: string[];
      let cwd: string;
      // Build environment — API keys go here instead of shell command strings.
      // Strip the launching Claude Code session's markers so this PTY is a NEW
      // top-level session: an inherited CLAUDE_CODE_CHILD_SESSION would make
      // Claude Code disable transcript persistence, and every later --resume /
      // --fork-session would fail with "No conversation found with session ID".
      // See INHERITED_CLAUDE_SESSION_ENV_KEYS.
      const parentEnv = stripInheritedClaudeSessionEnv(process.env);
      // Force Claude Code's classic renderer (no alt screen / mouse capture) so
      // xterm selection and the AI popup keep working — see CLAUDE_TUI_ENV_DEFAULTS.
      // The Automation mark (server/sessionHookLevel.ts): a lite session's hooks send only lifecycle events.
      // Set only by this launch's own config, never inherited from the server's environment. Never in a tmux
      // launch's PTY: it may start the tmux server, which would hand lite to every later pane, so the pane's own
      // command sets it instead (hookLevelExport).
      const baseEnv: Record<string, string> = withHookLevelEnv(withClaudeTuiEnvDefaults({
        ...parentEnv,
        AGENT_MANAGER_TERMINAL_ID: terminalId,
      }), config.useTmux || config.tmuxSession ? undefined : config.hookLevel, local);

      // A central's bearer token goes in the environment only: never into the command line, where
      // `ps`, a stored startup command and the terminal's own scrollback would show it. And only the
      // token this launch was given: one the server itself inherited (it was started from inside a
      // central's shell) is that central's, not this terminal's — the same rule as the Claude session
      // markers stripped above. An OpenCode central also gets its `aasc` server as OPENCODE_CONFIG_CONTENT
      // (Dec 17 2026), which names only the token's variable: by the record's CLI, so a resume line typed
      // into this shell later finds it too.
      const env = centralPtyEnv(baseEnv, mcpWiring, mcpWiring ? wiredCliOf(config.central, terminalId) : null);

      if (config.apiKey) {
        env[config.apiKeyEnv ?? apiKeyEnvForCommand(command)] = config.apiKey;
      }

      if (local) {
        shell = getDefaultShell();
        // Use -l (login shell) so ~/.zshrc / ~/.bash_profile are sourced
        // and user PATH (e.g. ~/.local/bin for claude) is available.
        args = ['-l'];
        // RC-6: Fall back to homedir() when the resolved workingDir does not
        // exist on disk — pty.spawn would otherwise throw ENOENT and the
        // session card would never be created.  The user can `cd` manually
        // once the shell is open.
        if (workDir !== homedir() && !existsSync(workDir)) {
          log.warn('pty', `workingDir does not exist (${workDir}); falling back to homedir() for terminal ${terminalId}`);
          cwd = homedir();
        } else {
          cwd = workDir;
        }
      } else {
        // Spawn native ssh — uses system SSH config, agent, keys automatically
        shell = 'ssh';
        args = buildSshArgs(config, { allocatePty: true });
        cwd = homedir();
      }

      const ptyProcess: IPty = pty.spawn(shell, args, {
        name: 'xterm-256color',
        cols: 120,
        rows: 40,
        cwd,
        env,
      });
      // If memory runs out, Linux ends something in this terminal rather than the server (oomPriority.ts).
      preferAsOomVictim(ptyProcess.pid);

      log.info('pty', `Spawned ${local ? 'local' : `remote (${config.host})`} terminal ${terminalId} (pid: ${ptyProcess.pid})`);

      // A central's record learns its terminal now, before anything is awaited, so there is no
      // moment when a central runs with no terminal for its lifecycle to watch (server/mcp/lifecycle.ts).
      if (wiring && config.central) attachCentralTerminal(config.central.centralId, terminalId, ptyProcess);

      // Auto-type SSH password when password auth is used.
      // Watches PTY output for "password:" prompts and sends the stored password.
      if (!local && config.password) {
        const storedPassword = config.password;
        let passwordBuffer = '';
        let passwordAttempts = 0;
        const maxAttempts = 2;
        const passwordDisp = ptyProcess.onData((data: string) => {
          passwordBuffer += data;
          if (passwordBuffer.length > 4096) passwordBuffer = passwordBuffer.slice(-4096);
          const stripped = passwordBuffer.replace(ANSI_ESC_RE, '').toLowerCase();
          if (stripped.includes('password:') || stripped.includes('password for')) {
            passwordAttempts++;
            if (passwordAttempts > maxAttempts) {
              log.error('pty', `SSH password rejected after ${maxAttempts} attempts for ${terminalId}`);
              passwordDisp.dispose();
              return;
            }
            // Small delay to ensure the SSH process is ready for input
            setTimeout(() => {
              const term = terminals.get(terminalId);
              if (term?.pty) {
                term.pty.write(storedPassword + '\r');
                log.info('pty', `Auto-typed SSH password for ${terminalId} (attempt ${passwordAttempts})`);
              }
            }, 100);
            // Reset buffer so we don't re-trigger on the same prompt
            passwordBuffer = '';
          }
          // Stop watching after successful auth (shell prompt appears)
          if (stripped.includes('last login') || SHELL_PROMPT_RE.test(stripped.split(/[\r\n]+/).filter(l => l.trim()).pop() || '')) {
            passwordDisp.dispose();
          }
        });
        // Safety cleanup — stop watching after 30s regardless
        setTimeout(() => { passwordDisp.dispose(); }, 30000);
      }

      // The shell must wait for a command before one is typed (shellReady.ts).
      // Local shells init in ~100-300ms; remote SSH can take seconds for key exchange.
      const shellReady = whenShellReady(ptyProcess, terminalId, local ? 2000 : 10000);

      terminals.set(terminalId, {
        pty: ptyProcess,
        sessionId: null,
        config: { ...config, workingDir: workDir },
        wsClients: wsClient ? new Set([wsClient]) : new Set(),
        createdAt: Date.now(),
        outputRing: createRing(replayBufferBytes),
        shellReady,
      });

      // Register pending link for session matching.
      // Skip for ops terminals (command='', deferredLaunch unset) — they never
      // run Claude so they must not overwrite the main terminal's pending link
      // for the same workDir.  Resume terminals also arrive with command=''
      // but set deferredLaunch=true because the caller will write the real
      // claude launch via writeWhenReady; those MUST register a pendingLink so
      // Claude's SessionStart hook can bind to the correct terminal card when
      // multiple sessions share a workDir.
      if (!skipAutoLaunch || config.deferredLaunch) {
        addPendingLink(workDir, { terminalId, host: config.host || 'localhost', createdAt: Date.now(), cli: inferCliSource(config.command || config.startupCommand) });
      }

      // #19: Store disposables for proper cleanup on terminal close
      const disposables: IDisposable[] = [];
      terminals.get(terminalId)!.disposables = disposables;

      // Stream output to WebSocket client + buffer for replay
      disposables.push(ptyProcess.onData((data: string) => {
        const term = terminals.get(terminalId);
        if (!term) return;

        // Append to ring buffer for replay on (re)subscribe
        const chunk = Buffer.from(data);
        recordOutput(term, chunk);

        // Watch for transient-failure banners (API 5xx / rate limit / network).
        // This is the ONLY place they are observable — the hook stream carries
        // no error payload, so a 529 and a clean finish both end in `waiting`.
        notePtyOutput(terminalId, data);

        sendOutput(term, terminalId, chunk);
      }));

      disposables.push(ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
        log.info('pty', `Terminal ${terminalId} exited (code: ${exitCode}, signal: ${signal})`);
        broadcastToClient(terminalId, {
          type: 'terminal_closed',
          terminalId,
          reason: signal ? `signal ${signal}` : 'exited',
        });
        // #21: Notify session store so it can clear session.terminalId
        if (onTerminalExitCallback) {
          onTerminalExitCallback(terminalId);
        }
        cleanup(terminalId);
      }));

      // Send the launch command once the shell is ready (prompt detected).
      // API keys are passed via env object to pty.spawn (above), not via shell commands.
      // For remote SSH sessions, we export the env var in the shell since env doesn't
      // propagate across SSH.
      // When skipAutoLaunch is true, the caller will write the command itself
      // (e.g., resume with || fallback that contains shell metacharacters).
      // Auto-confirm Claude Code's "Yes, I trust this folder" safety prompt.
      // Runs for ALL terminals (including deferredLaunch ones where the caller
      // writes the launch command) because the trust prompt can appear regardless
      // of who initiates the claude launch. Not for a phone's launch in a new
      // folder (`autoConfirmTrust: false`, AASC-54): its person answers the prompt.
      if (config.autoConfirmTrust !== false) {
        let trustBuffer = '';
        let trustHandled = false;
        const trustDisp = ptyProcess.onData((data: string) => {
          if (trustHandled) return;
          trustBuffer += data;
          if (trustBuffer.length > 8192) trustBuffer = trustBuffer.slice(-8192);
          const stripped = trustBuffer.replace(ANSI_ESC_RE, '');
          // Claude Code's TUI uses cursor-positioning codes between words, so
          // after ANSI stripping spaces are gone: "Yes,Itrustthisfolder".
          // Collapse all whitespace and punctuation for a robust match.
          const collapsed = stripped.replace(/[\s,]+/g, '').toLowerCase();
          if (collapsed.includes('yesitrustthisfolder')) {
            trustHandled = true;
            trustDisp.dispose();
            const t = terminals.get(terminalId);
            if (t?.pty) {
              t.pty.write('\r');
              log.info('pty', `Auto-confirmed folder trust for ${terminalId}`);
            }
          }
        });
        // Give up after 60s — if Claude Code isn't asking by then, it never will
        setTimeout(() => { if (!trustHandled) trustDisp.dispose(); }, 60000);
      }

      if (!skipAutoLaunch) {
        // Build the launch command around the agent command — only the write is deferred.
        // `cmd` is `command`, plus `--no-daemon` for a local Codex (AASC-59), which needs an
        // async probe — applied to the bare command so a local tmux wrapper carries it too.
        const buildLaunchCmd = (cmd: string): string => {
          let launchCmd: string;

          if (config.tmuxSession) {
            // Attach to existing tmux session (validated above as alphanumeric+dash+underscore+dot)
            // `=`: this exact name. Without it tmux also takes the start of a name, so a check of the name would not hold.
            launchCmd = `tmux attach -t '=${shellEscapeSingleQuote(config.tmuxSession)}'`;
          } else if (config.useTmux) {
            // Wrap command in a new tmux session
            const tmuxName = `claude-${Date.now().toString(36)}`;
            const own = terminals.get(terminalId);
            if (own) own.tmuxName = tmuxName;
            let innerCmd = local ? '' : `cd '${shellEscapeSingleQuote(workDir)}' && `;
            // Export terminal ID for hook matching: env doesn't cross SSH, and locally a tmux server gives the CLI
            // its own environment (the first PTY's, or one AASC never started), not this PTY's — a hook without
            // this card's id never counts as its start (Rulings P4-53, P4-59).
            innerCmd += `export AGENT_MANAGER_TERMINAL_ID='${shellEscapeSingleQuote(terminalId)}' && `;
            // The same for the Automation mark: a local tmux pane does not inherit this PTY's environment.
            innerCmd += hookLevelExport(config.hookLevel, local);
            if (!local) {
              // Classic Claude renderer on the remote side too (env doesn't cross
              // SSH). ${VAR:-1} keeps a remote pre-set value authoritative.
              innerCmd += `export CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN="\${CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN:-1}" && `;
              if (config.apiKey) {
                const envVar = config.apiKeyEnv ?? apiKeyEnvForCommand(command);
                innerCmd += `export ${envVar}='${shellEscapeSingleQuote(config.apiKey)}' && `;
              }
            }
            innerCmd += cmd;
            launchCmd = `tmux new-session -s '${tmuxName}' '${shellEscapeSingleQuote(innerCmd)}'`;
          } else {
            // Direct launch
            launchCmd = local ? '' : `cd '${shellEscapeSingleQuote(workDir)}'`;
            if (!local) {
              // Export AGENT_MANAGER_TERMINAL_ID on the remote side so hooks
              // can include it for Priority 0/1 session matching (SSH doesn't
              // forward env vars from the local PTY).
              if (launchCmd) launchCmd += ' && ';
              launchCmd += `export AGENT_MANAGER_TERMINAL_ID='${shellEscapeSingleQuote(terminalId)}'`;
              // Classic Claude renderer on the remote side too (env doesn't cross
              // SSH). ${VAR:-1} keeps a remote pre-set value authoritative.
              launchCmd += ` && export CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN="\${CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN:-1}"`;
              if (config.apiKey) {
                const envVar = config.apiKeyEnv ?? apiKeyEnvForCommand(command);
                launchCmd += ` && export ${envVar}='${shellEscapeSingleQuote(config.apiKey)}'`;
              }
            }
            if (launchCmd) launchCmd += ' && ';
            launchCmd += cmd;
          }
          return launchCmd;
        };

        // The Codex capability probe (if this is a Codex launch) runs while the shell starts.
        const typedLaunch = withCodexLaunchFlags(local, command).then(buildLaunchCmd);

        // Wait for shell prompt before writing — replaces the old blind setTimeout
        shellReady.then(async (detected) => {
          const line = await typedLaunch;
          const term = terminals.get(terminalId);
          if (!term || !term.pty) return;
          if (!detected) {
            log.warn('pty', `Sending launch command to ${terminalId} despite no prompt detected`);
          }
          term.pty.write(line + '\r');

          // model + standard effort are applied via --model/--effort launch flags
          // (applyClaudeLaunchFlags above). Only ultracode effort (which the flag
          // rejects) and remote-control still need post-startup slash injection.
          if ((config.effortLevel === 'ultracode' || config.remoteControlName) && baseCommand.startsWith('claude')) {
            let autoBuffer = '';
            let autoSent = false;
            const autoDisp = ptyProcess.onData((data: string) => {
              if (autoSent) return;
              autoBuffer += data;
              if (autoBuffer.length > 16384) autoBuffer = autoBuffer.slice(-16384);
              const stripped = autoBuffer.replace(ANSI_ESC_RE, '');
              if (stripped.includes('Claude Code')) {
                autoSent = true;
                autoDisp.dispose();
                // Wait for Claude Code prompt to be fully ready
                setTimeout(() => {
                  const t = terminals.get(terminalId);
                  if (!t?.pty) return;
                  const cmds: string[] = [];
                  // ultracode isn't a valid --effort flag value, so it must be set
                  // via the interactive /effort command after Claude Code is ready.
                  if (config.effortLevel === 'ultracode') cmds.push('/effort ultracode');
                  if (config.remoteControlName) cmds.push(`/remote-control ${config.remoteControlName}`);
                  // Send commands sequentially with a gap between them
                  cmds.forEach((cmd, i) => {
                    setTimeout(() => {
                      const t2 = terminals.get(terminalId);
                      if (t2?.pty) {
                        t2.pty.write(cmd + '\r');
                        log.info('pty', `Auto-applied ${cmd} for ${terminalId}`);
                      }
                    }, i * 800);
                  });
                }, 2500);
              }
            });
            // Safety: stop watching after 30s
            setTimeout(() => {
              if (!autoSent) autoDisp.dispose();
            }, 30000);
          }
        });
      }

      // Notify client terminal is ready
      if (wsClient && wsClient.readyState === 1) {
        wsClient.send(JSON.stringify({ type: 'terminal_ready', terminalId }));
      }

      resolve(terminalId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('pty', `Failed to create terminal: ${msg}`);
      releaseSelfSeat(terminalId);
      reject(err);
    }
  });
}

/**
 * Attach to an existing tmux pane, creating a terminal that views the pane's output.
 * Uses `tmux attach -t {paneId}` to attach to the session containing the pane.
 */
export function attachToTmuxPane(tmuxPaneId: string, wsClient: WebSocket | null): Promise<string> {
  return new Promise((resolve, reject) => {
    // Validate pane ID: must be % followed by digits
    if (!tmuxPaneId || typeof tmuxPaneId !== 'string') {
      return reject(new Error('tmuxPaneId is required'));
    }
    if (!/^%\d+$/.test(tmuxPaneId)) {
      return reject(new Error('tmuxPaneId must be in format "%N" (e.g. "%5")'));
    }

    const terminalId = `term-tmux-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      // First, resolve which tmux session this pane belongs to
      // Then attach to that session targeting the specific pane
      const shell = getDefaultShell();
      const tmuxParentEnv = stripInheritedClaudeSessionEnv(process.env);
      // No Automation mark here, and none the server inherited (server/sessionHookLevel.ts).
      // Never a central's token, or its OpenCode config, the server inherited (see createTerminal): a tmux pane is no central.
      const env: Record<string, string> = centralPtyEnv(withHookLevelEnv(withClaudeTuiEnvDefaults({
        ...tmuxParentEnv,
        AGENT_MANAGER_TERMINAL_ID: terminalId,
      }), undefined, true), null, null);

      const ptyProcess: IPty = pty.spawn(shell, ['-l'], {
        name: 'xterm-256color',
        cols: 120,
        rows: 40,
        cwd: homedir(),
        env,
      });
      preferAsOomVictim(ptyProcess.pid);

      log.info('pty', `Spawned tmux attach terminal ${terminalId} for pane ${tmuxPaneId} (pid: ${ptyProcess.pid})`);

      terminals.set(terminalId, {
        pty: ptyProcess,
        sessionId: null,
        config: { host: 'localhost', workingDir: homedir(), command: `tmux (pane ${tmuxPaneId})` },
        wsClients: wsClient ? new Set([wsClient]) : new Set(),
        createdAt: Date.now(),
        outputRing: createRing(replayBufferBytes),
      });

      // Stream output to WebSocket client + buffer for replay
      ptyProcess.onData((data: string) => {
        const term = terminals.get(terminalId);
        if (!term) return;

        const chunk = Buffer.from(data);
        recordOutput(term, chunk);

        // A tmux pane is a team member's live agent — same fault watch as above.
        notePtyOutput(terminalId, data);

        sendOutput(term, terminalId, chunk);
      });

      ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
        log.info('pty', `Tmux terminal ${terminalId} exited (code: ${exitCode}, signal: ${signal})`);
        broadcastToClient(terminalId, {
          type: 'terminal_closed',
          terminalId,
          reason: signal ? `signal ${signal}` : 'exited',
        });
        cleanup(terminalId);
      });

      // Send the tmux attach command after shell init
      // select-pane -t ensures we're looking at the right pane
      setTimeout(() => {
        // Pane ID is validated above as %N, safe to interpolate
        ptyProcess.write(`tmux select-pane -t '${tmuxPaneId}' && tmux attach\r`);
      }, 100);

      // Notify client terminal is ready
      if (wsClient && wsClient.readyState === 1) {
        wsClient.send(JSON.stringify({ type: 'terminal_ready', terminalId }));
      }

      resolve(terminalId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('pty', `Failed to attach to tmux pane ${tmuxPaneId}: ${msg}`);
      reject(err);
    }
  });
}

/**
 * Strip terminal response sequences that should never reach PTY stdin.
 * Focus events (\x1b[I / \x1b[O) and Device Attributes responses
 * (\x1b[?...c / \x1b[>...c) are emitted by xterm.js but are not user input.
 */
export const TERMINAL_RESPONSE_RE = /\x1b\[I|\x1b\[O|\x1b\[\?[\d;]*c|\x1b\[>[\d;]*c/g;

export function writeToTerminal(terminalId: string, data: string): void {
  const term = terminals.get(terminalId);
  if (term && term.pty) {
    const cleaned = data.replace(TERMINAL_RESPONSE_RE, '');
    if (cleaned) term.pty.write(cleaned);
    // Typing replaces Claude's suggestion in its box (and accepts it on Tab): it no longer stands.
    if (cleaned && isTypingInput(cleaned)) {
      disarmSuggestion(terminalId);
      onTerminalSuggestionCallback?.(terminalId, null);
    }
  }
}

/**
 * Write data to a terminal after its shell is ready.
 * Awaits the shell prompt detection before writing, so commands aren't lost
 * if SSH hasn't finished connecting yet.
 *
 * Its callers type LAUNCH LINES — every deferred launch (resume, fork, clone, workspace
 * restore, floating forks) writes its `claude … || claude …` through here because
 * createTerminal was asked for an empty command — so a local Claude in the data is pointed
 * at the status-line tap on the way (withStatusLineTap), and a central's line at /mcp
 * (withCentralLaunch). Don't use it to type free text.
 */
export async function writeWhenReady(terminalId: string, data: string, { raw = false }: { raw?: boolean } = {}): Promise<boolean> {
  const term = terminals.get(terminalId);
  if (!term) return false;
  const local = isLocal(term.config?.host);
  // `raw`: a fixed admin line (`claude auth login`, cliLoginTerminal.ts) typed as is. The agent-launch
  // rewrites (Codex --no-daemon, the Claude --settings tap) would break a subcommand that takes no such flag.
  const line = raw ? Promise.resolve(data) : withCodexLaunchFlags(local, data); // probes (if Codex) while the shell starts
  if (term.shellReady) await term.shellReady;
  const typed = raw ? await line : withStatusLineTap(local, await line);
  // Terminal might have been cleaned up while waiting
  const termNow = terminals.get(terminalId);
  if (!termNow || !termNow.pty) return false;
  // Decided now, at the moment of typing: the central must still be the one this PTY's environment has a token for.
  const wiring = centralWiringFor(termNow.config?.central, launchPlace(termNow.config), { terminalId }) ?? selfWiringOn(terminalId);
  termNow.pty.write(withCentralLaunch(wiring, typed, raw ? undefined : termNow.config));
  return true;
}

/**
 * Watch a terminal for Claude Code readiness, then inject one or more slash
 * commands (e.g. `/effort ultracode`). Used by the floating-session spawner,
 * which writes its own launch command and so bypasses createTerminal's inline
 * auto-inject. Mirrors that inline logic (2.5s settle + 800ms gaps).
 */
export function injectClaudeCommandsWhenReady(terminalId: string, cmds: string[]): void {
  if (cmds.length === 0) return;
  const term = terminals.get(terminalId);
  if (!term || !term.pty) return;
  const ptyProcess = term.pty;
  let autoBuffer = '';
  let autoSent = false;
  const autoDisp = ptyProcess.onData((data: string) => {
    if (autoSent) return;
    autoBuffer += data;
    if (autoBuffer.length > 16384) autoBuffer = autoBuffer.slice(-16384);
    const stripped = autoBuffer.replace(ANSI_ESC_RE, '');
    if (stripped.includes('Claude Code')) {
      autoSent = true;
      autoDisp.dispose();
      setTimeout(() => {
        cmds.forEach((cmd, i) => {
          setTimeout(() => {
            const t = terminals.get(terminalId);
            if (t?.pty) {
              t.pty.write(cmd + '\r');
              log.info('pty', `Injected ${cmd} for ${terminalId}`);
            }
          }, i * 800);
        });
      }, 2500);
    }
  });
  setTimeout(() => { if (!autoSent) autoDisp.dispose(); }, 30000);
}

/**
 * Restore `ultracode` effort on a DEFERRED-launch Claude terminal. `ultracode`
 * is menu-only (rejected by the `--effort` flag), so every launch-command builder
 * downgrades it to `--effort xhigh`; the true level is only reached by typing
 * `/effort ultracode` into the running TUI. `createTerminal`'s inline injector
 * covers the auto-launch path, but resume / reconnect / fork / clone spawn with
 * `command: ''` and write the launch command later via `writeWhenReady`, bypassing
 * it — so each of those sites calls this to keep ultracode uniform. No-op unless
 * the effort is `ultracode` AND the launch command is Claude; the underlying
 * `injectClaudeCommandsWhenReady` is banner-gated with a 30s timeout, so a call
 * on a path that never reaches the banner is harmless.
 */
export function maybeInjectUltracode(
  terminalId: string,
  effortLevel: string | null | undefined,
  launchCmd: string,
): void {
  if (effortLevel === 'ultracode' && launchCmd.startsWith('claude')) {
    injectClaudeCommandsWhenReady(terminalId, ['/effort ultracode']);
  }
}

/**
 * The PTY's CURRENT geometry, or null if the terminal is gone.
 *
 * A viewing device needs this because it must NOT resize the PTY to its own
 * viewport: a phone in portrait measures ~49 columns, and pushing that to a
 * 120-column PTY makes Claude Code hard-wrap its own output at 49 — damage
 * xterm can never re-flow away, on every device, permanently. Reporting the
 * real width instead lets a narrow client render at the PTY's size and pan,
 * keeping box drawing and tables intact without touching the PTY at all.
 *
 * Read from `pty.cols`/`pty.rows` rather than a cached copy so it stays correct
 * after any resize, whoever performed it.
 */
export function getTerminalGeometry(terminalId: string): { cols: number; rows: number } | null {
  const term = terminals.get(terminalId);
  if (!term?.pty) return null;
  const { cols, rows } = term.pty;
  return Number.isFinite(cols) && Number.isFinite(rows) ? { cols, rows } : null;
}

// #31: Returns error message on failure so wsManager can relay to client
export function resizeTerminal(terminalId: string, cols: number, rows: number): string | null {
  const term = terminals.get(terminalId);
  if (term && term.pty) {
    try {
      term.pty.resize(cols, rows);
      return null;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      log.debug('pty', `Resize failed for ${terminalId} (process may be dead): ${msg}`);
      return msg;
    }
  }
  return terminalId ? 'terminal not found' : null;
}

export function closeTerminal(terminalId: string): void {
  const term = terminals.get(terminalId);
  if (term) {
    if (term.pty) {
      // node-pty's kill() SIGHUPs the login SHELL only. The agent (`claude`) runs
      // in its own process group as a child of that shell, so it (and its tool/MCP
      // tree) would be orphaned. Reap the shell's descendant groups first, then
      // kill the shell itself. reapPtyChildren is fire-and-forget (SIGTERM->SIGKILL
      // per child group) so this stays synchronous.
      try {
        const shellPid = (term.pty as { pid?: number }).pid;
        if (shellPid) reapPtyChildren(shellPid);
      } catch { /* pty may already be gone */ }
      killPty(terminalId, term.pty);
    }
    cleanup(terminalId);
  }
}

function killPty(terminalId: string, pty: { kill: () => void }): void {
  try { pty.kill(); } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    log.debug('pty', `Kill failed for ${terminalId}: ${msg}`);
  }
}

/**
 * closeTerminal() that resolves only once the agent it was running is confirmed
 * dead. closeTerminal reaps the shell's children fire-and-forget, which is right
 * for a kill but not for a restart: a restart types `claude --resume <same id>`
 * into a fresh PTY, and two agents writing one transcript corrupt it.
 *
 * The children are listed BEFORE the shell is closed — afterwards they are
 * reparented and `pgrep -P` can no longer see them. Each is signalled once, here
 * (SIGTERM goes out synchronously, before the shell is killed, exactly as in
 * closeTerminal), and this awaits the same promises: closeTerminal's own reap is
 * skipped so a restart does not list and signal every child twice. Resolves false
 * if a child outlived SIGKILL, true when everything is gone (or there was nothing
 * to wait for). Only local processes can be confirmed: an SSH terminal's child is
 * the local ssh client.
 */
export async function closeTerminalAndWait(terminalId: string): Promise<boolean> {
  const term = terminals.get(terminalId);
  if (!term) return true;
  const shellPid = (term.pty as { pid?: number } | undefined)?.pid;
  const stopping = (shellPid ? listChildPids(shellPid) : []).map((pid) => terminateProcessTree(pid));
  if (term.pty) killPty(terminalId, term.pty);
  cleanup(terminalId);
  const results = await Promise.all(stopping);
  return results.every(Boolean);
}

/**
 * Launch-only settings a live terminal was created with that the Session record never keeps: the
 * New Session modal's API-key override and its Remote Control name. A restart builds its new PTY from
 * the stored SSH config, so it has to read these off the old terminal or the restarted agent silently
 * runs on the default credentials and drops its Remote Control link.
 */
export function getTerminalRelaunchSettings(terminalId: string): { apiKey?: string; apiKeyEnv?: ApiKeyEnv; remoteControlName?: string } {
  const config = terminals.get(terminalId)?.config;
  // The variable it was exported as: one given to Claude must not reach a Codex started later in the same terminal.
  const apiKeyEnv = config?.apiKey ? config.apiKeyEnv ?? apiKeyEnvForCommand(config.command || '') : undefined;
  return { apiKey: config?.apiKey, apiKeyEnv, remoteControlName: config?.remoteControlName };
}

/**
 * True when this terminal is a window onto a tmux session (attach or new). The
 * agent then lives in the tmux server, not under the PTY, so closing the PTY
 * detaches instead of stopping it — a restart would leave the old agent running.
 */
export function isTmuxBackedTerminal(terminalId: string): boolean {
  const config = terminals.get(terminalId)?.config;
  return !!(config?.tmuxSession || config?.useTmux);
}

/** The tmux sessions of this Mac that AASC's own terminals hold, each with its card. */
export function localTmuxHolders(): Array<{ name: string; sessionId: string | null; terminalId: string }> {
  return [...terminals].flatMap(([terminalId, { config, tmuxName, sessionId }]) => {
    const name = config.tmuxSession ?? tmuxName;
    return name && isLocal(config.host) ? [{ name, sessionId, terminalId }] : [];
  });
}

export function linkSession(terminalId: string, sessionId: string): void {
  const term = terminals.get(terminalId);
  if (term) {
    term.sessionId = sessionId;
    log.info('pty', `Linked terminal ${terminalId} to session ${sessionId}`);
  }
}

/**
 * Find the workDir key in pendingLinks that matches `workDir` (with or without
 * trailing slash). Returns the actual key in the Map, or null.
 */
function findPendingLinksKey(workDir: string): string | null {
  if (pendingLinks.has(workDir)) return workDir;
  const normalized = workDir.replace(/\/$/, '');
  for (const dir of pendingLinks.keys()) {
    if (dir.replace(/\/$/, '') === normalized) return dir;
  }
  return null;
}

export function tryLinkByWorkDir(workDir: string, sessionId: string, cli?: string): string | null {
  const key = findPendingLinksKey(workDir);
  if (!key) return null;
  const arr = pendingLinks.get(key);
  if (!arr || arr.length === 0) {
    pendingLinks.delete(key);
    return null;
  }
  // FIFO — the oldest link for this agent. A Codex hook never takes a Claude terminal's link, or the
  // other way round, when both share the folder (Nov 17 2026); a link of unknown agent still matches.
  const index = cli ? arr.findIndex((l) => !isOtherAgent(cli, l.cli)) : 0;
  if (index < 0) return null;
  const [link] = arr.splice(index, 1);
  if (arr.length === 0) pendingLinks.delete(key);
  linkSession(link.terminalId, sessionId);
  return link.terminalId;
}

/**
 * Consume (remove) a pending link for a given workDir.
 * Called after Priority 0 resume match to prevent stale links from
 * creating duplicate sessions at Priority 2.
 *
 * When `terminalId` is provided, removes only the entry whose terminalId
 * matches; otherwise removes the front (oldest) entry.
 * If the array becomes empty, the map key is deleted.
 */
export function consumePendingLink(workDir: string, terminalId?: string): void {
  if (!workDir) return;
  const key = findPendingLinksKey(workDir);
  if (!key) return;
  const arr = pendingLinks.get(key);
  if (!arr || arr.length === 0) {
    pendingLinks.delete(key);
    return;
  }
  if (terminalId) {
    const idx = arr.findIndex(l => l.terminalId === terminalId);
    if (idx >= 0) arr.splice(idx, 1);
  } else {
    arr.shift();
  }
  if (arr.length === 0) pendingLinks.delete(key);
}

export function getTerminalForSession(sessionId: string): string | null {
  for (const [terminalId, term] of terminals) {
    if (term.sessionId === sessionId) return terminalId;
  }
  return null;
}

// Find terminal whose pty is the parent of the given child PID
/**
 * Resolve a PTY's own shell pid to its terminal id — a pure Map scan, no syscall.
 *
 * The syscall-free half of `getTerminalByPtyChild` below. That function shells out
 * to `ps -o ppid=` with **execSync**, which makes it unusable from the external
 * discovery interval (a sync process spawn there blocks the event loop and stalls
 * hook processing / WS relays). The discovery scan already collects each candidate's
 * ppid asynchronously in its existing `ps` batch, so it calls this instead.
 *
 * `term.pty.pid` is the login shell node-pty spawned; an agent started inside the
 * terminal (`PTY → /bin/zsh -l → claude`) has that shell as its direct parent, so
 * ppid → terminal is an exact 1:1 mapping — unlike cwd, which many sessions share.
 */
export function getTerminalByPtyPid(ptyPid: number | null | undefined): string | null {
  if (!ptyPid || ptyPid <= 0) return null;
  for (const [terminalId, term] of terminals) {
    if (term.pty && term.pty.pid === ptyPid) return terminalId;
  }
  return null;
}

export function getTerminalByPtyChild(childPid: number): string | null {
  const validPid = validatePid(childPid);
  if (!validPid) return null;
  try {
    const ppid = parseInt(execSync(`ps -o ppid= -p ${validPid} 2>/dev/null`, { encoding: 'utf-8' }).trim(), 10);
    if (!ppid || ppid <= 0) return null;
    for (const [terminalId, term] of terminals) {
      if (term.pty && term.pty.pid === ppid) return terminalId;
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    log.debug('pty', `getTerminalByPtyChild failed for pid=${validPid}: ${msg}`);
  }
  return null;
}

/**
 * Fan a message out to every socket watching this terminal, pruning any that
 * have closed. The fan-out/prune rules live in `ptySubscribers.ts` so they can
 * be unit-tested without loading node-pty.
 */
function sendToSubscribers(term: Terminal, message: Record<string, unknown>): void {
  if (term.wsClients.size === 0) return;
  // Every terminal message but output, which has its own path (sendOutput).
  if (message.type === 'terminal_closed' && typeof message.terminalId === 'string') {
    // Nothing follows a close: a device still waiting to be caught up gets what it missed first.
    const stream = outputStreams.get(term);
    if (stream && stream.laggards.size > 0) {
      catchUpLaggards(stream, subscribersOf(term), message.terminalId, () => ringSnapshot(term), { force: true });
    }
  }
  fanOutToSockets(
    term.wsClients as unknown as Set<SubscriberSocket>,
    JSON.stringify(message),
  );
}

/**
 * Subscribe a client to a terminal's output. Returns false when the terminal
 * does not exist (the subscribe-race check callers rely on).
 *
 * ADDITIVE, not last-wins: this used to assign a single `term.wsClient`, so a
 * second device subscribing silently disconnected the first one's live stream —
 * its terminal froze with no error raised anywhere. Multiple devices watching
 * one PTY is the point of the feature; only writes are arbitrated.
 */
export function setWsClient(terminalId: string, wsClient: WebSocket | null, resume?: unknown): boolean {
  const term = terminals.get(terminalId);
  if (!term) return false;
  if (!wsClient) return true;

  term.wsClients.add(wsClient);

  if (wsClient.readyState === 1) {
    // terminal_ready first, so the frontend runs onTerminalReady (refit + resize sync). This is important
    // for REST-API-created terminals where the original terminal_ready was sent before any client had
    // subscribed and never reached the browser. It also names the stream and where the bytes that follow
    // begin, which is what a later reconnect resumes from.
    //
    // Then the buffered output, so the client sees previous terminal content: the whole ring, or, for a
    // device that reconnected and says how far it got (`resume`), only what came after. Sent to the JOINING
    // socket only — the others are already up to date, and re-sending scrollback to them would duplicate
    // their whole screen.
    const mode = subscribeToOutput(streamOf(term), wsClient as unknown as OutputSubscriber, terminalId, () => ringSnapshot(term), resume);
    // Too much already waits for this device: its replay follows once it has drained.
    if (mode === 'deferred') watchLaggards(terminalId);
    log.debug('pty', `${mode === 'deferred' ? 'Held back the replay' : mode === 'tail' ? 'Replayed the missed tail' : `Replayed the ring (${ringLength(term)} bytes)`} for a new client of ${terminalId}`);
  }
  return true;
}

/** Unsubscribe one client from one terminal. The PTY keeps running. */
export function removeWsClient(terminalId: string, wsClient: WebSocket): boolean {
  const term = terminals.get(terminalId);
  if (!term) return false;
  return term.wsClients.delete(wsClient);
}

/**
 * Unsubscribe a client from every terminal — called when its WebSocket closes.
 *
 * Required now that subscribers are a Set: a single `wsClient` reference was
 * self-cleaning (the next subscriber overwrote it), but a Set retains every
 * socket that ever subscribed, so without this a long-lived server accumulates
 * dead sockets on every terminal and pays a JSON.stringify + failed send for
 * each one on every chunk of PTY output.
 */
export function removeClientFromAllTerminals(wsClient: WebSocket): number {
  let removed = 0;
  for (const term of terminals.values()) {
    if (term.wsClients.delete(wsClient)) removed++;
  }
  return removed;
}

/** How many clients are currently watching a terminal (diagnostics/tests). */
export function getSubscriberCount(terminalId: string): number {
  return terminals.get(terminalId)?.wsClients.size ?? 0;
}

/**
 * The session a terminal belongs to, or null when it is not linked yet (an ops
 * shell, or a PTY still waiting for its first hook). O(1) — used on the
 * terminal_input hot path to find which session's control baton applies.
 */
export function getTerminalSessionId(terminalId: string): string | null {
  return terminals.get(terminalId)?.sessionId ?? null;
}

/** Is this terminal a session's ops shell (a plain command prompt, no agent)? */
export function isOpsTerminal(terminalId: string): boolean {
  return terminals.get(terminalId)?.config.isOps === true;
}

/**
 * The terminal's foreground program as node-pty reports it (`zsh`, `claude`,
 * `node`…), or null when unknown. A phone types only while it is the agent.
 */
export function getForegroundProcess(terminalId: string): string | null {
  try {
    return terminals.get(terminalId)?.pty.process ?? null;
  } catch {
    return null;
  }
}

/**
 * Forget a terminal's output so far: the toolbar's "Clear output". Refresh,
 * reconnect, a remount and every other device paint from this ring, so a clear
 * that only blanked one screen would come straight back. Nothing is written to
 * the PTY. Returns false when there is no such terminal.
 */
export function clearTerminalOutput(terminalId: string): boolean {
  const term = terminals.get(terminalId);
  if (!term) return false;
  const stream = streamOf(term);
  ringReset(term);
  // History was rewritten: positions in the old stream mean nothing now.
  resetOutputStream(stream, subscribersOf(term), ringLength(term));
  return true;
}

/** Get the raw output ring buffer for a terminal (base64-encoded). */
export function getTerminalOutputBuffer(terminalId: string): string | null {
  const term = terminals.get(terminalId);
  if (!term || ringLength(term) === 0) return null;
  return ringSnapshot(term).toString('base64');
}

/**
 * Return the last `maxBytes` of a terminal's output ring as a UTF-8 string.
 * Used by server-side heuristics (e.g. approval/thinking-spinner detection) that
 * only need the live tail of the screen, not the whole scrollback.
 */
export function getTerminalOutputTail(terminalId: string, maxBytes = 2048): string | null {
  const term = terminals.get(terminalId);
  if (!term || ringLength(term) === 0) return null;
  const snap = ringSnapshot(term);
  return snap.subarray(Math.max(0, snap.length - maxBytes)).toString('utf8');
}

/** Written between a restored screen and the new terminal's output (Nov 25 2026). Resets attributes first:
 *  the saved bytes may end inside a colour. */
export const RESTORED_OUTPUT_DIVIDER = Buffer.from('\x1b[0m\r\n\x1b[2m──── restored output above · this session continues below ────\x1b[0m\r\n', 'utf8');

/**
 * Prepend saved output (base64) into a terminal's ring buffer.
 * Used during workspace import to restore previous terminal scrollback.
 * The saved output is prepended before any new PTY output.
 */
export function prefillTerminalOutput(terminalId: string, base64Data: string): boolean {
  const term = terminals.get(terminalId);
  if (!term) return false;
  const saved = Buffer.from(base64Data, 'base64');
  const existing = ringSnapshot(term);
  // The restored screen ends here: the CLI's own resume reprints part of the same history below it.
  const combined = saved.length > 0
    ? Buffer.concat([saved, RESTORED_OUTPUT_DIVIDER, existing])
    : existing;
  // Trim to this terminal's own ring capacity (set when it was created — which
  // may differ from the current global setting). Must read `.cap`, NOT
  // `.buf.length`: the ring grows lazily, so its current allocation is usually
  // far below the cap and would truncate the restored scrollback.
  const cap = term.outputRing.cap;
  const trimmed = combined.length > cap
    ? combined.slice(combined.length - cap)
    : combined;
  const stream = streamOf(term);
  ringReset(term, trimmed);
  resetOutputStream(stream, subscribersOf(term), ringLength(term));
  return true;
}

/** Each open terminal's shell pid, for the memory sampler (server/sessionMemory.ts). */
export function getTerminalShellPids(): Array<{ terminalId: string; pid: number }> {
  const result: Array<{ terminalId: string; pid: number }> = [];
  for (const [terminalId, term] of terminals) {
    const pid = (term.pty as { pid?: number } | undefined)?.pid;
    if (typeof pid === 'number' && pid > 0) result.push({ terminalId, pid });
  }
  return result;
}

export function getTerminals(): TerminalInfo[] {
  const result: TerminalInfo[] = [];
  for (const [terminalId, term] of terminals) {
    result.push({
      terminalId,
      sessionId: term.sessionId,
      host: term.config.host,
      workingDir: term.config.workingDir,
      command: term.config.command,
      createdAt: term.createdAt,
      isOps: term.config.isOps === true,
    });
  }
  return result;
}

function broadcastToClient(terminalId: string, message: Record<string, unknown>): void {
  const term = terminals.get(terminalId);
  if (term) sendToSubscribers(term, message);
}

function cleanup(terminalId: string): void {
  // Terminal ids can be reused across a resume; a stale carry/dedupe entry
  // would make the new terminal's first banner look like a redraw of the old.
  clearFaultState(terminalId);
  forgetUpdateBanner(terminalId);
  clearBtwState(terminalId);
  clearSuggestionState(terminalId);
  forgetTerminalOutput(terminalId);
  const lagTimer = lagTimers.get(terminalId);
  if (lagTimer) {
    clearInterval(lagTimer);
    lagTimers.delete(terminalId);
  }
  const term = terminals.get(terminalId);
  if (term) {
    // #19: Dispose event listeners to prevent memory leaks
    if (term.disposables) {
      for (const d of term.disposables) {
        try { d.dispose(); } catch { /* already disposed */ }
      }
      term.disposables = [];
    }
    for (const [key, arr] of pendingLinks) {
      const filtered = arr.filter(l => l.terminalId !== terminalId);
      if (filtered.length === 0) pendingLinks.delete(key);
      else if (filtered.length !== arr.length) pendingLinks.set(key, filtered);
    }
    terminals.delete(terminalId);
    // Every way out of the map — PTY exit, closeTerminal, closeTerminalAndWait — ends here, once: the
    // next call finds no terminal.
    notifyTerminalExit(terminalId);
  }
}

// ---------------------------------------------------------------------------
// Test-only helpers — exposed so unit tests can manipulate pendingLinks
// without spawning real PTYs. These have no callers in production code paths.
// ---------------------------------------------------------------------------

/** @internal — test only */
export function __addPendingLinkForTest(workDir: string, link: PendingLink): void {
  addPendingLink(workDir, link);
}

/** @internal — test only */
export function __resetPendingLinksForTest(): void {
  pendingLinks.clear();
}

/** @internal — test only */
export function __getPendingLinksSizeForTest(): number {
  return pendingLinks.size;
}

/** @internal — test only */
export function __getPendingLinksForWorkDirForTest(workDir: string): PendingLink[] | undefined {
  const key = findPendingLinksKey(workDir);
  return key ? pendingLinks.get(key) : undefined;
}
