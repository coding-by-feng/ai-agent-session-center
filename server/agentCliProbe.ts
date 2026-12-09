/**
 * agentCliProbe.ts — which agent CLIs this computer can start (Dec 8 2026), so the + NEW menu can offer OpenCode and
 * Antigravity once they are installed, not only once they are turned on in Settings → Hooks.
 *
 * Asked of a login shell, the way a dashboard terminal finds them: the desktop app's own PATH is the minimal one
 * macOS gives an app (no Homebrew, no ~/.opencode/bin). Never synchronous on the event loop (Key Invariants), one
 * probe at a time, and the answer is kept for PROBE_TTL_MS.
 */
import { execFile } from 'node:child_process';
import { AGENT_KINDS, type AgentKind } from '../src/lib/agentKinds.js';

export const PROBE_TTL_MS = 5 * 60_000;
export const PROBE_TIMEOUT_MS = 8_000;

/** Runs `script` in a login shell and resolves to its stdout ('' on any failure). */
export type ShellRunner = (script: string, timeoutMs: number) => Promise<string>;

/** The commands are fixed words from AGENT_KINDS: nothing from a request reaches the script. */
const COMMANDS = AGENT_KINDS.map((a) => a.command);
const SCRIPT = `for c in ${COMMANDS.join(' ')}; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done`;

export const loginShellRunner: ShellRunner = (script, timeoutMs) =>
  new Promise((resolve) => {
    const shell = process.env.SHELL && process.env.SHELL.startsWith('/') ? process.env.SHELL : '/bin/zsh';
    execFile(shell, ['-lc', script], { timeout: timeoutMs, maxBuffer: 64 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout));
    });
  });

export interface AgentCliProbe {
  /** The agents whose command a login shell finds, in AGENT_KINDS order. */
  installed: () => Promise<AgentKind[]>;
}

export function createAgentCliProbe(run: ShellRunner = loginShellRunner, now: () => number = Date.now): AgentCliProbe {
  let cached: { at: number; kinds: AgentKind[] } | null = null;
  let inFlight: Promise<AgentKind[]> | null = null;
  return {
    installed() {
      if (cached && now() - cached.at < PROBE_TTL_MS) return Promise.resolve(cached.kinds);
      inFlight ??= run(SCRIPT, PROBE_TIMEOUT_MS)
        .then((out) => {
          const found = new Set(out.split('\n').map((l) => l.trim()));
          const kinds = AGENT_KINDS.filter((a) => found.has(a.command)).map((a) => a.id);
          // An empty answer (the shell failed or timed out) is not cached: the next ask tries again.
          if (kinds.length > 0) cached = { at: now(), kinds };
          return kinds;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}
