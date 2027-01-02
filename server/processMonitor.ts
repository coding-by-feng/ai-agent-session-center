/**
 * @module processMonitor
 * Periodically checks whether session PIDs are still alive via process.kill(pid, 0).
 * Auto-ends sessions whose processes have died (e.g., terminal closed abruptly).
 * Also provides findClaudeProcess() with cached PID, pgrep, and lsof fallbacks.
 */
import { execSync, execFileSync, execFile } from 'child_process';
import { promisify } from 'util';
import { getTerminalForSession, getTerminalByPtyPid } from './sshManager.js';

const execFileAsync = promisify(execFile);
import { SESSION_STATUS, ANIMATION_STATE, WS_TYPES } from './constants.js';
import { PROCESS_CHECK_INTERVAL } from './config.js';
import log from './logger.js';
import { endAllRuns } from './subagentTracker.js';
import type { Session } from '../src/types/session.js';
import type { ServerMessage } from '../src/types/websocket.js';
import { agentKindOfCommand } from '../src/lib/agentKinds.js';

// Validate PID as a positive integer. Returns the validated number or null.
function validatePid(pid: unknown): number | null {
  const n = parseInt(String(pid), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

let livenessInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Start the process liveness monitor.
 * Periodically checks if session PIDs are still alive and auto-ends dead sessions.
 */
export function startMonitoring(
  sessions: Map<string, Session>,
  pidToSession: Map<number, string>,
  clearApprovalTimerFn: (sessionId: string, session: Session) => void,
  handleTeamMemberEndFn: (sessionId: string) => void,
  broadcastFn: (data: ServerMessage) => Promise<void>,
): void {
  if (livenessInterval) return;

  livenessInterval = setInterval(async () => {
    for (const [id, session] of sessions) {
      // #43: Defensive check — session may have been deleted by another part of the code
      if (!sessions.has(id)) continue;
      if (session.status === SESSION_STATUS.ENDED) continue;
      if (!session.cachedPid) continue;
      const monitorPid = validatePid(session.cachedPid);
      if (!monitorPid) {
        session.cachedPid = null;
        continue;
      }

      // Skip sessions with active terminal — the PTY is the source of truth
      if (session.terminalId && getTerminalForSession(id)) continue;

      try {
        process.kill(monitorPid, 0); // signal 0 = liveness check, doesn't kill
      } catch {
        // Process is dead — auto-end this session
        log.info('session', `processMonitor: pid=${session.cachedPid} is dead -> ending session=${id.slice(0, 8)}`);

        session.status = SESSION_STATUS.ENDED;
        session.animationState = ANIMATION_STATE.DEATH;
        session.lastActivityAt = Date.now();
        session.endedAt = Date.now();
        // The process is gone, so no hook will close its subagents, or its open dialog.
        session.subagents = endAllRuns(session.subagents ?? [], Date.now());
        session.pendingRequest = null;
        session.terminalQuestion = null;
        session.terminalNote = null;

        session.events.push({
          type: 'SessionEnd',
          timestamp: Date.now(),
          detail: 'Session ended (process exited)',
        });
        if (session.events.length > 50) session.events.shift();

        // Release PID cache
        pidToSession.delete(session.cachedPid);
        session.cachedPid = null;

        // Clear any pending tool timer
        clearApprovalTimerFn(id, session);

        // Team cleanup
        handleTeamMemberEndFn(id);

        // Broadcast to connected browsers
        try {
          await broadcastFn({ type: WS_TYPES.SESSION_UPDATE, session: { ...session } });
        } catch (e: unknown) {
          log.warn('session', `processMonitor broadcast failed: ${(e as Error).message}`);
        }

        // Keep all sessions in memory — user must manually close via UI close button
        if (session.source === 'ssh') {
          session.isHistorical = true;
          session.lastTerminalId = session.terminalId;
          session.terminalId = null;
        }
        // Non-SSH sessions are also kept (no auto-delete)
      }
    }
  }, PROCESS_CHECK_INTERVAL);
}

/**
 * Stop the process liveness monitor.
 */
export function stopMonitoring(): void {
  if (livenessInterval) {
    clearInterval(livenessInterval);
    livenessInterval = null;
  }
}

// ---------------------------------------------------------------------------
// External session discovery (Mechanism B)
//
// The liveness monitor above only tracks sessions it already knows about, and
// sessionMatcher only creates cards from hook events. A Claude CLI started before
// hooks were installed fires NO hooks and would never appear. This pass scans the
// OS for interactive `claude` processes with a real tty that aren't already
// tracked, and hands each to a register callback (sessionStore.registerDiscoveredSession),
// which creates a thin external card. If a hook later fires for that PID, the
// cached-PID re-key (sessionMatcher Priority 1.5) upgrades the card in place.
// ---------------------------------------------------------------------------

/** How often to scan for untracked external claude sessions. */
const EXTERNAL_DISCOVERY_INTERVAL_MS = 20_000;

let discoveryInterval: ReturnType<typeof setInterval> | null = null;

/** Metadata scraped from a bare OS process — everything a hook would otherwise carry. */
export interface DiscoveredProcess {
  pid: number;
  tty: string;
  cwd: string;
  /**
   * Parent pid — the login shell the agent runs under. When that shell is one of
   * our own PTYs, this process is dashboard-launched, not external. This is the
   * only *exact* ownership signal available: cwd is shared by many sessions, but
   * ppid → PTY → session is 1:1. Resolved via `getTerminalByPtyPid` (no syscall).
   */
  ppid: number | null;
  /** Parsed `-n <label>` session name, if present. */
  name: string | null;
  /** Parsed `--model <id>`, if present. */
  model: string | null;
}

/** Parse a `ps -o ppid=` line into a pid, or null. */
function parsePpid(out: string): number | null {
  const n = parseInt(out.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** True only for an interactive `claude` CLI — not daemon/pty-host/mcp/print infra. */
export function isInteractiveClaude(args: string): boolean {
  const first = args.split(/\s+/)[0] || '';
  const base = first.split('/').pop() || first;
  if (base !== 'claude') return false;
  // Exclude the background daemon, spare PTY hosts, MCP servers, and any
  // non-interactive/headless invocation (stream-json workers, --print).
  if (/(^|\s)(daemon|bg-pty-host|bg-spare)(\s|$)/.test(args)) return false;
  if (/(--print|stream-json|--output-format|mcp-server|mcp\s)/.test(args)) return false;
  return true;
}

/** Extract the `-n <name>` label (names may contain spaces; runs until the next flag). */
export function parseNameFlag(args: string): string | null {
  const idx = args.indexOf(' -n ');
  if (idx < 0) return null;
  const rest = args.slice(idx + 4);
  const cut = rest.search(/\s--/);
  const name = (cut >= 0 ? rest.slice(0, cut) : rest).trim();
  return name || null;
}

/** Extract `--model <id>`. */
export function parseModelFlag(args: string): string | null {
  const m = args.match(/--model\s+(\S+)/);
  return m ? m[1] : null;
}

/** Resolve a PID's working directory (darwin: lsof, linux: /proc). Best-effort, async. */
async function resolveCwd(pid: number): Promise<string> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], {
        timeout: 3000,
      });
      const nLine = stdout.split('\n').find((l) => l.startsWith('n'));
      return nLine ? nLine.slice(1).trim() : '';
    }
    const { stdout } = await execFileAsync('readlink', [`/proc/${pid}/cwd`], { timeout: 3000 });
    return stdout.trim();
  } catch {
    return '';
  }
}

