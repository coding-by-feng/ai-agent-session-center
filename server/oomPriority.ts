// oomPriority.ts — which process Linux ends first when memory runs out (Nov 2026).
//
// A small server (2 GB, often with no swap) runs out of memory when one session's build or test run
// balloons. The kernel then ends a process, and nothing said which. Every terminal's first process is
// marked here as a better victim than the server; whatever it starts (the agent CLI, its MCP servers,
// its builds) inherits the mark. The server keeps its own score, so one session's work ends and the
// server, with every other session, lives. Raising a child's score needs no privilege.
//
// The other half is the systemd unit's `OOMPolicy=continue` (cli/server/service.ts): with systemd's
// default, the service is stopped as a whole whenever the kernel kills anything inside it.
import { writeFileSync } from 'fs';

/** 0 is "no preference"; systemd gives a user's processes 100–200. Higher is ended sooner (max 1000). */
export const AGENT_OOM_SCORE_ADJ = 500;

interface OomDeps {
  platform: NodeJS.Platform;
  write: (path: string, value: string) => void;
}

const defaults: OomDeps = { platform: process.platform, write: (path, value) => writeFileSync(path, value) };

/**
 * Mark a just-spawned terminal process. Synchronous on purpose: a write to /proc takes microseconds,
 * and it has to land before the shell starts anything. Best effort: false when it did not apply.
 */
export function preferAsOomVictim(pid: number, deps: OomDeps = defaults): boolean {
  if (deps.platform !== 'linux') return false;
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    deps.write(`/proc/${pid}/oom_score_adj`, String(AGENT_OOM_SCORE_ADJ));
    return true;
  } catch {
    return false; // already gone, or a kernel that refuses: the terminal still works
  }
}
