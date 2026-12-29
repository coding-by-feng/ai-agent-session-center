/**
 * @module agentDrawnWatch
 * When a relaunched OpenCode or Antigravity card can leave `connecting` (Dec 29 2026).
 *
 * Neither CLI reports a resumed session before its first prompt (`opencode -s <id>` and `agy --conversation <id>`
 * send no SessionStart), so a restarted, resumed, reconnected or switched card sat in `connecting` for the 2-minute
 * resume timeout, longer than a held prompt waits, and was then marked "startup unconfirmed", which refuses every
 * prompt after it. AASC has no reader for either screen, so unlike Codex's watch (codexReadyWatch.ts) this one can't
 * name the input row. It asks for less, and still for more than a new card of these agents needs (3 s): the agent is
 * the terminal's foreground program, it has drawn text of its own, and the drawing has settled.
 *
 * Import-free on purpose: sessionStore wires the terminal in, the tests drive it with fakes.
 */

export const AGENT_DRAWN_POLL_MS = 250;
/** How long the screen must stay still after the agent drew. */
export const AGENT_DRAWN_QUIET_MS = 1_500;
/** An agent that never stops drawing (an animated start screen) counts as ready this long after its first text. */
export const AGENT_DRAWN_MAX_MS = 10_000;

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
/** Text, not only cursor moves and colour queries: a TUI sends those before it has anything to show. */
const drawsText = (chunk: string): boolean => /[\p{L}\p{N}]/u.test(chunk.replace(ANSI_RE, ''));

export interface AgentDrawnWatchDeps {
  /** Is the start still unconfirmed? Anything ending it first (a hook, a kill) ends the watch. */
  stillWaiting: () => boolean;
  /** Is the agent the terminal's foreground program right now? */
  inFront: () => boolean;
  /** Listen to the terminal's output from now on; returns the unsubscribe. */
  tapOutput: (listener: (chunk: string) => void) => () => void;
  onReady: () => void;
  now?: () => number;
}

/** Start watching. Returns a cancel function; the watch also ends by itself once it fires or the start is settled. */
export function watchAgentDrawn(deps: AgentDrawnWatchDeps): () => void {
  const now = deps.now ?? Date.now;
  let firstTextAt: number | undefined;
  let lastOutputAt = 0;
  let stopped = false;
  // What the shell prints (its prompt, the echoed launch line) comes while the shell is in front, and never counts.
  const untap = deps.tapOutput((chunk) => {
    if (stopped || !deps.inFront()) return;
    lastOutputAt = now();
    if (firstTextAt === undefined && drawsText(chunk)) firstTextAt = lastOutputAt;
  });
  const timer = setInterval(() => {
    if (stopped) return;
    if (!deps.stillWaiting()) return stop();
    if (firstTextAt === undefined) return;
    if (!deps.inFront()) {
      // It drew and left: a resume that failed, before the line's `||` starts the agent afresh.
      firstTextAt = undefined;
      return;
    }
    if (now() - lastOutputAt < AGENT_DRAWN_QUIET_MS && now() - firstTextAt < AGENT_DRAWN_MAX_MS) return;
    stop();
    deps.onReady();
  }, AGENT_DRAWN_POLL_MS);
  // Never keeps a test file or a shutting-down server alive.
  timer.unref?.();
  function stop(): void {
    stopped = true;
    clearInterval(timer);
    untap();
  }
  return stop;
}