/** What a discovery pass needs from the machine. Injected in tests, so they never reach a real process. */
export interface DiscoveryDeps {
  run: (command: string, args: string[], options: { timeout: number; maxBuffer?: number }) => Promise<{ stdout: string }>;
  platform: NodeJS.Platform;
  selfPid: number;
  cwdOf: (pid: number) => Promise<string>;
  /** Is this parent pid one of the dashboard's own terminals? */
  isOurPty: (ppid: number | null) => boolean;
}

const defaultDiscoveryDeps: DiscoveryDeps = {
  run: (command, args, options) => execFileAsync(command, args, options),
  platform: process.platform,
  selfPid: process.pid,
  cwdOf: resolveCwd,
  isOurPty: (ppid) => Boolean(getTerminalByPtyPid(ppid)),
};

/** `<pid> <full command line>`, as `pgrep -fa` (Linux) and `pgrep -fl` (macOS) print it. */
function parsePgrepLine(line: string): { pid: number; args: string } | null {
  const m = /^\s*(\d+)\s+(.+)$/.exec(line);
  if (!m) return null;
  const pid = validatePid(m[1]);
  return pid === null ? null : { pid, args: m[2].trim() };
}

/**
 * One discovery pass: find untracked interactive claude sessions and register them.
 * Fully async (execFile, not execFileSync) so the periodic scan never blocks the
 * event loop — hook processing, WS relays, and HTTP stay responsive during the pass.
 *
 * Two OS calls a pass, whatever is running (Nov 2026). `pgrep -f claude` matches every command line
 * that mentions claude (MCP servers under ~/.claude, shells sourcing its snapshots), and each untracked
 * match used to cost three `ps` calls before the filter could drop it: about 100 matches for 47 real
 * sessions on the dev Mac, every 20 s. Now pgrep prints the command line itself, the filter runs here,
 * and one `ps` reads tty and parent for the few that are left.
 */
