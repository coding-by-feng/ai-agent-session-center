/**
 * @module updateBannerDetector
 * Spots Claude Code's "✔ Update installed · /restart to apply" line in a terminal's PTY output
 * (Dec 2 2026). Claude updates its binary in the background, but a running CLI keeps the old
 * one until it is restarted; this is what lets AASC restart the session by itself
 * (`cliUpdateRestart.ts`).
 *
 * Reads only LIVE output (the `onData` path): the screen a restart or desktop restore paints back
 * from the saved ring (`scrollbackStore.ts`) never comes through here, so the old banner in it
 * cannot restart the new process again.
 *
 * Once per terminal: the banner stays on screen and a TUI redraw repaints it, so the first
 * sighting is the only signal. A restart opens a new terminal id, which starts clean.
 */
import { stripAnsi } from '../src/lib/ansi.js';

/** Words may be glued together once the cursor moves between them are stripped. */
export const UPDATE_BANNER_RE = /Update\s*installed[\s\S]{0,40}?\/restart\s*to\s*apply/i;

const CARRY_BYTES = 256;

const carry = new Map<string, string>();
const seen = new Set<string>();

/** True on the first chunk of this terminal's output that completes the banner; false otherwise. */
export function scanUpdateBanner(terminalId: string, chunk: string): boolean {
  if (!chunk || seen.has(terminalId)) return false;
  const text = (carry.get(terminalId) ?? '') + stripAnsi(chunk);
  if (UPDATE_BANNER_RE.test(text)) {
    seen.add(terminalId);
    carry.delete(terminalId);
    return true;
  }
  carry.set(terminalId, text.slice(-CARRY_BYTES));
  return false;
}

/** Forget a terminal (closed). */
export function forgetUpdateBanner(terminalId: string): void {
  carry.delete(terminalId);
  seen.delete(terminalId);
}

/** @internal — test only. */
export function __resetUpdateBannerForTest(): void {
  carry.clear();
  seen.clear();
}
