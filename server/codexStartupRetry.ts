/**
 * codexStartupRetry — one automatic relaunch for a Codex that failed to start (Dec 11 2026).
 *
 * After an AASC restart, a restored Codex sometimes stops at
 * `Error: account/read failed: … workspace routing discovery timed out (code -32603)` and never takes a
 * prompt: the card looked idle but was dead until someone pressed Restart. interruptionDetector.ts reports
 * that line as `startup_failed`; the session store passes it here for a Codex that has not started a turn.
 *
 * The first failure is relaunched once, after `CODEX_STARTUP_RETRY_DELAY_MS`, through the toolbar Restart
 * path (a fresh PTY, the same card). A second failure within `CODEX_STARTUP_RETRY_WINDOW_MS`, or a relaunch
 * that is refused, is not retried: the card gets `startupError` and the Formatted view shows it with a
 * Restart button. One retry per window, so an outage never turns into a relaunch loop.
 */

export const CODEX_STARTUP_RETRY_DELAY_MS = 5_000;
export const CODEX_STARTUP_RETRY_WINDOW_MS = 10 * 60_000;

export type CodexStartupOutcome = 'retrying' | 'gave-up';

export interface CodexStartupRetryDeps {
  /** Relaunch the card; true when the restart went through. */
  restart: (sessionId: string) => Promise<boolean>;
  /** Show the failure on the card. `retried`: AASC already relaunched it once. */
  markFailed: (sessionId: string, line: string, retried: boolean) => void;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => void;
}

export interface CodexStartupRetry {
  onFailure: (sessionId: string, line: string) => CodexStartupOutcome;
}

export function createCodexStartupRetry(deps: CodexStartupRetryDeps): CodexStartupRetry {
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? ((fn, ms) => { setTimeout(fn, ms).unref?.(); });
  /** sessionId → when its automatic relaunch was started. */
  const retriedAt = new Map<string, number>();

  return {
    onFailure(sessionId, line) {
      const at = retriedAt.get(sessionId);
      if (at !== undefined && now() - at < CODEX_STARTUP_RETRY_WINDOW_MS) {
        deps.markFailed(sessionId, line, true);
        return 'gave-up';
      }
      retriedAt.set(sessionId, now());
      schedule(() => {
        void deps.restart(sessionId)
          .catch(() => false)
          .then((ok) => { if (!ok) deps.markFailed(sessionId, line, false); });
      }, CODEX_STARTUP_RETRY_DELAY_MS);
      return 'retrying';
    },
  };
}