export async function discoverExternalSessions(
  sessions: Map<string, Session>,
  pidToSession: Map<number, string>,
  registerDiscovered: (proc: DiscoveredProcess) => void,
  deps: DiscoveryDeps = defaultDiscoveryDeps,
): Promise<void> {
  let listing = '';
  try {
    // -a (procps) and -l with -f (macOS) both print "<pid> <command line>".
    const { stdout } = await deps.run('pgrep', [deps.platform === 'darwin' ? '-fl' : '-fa', 'claude'], {
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
    });
    listing = stdout;
  } catch {
    return; // pgrep exits non-zero when no matches
  }

  // Everything already bound to a session (by hook or a prior discovery pass).
  // `external-<pid>` cards are deliberately NOT treated as tracked: their pid must
  // be re-examined every pass so a card minted before its owning PTY could be
  // identified gets reconciled away (registerDiscovered replaces it with a binding
  // onto the real session). Without this they would be permanently self-shielding.
  const discoveredIds = new Set<string>();
  for (const [id, s] of sessions) if (id.startsWith('external-') && s.cachedPid) discoveredIds.add(id);
  const tracked = new Set<number>();
  for (const [pid, sid] of pidToSession) if (!discoveredIds.has(sid)) tracked.add(pid);
  for (const [id, s] of sessions) if (s.cachedPid && !discoveredIds.has(id)) tracked.add(s.cachedPid);

  const candidates = new Map<number, string>();
  for (const line of listing.split('\n')) {
    const row = parsePgrepLine(line);
    if (!row || row.pid === deps.selfPid || tracked.has(row.pid)) continue;
    if (!isInteractiveClaude(row.args)) continue;
    candidates.set(row.pid, row.args);
  }
  if (candidates.size === 0) return;

  // tty and parent of every candidate in one call. A pid that ended since pgrep has no row.
  const facts = new Map<number, { ppid: number | null; tty: string }>();
  let rows = '';
  try {
    rows = (await deps.run('ps', ['-o', 'pid=,ppid=,tty=', '-p', [...candidates.keys()].join(',')], { timeout: 3000 })).stdout;
  } catch (err) {
    // ps exits non-zero when every pid is gone, and on some systems when any is: keep what it printed.
    const printed = (err as { stdout?: unknown } | null)?.stdout;
    rows = typeof printed === 'string' ? printed : '';
  }
  for (const line of rows.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (m) facts.set(Number(m[1]), { ppid: parsePpid(m[2]), tty: m[3] });
  }
  if (facts.size === 0) return;

  for (const [pid, args] of candidates) {
    const fact = facts.get(pid);
    if (!fact) continue; // process vanished between pgrep and ps
    const { tty, ppid } = fact;
    if (!tty || tty === '??' || tty === '?') continue; // interactive sessions have a real tty
    // A pid already held by a discovered card is re-examined every pass (see the
    // `tracked` note above) so a card minted before its PTY became identifiable can
    // be reconciled away. Once the parent is visibly NOT one of ours the session is
    // genuinely external and nothing will change — skip it before paying for the
    // comparatively expensive cwd lookup below.
    if (pidToSession.has(pid) && !deps.isOurPty(ppid)) continue;
    registerDiscovered({
      pid,
      tty,
      ppid,
      cwd: await deps.cwdOf(pid),
      name: parseNameFlag(args),
      model: parseModelFlag(args),
    });
  }
}

