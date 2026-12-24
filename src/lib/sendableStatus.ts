/**
 * True when the session's current status indicates the CLI prompt box is
 * ready to receive a new prompt. 'idle' is included because slash commands
 * (/clear, /compact) and post-2-minute auto-idle leave the session in this
 * state while the CLI is still ready to receive input. 'input' is not (Dec 24
 * 2026): the agent has asked something, and a prompt typed there would answer it.
 *
 * Its own import-free module so the `aasc` terminal client (cli/client) uses the
 * queue's exact rule without pulling the queue's store types in; queueScheduler.ts
 * re-exports it for every existing caller.
 */
export function isSendableStatus(status: string): boolean {
  return status === 'waiting' || status === 'idle';
}

/** The agent waits for an answer, to a permission or a question of its own: nothing else may be typed. */
export function isAskingStatus(status: string): boolean {
  return status === 'approval' || status === 'input';
}
