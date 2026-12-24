// terminalQuestionNudge.ts — "read this terminal's screen soon" (Dec 24 2026), for code that learns the card began to
// wait without the terminal printing anything new: the approval timer, a hook. Import-free, so anything may call it.

let nudge: ((terminalId: string) => void) | null = null;

export function registerQuestionNudge(cb: (terminalId: string) => void): void {
  nudge = cb;
}

export function nudgeQuestionWatch(terminalId: string): void {
  nudge?.(terminalId);
}