let discoveryRunning = false;

/**
 * AASC_EXTERNAL_DISCOVERY=0 turns the scan off (Dec 19 2026): a second server beside the owner's (a review demo)
 * would otherwise list the owner's own claude sessions, titles included, as its own.
 */
export const externalDiscoveryEnabled = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  env.AASC_EXTERNAL_DISCOVERY !== '0';

/**
 * Start the external-session discovery scan. No-op on Windows (ps/lsof based) and when externalDiscoveryEnabled
 * says no. A re-entrancy guard prevents overlapping passes if one runs long.
 */
export function startExternalDiscovery(
  sessions: Map<string, Session>,
  pidToSession: Map<number, string>,
  registerDiscovered: (proc: DiscoveredProcess) => void,
  /** Post-pass cleanup of duplicate cards left by earlier passes/builds. */
  reconcile?: () => number,
): void {
  if (discoveryInterval) return;
  if (process.platform === 'win32') return;
  if (!externalDiscoveryEnabled()) {
    log.info('session', 'External session discovery is off (AASC_EXTERNAL_DISCOVERY=0)');
    return;
  }
  discoveryInterval = setInterval(() => {
    if (discoveryRunning) return;
    discoveryRunning = true;
    void discoverExternalSessions(sessions, pidToSession, registerDiscovered)
      // Runs after the pass so it sees the pid bindings the scan just made.
      .then(() => {
        const dropped = reconcile?.() ?? 0;
        if (dropped > 0) log.info('session', `external discovery: reconciled away ${dropped} duplicate card(s)`);
      })
      .catch((e: unknown) => log.debug('session', `external discovery pass failed: ${(e as Error).message}`))
      .finally(() => {
        discoveryRunning = false;
      });
  }, EXTERNAL_DISCOVERY_INTERVAL_MS);
}

/** Stop the external-session discovery scan. */
export function stopExternalDiscovery(): void {
  if (discoveryInterval) {
    clearInterval(discoveryInterval);
    discoveryInterval = null;
  }
}

/** Is a PID currently alive? (signal 0 = probe, doesn't actually signal.) */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolve a PID's process-group id, falling back to the PID itself. */
function resolvePgid(pid: number): number {
  try {
    const out = execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim();
    const parsed = parseInt(out, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  } catch {
    /* process may already be gone, or ps unavailable — fall through */
  }
  return pid;
}

/**
 * Terminate a process AND its whole process group, escalating SIGTERM -> SIGKILL,
 * then verify death.
 *
 * Why the group: AI CLI agents run as  PTY -> /bin/zsh -l -> claude , and `claude`
 * puts itself in its OWN process group (verified across live sessions). A bare
 * `process.kill(pid, 'SIGTERM')` — or node-pty's SIGHUP-to-the-shell — leaves the
 * agent and its child tool/MCP tree orphaned to launchd. Signalling the negative
 * pgid reaps the entire tree. We fall back to the bare PID if the group signal
 * throws (ESRCH/EPERM), and escalate to the uncatchable SIGKILL if the agent
 * traps SIGTERM (e.g. `& disown`ed hook jobs, a shell with NO_HUP).
 *
 * @returns true if the process is confirmed dead (or was never alive), false if
 *          it survived even SIGKILL.
 */
export async function terminateProcessTree(pid: unknown): Promise<boolean> {
  const validPid = validatePid(pid);
  if (!validPid) return true; // nothing to kill -> treat as dead
  if (!pidAlive(validPid)) return true;

  const pgid = resolvePgid(validPid);
  const signal = (sig: NodeJS.Signals) => {
    // Prefer the group so child tools/MCP servers die too; fall back to the pid.
    // Never a group of 1 or less: process.kill(-1) signals every process we own.
    try {
      if (pgid <= 1) throw new Error('no usable process group');
      process.kill(-pgid, sig);
    } catch {
      try {
        process.kill(validPid, sig);
      } catch {
        /* already dead */
      }
    }
  };

  signal('SIGTERM');

  // Poll for graceful exit before escalating (up to ~2s).
  const termDeadline = Date.now() + 2000;
  while (Date.now() < termDeadline) {
    if (!pidAlive(validPid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }

  // Survived SIGTERM — escalate to the uncatchable SIGKILL and verify (up to ~1s).
  signal('SIGKILL');
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline) {
    if (!pidAlive(validPid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !pidAlive(validPid);
}

/**
 * The direct children of `pid` (`pgrep -P`), or [] when it has none, is gone, or
 * pgrep is unavailable. For a PTY shell these are its agents (`claude`), each in
 * its own process group — and they can only be found WHILE the shell is alive:
 * once it dies they are reparented to launchd and `-P` no longer reaches them.
 */
export function listChildPids(pid: unknown): number[] {
  const validPid = validatePid(pid);
  if (!validPid) return [];
  try {
    const out = execFileSync('pgrep', ['-P', String(validPid)], {
      encoding: 'utf8',
    }).trim();
    return out
      .split(/\s+/)
      .map((s) => parseInt(s, 10))
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    /* no children, or pgrep unavailable */
    return [];
  }
}

/** True only when `pgrep` says so (exit 1, nothing listed): a check that could not run is never "no children". */
export function hasNoChildren(pid: number): Promise<boolean> {
  return new Promise((done) => {
    execFile('pgrep', ['-P', String(pid)], { timeout: 2000 }, (err, stdout) => {
      done((err as { code?: unknown } | null)?.code === 1 && String(stdout).trim() === '');
    });
  });
}

/**
 * Best-effort reap of a PTY shell's descendant process groups. Called when a
 * terminal/PTY is closed: the login shell's direct children (the agent, e.g.
 * `claude`) each live in their own process group, so killing only the shell
 * (what node-pty's pty.kill() does) orphans them. We enumerate the shell's
 * children via `pgrep -P` and group-terminate each. Fire-and-forget — the caller
 * (closeTerminal) stays synchronous and must not block on process teardown.
 */
export function reapPtyChildren(shellPid: unknown): void {
  for (const child of listChildPids(shellPid)) {
    void terminateProcessTree(child);
  }
}

/**
 * Find the CLI process PID for a given session.
 * Uses the exact cached PID first. Only Claude falls back to pgrep/lsof;
 * Codex scans are ambiguous when terminals share a cwd.
 */
export function findClaudeProcess(
  sessionId: string,
  projectPath: string,
  sessions: Map<string, Session>,
  pidToSession: Map<number, string>,
): number | null {
  const session = sessionId ? sessions.get(sessionId) : null;
  const cliSource = session?.cliSource?.toLowerCase();
  const launchCommand = (
    session?.startupCommand || session?.sshCommand || session?.sshConfig?.command || ''
  ).trim().toLowerCase();
  // Only a Claude card may fall back to a pgrep scan below. Any other agent (Codex, OpenCode, Antigravity) or
  // a card whose agent is unknown from its hooks but plain from its launch line keeps its own name, so a kill
  // never lands on an unrelated Claude (Nov 23 2026: an OpenCode card used to scan for `claude`).
  const processName = (cliSource && cliSource !== 'claude')
    ? cliSource
    : (agentKindOfCommand(launchCommand) ?? 'claude');
  if (session?.cachedPid) {
    const validCachedPid = validatePid(session.cachedPid);
    if (validCachedPid) {
      try {
        process.kill(validCachedPid, 0); // signal 0 = liveness check
        log.debug('findProcess', `session=${sessionId?.slice(0, 8)} -> cached pid=${validCachedPid}`);
        return validCachedPid;
      } catch {
        log.debug('findProcess', `session=${sessionId?.slice(0, 8)} cached pid=${validCachedPid} is dead, re-scanning`);
        pidToSession.delete(validCachedPid);
        session.cachedPid = null;
      }
    } else {
      session.cachedPid = null;
    }
  }

  // Several Codex threads can share one host process, and several Codex
  // terminals can share one cwd. Without a verified cached PID, pgrep + cwd/TTY
  // is not strong enough to choose which process the user intended to kill.
  // The exact managed PTY is torn down separately by the terminal transport.
  if (processName !== 'claude') {
    log.debug('findProcess', `session=${sessionId?.slice(0, 8)} has no live cached ${processName} pid; refusing ambiguous fallback scan`);
    return null;
  }

  const myPid = process.pid;
  log.debug('findProcess', `session=${sessionId?.slice(0, 8)} projectPath=${projectPath}`);

  const claimedPids = new Set<number>();
  for (const [pid, sid] of pidToSession) {
    if (sid !== sessionId) claimedPids.add(pid);
  }
  if (claimedPids.size > 0) {
    log.debug('findProcess', `PIDs claimed by other sessions: [${[...claimedPids].join(', ')}]`);
  }

  try {
    if (process.platform === 'win32') {
      if (!projectPath) return null;
      const psScript = `
        $procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${processName}*' -and $_.ProcessId -ne ${myPid} }
        foreach ($p in $procs) {
          try {
            $proc = Get-Process -Id $p.ProcessId -ErrorAction Stop
            if ($proc.Path) {
              $cwd = (Get-Process -Id $p.ProcessId).Path | Split-Path
            }
          } catch {}
        }
        if ($procs.Count -gt 0) { $procs[0].ProcessId }
      `;
      const out = execSync(
        `powershell -NoProfile -Command "${psScript.replace(/"/g, '\\"')}"`,
        { encoding: 'utf-8', timeout: 5000 }
      );
      const pid = validatePid(out.trim());
      if (pid) cachePid(pid, sessionId, session, pidToSession);
      return pid || null;
    } else {
      let pidsOut: string;
      try {
        pidsOut = execFileSync('pgrep', ['-f', processName], { encoding: 'utf-8', timeout: 5000 });
      } catch {
        pidsOut = ''; // pgrep exits non-zero when no matches
      }
      const pids = pidsOut.trim().split('\n')
        .map(p => validatePid(p.trim()))
        .filter((p): p is number => p !== null && p !== myPid);

      log.debug('findProcess', `pgrep found ${pids.length} ${processName} pids: [${pids.join(', ')}]`);

      if (pids.length === 0) return null;

      if (projectPath) {
        for (const pid of pids) {
          if (claimedPids.has(pid)) {
            log.debug('findProcess', `pid=${pid} SKIP (claimed by session ${pidToSession.get(pid)?.slice(0, 8)})`);
            continue;
          }
          try {
            let cwd: string;
            if (process.platform === 'darwin') {
              const out = execFileSync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', String(pid)], { encoding: 'utf-8', timeout: 3000 });
              const nLine = out.split('\n').find(l => l.startsWith('n'));
              cwd = nLine ? nLine.slice(1).trim() : '';
            } else {
              cwd = execFileSync('readlink', [`/proc/${pid}/cwd`], { encoding: 'utf-8', timeout: 3000 }).trim();
            }
            const match = cwd === projectPath;
            log.debug('findProcess', `pid=${pid} cwd="${cwd}" ${match ? 'MATCH' : 'no match'}`);
            if (match) {
              cachePid(pid, sessionId, session, pidToSession);
              return pid;
            }
          } catch (e: unknown) {
            log.debug('findProcess', `pid=${pid} cwd lookup failed: ${(e as Error).message?.split('\n')[0]}`);
            continue;
          }
        }
        log.debug('findProcess', `no cwd match found, trying tty fallback`);
      }

      for (const pid of pids) {
        if (claimedPids.has(pid)) continue;
        try {
          const tty = execFileSync('ps', ['-o', 'tty=', '-p', String(pid)], { encoding: 'utf-8', timeout: 3000 }).trim();
          log.debug('findProcess', `fallback pid=${pid} tty=${tty || 'NONE'}`);
          if (tty && tty !== '??' && tty !== '?') {
            log.debug('findProcess', `FALLBACK returning pid=${pid} (first unclaimed with tty)`);
            cachePid(pid, sessionId, session, pidToSession);
            return pid;
          }
        } catch { continue; }
      }

      const unclaimed = pids.find(p => !claimedPids.has(p));
      log.debug('findProcess', `last resort returning pid=${unclaimed || 'null'}`);
      if (unclaimed) cachePid(unclaimed, sessionId, session, pidToSession);
      return unclaimed || null;
    }
  } catch (e: unknown) {
    log.error('findProcess', `ERROR: ${(e as Error).message}`);
  }
  return null;
}

function cachePid(
  pid: number,
  sessionId: string,
  session: Session | null | undefined,
  pidToSession: Map<number, string>,
): void {
  pidToSession.set(pid, sessionId);
  if (session) session.cachedPid = pid;
  log.debug('findProcess', `CACHED pid=${pid} -> session=${sessionId?.slice(0, 8)}`);
}
