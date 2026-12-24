/**
 * When Enter is pressed after a typed prompt, and when it is pressed again. The Mac's one sender uses all of it
 * (server/promptSubmit.ts); the phone's terminal box uses the first pause (terminalCompose.ts).
 *
 * Claude Code and Codex read `text + "\r"` in a single write as a paste, and the Enter lands as a newline in the input box:
 * so the text goes first, and a lone "\r" follows once the CLI has taken the text in.
 */

/** The pause between the text and its Enter. */
export const SUBMIT_ENTER_DELAY_MS = 1000;

/**
 * The same pause when image paths follow the text. Claude Code takes a pasted image path in slowly (~1.3 s when idle, longer
 * while SessionStart hooks run after a /clear), and an Enter that lands before it is done is swallowed: 1 s lost that race.
 */
export const IMAGE_SUBMIT_ENTER_DELAY_MS = 2500;
/** And this much more for each image after the first (Oct 21 2026: up to 10 a prompt, so 10 wait 5.2 s). */
export const EXTRA_IMAGE_ENTER_DELAY_MS = 300;

/**
 * A long text reaches the CLI as several pastes, and it takes them in one by one. An Enter that lands before the last
 * one is in sends the prompt cut short, and the rest waits in the input box for the next prompt (Dec 18 2026: 13.8k
 * characters lost ~900 to a 1 s pause). So past LONG_PASTE_CHARS, each further 1,000 characters waits this much more.
 */
export const LONG_PASTE_CHARS = 1_000;
export const PASTE_DELAY_PER_1000_MS = 150;

/** The pause for a prompt with `imageCount` image paths, `textLength` characters long. */
export function submitDelayFor(imageCount: number, textLength = 0): number {
  const base = imageCount <= 0 ? SUBMIT_ENTER_DELAY_MS : IMAGE_SUBMIT_ENTER_DELAY_MS + (imageCount - 1) * EXTRA_IMAGE_ENTER_DELAY_MS;
  const extra = textLength > LONG_PASTE_CHARS ? Math.ceil((textLength - LONG_PASTE_CHARS) / 1_000) * PASTE_DELAY_PER_1000_MS : 0;
  return base + extra;
}

/**
 * When Enter is pressed again, measured from the first one, while nothing shows that the CLI took the prompt. The last one
 * stays well inside the queue's 5-minute no-work fallback, after which the next item would go in.
 */
export const SUBMIT_RETRY_AFTER_MS: readonly number[] = [3_000, 8_000, 15_000, 30_000, 60_000];

/** How long the last Enter gets to be noticed before the send is given up. */
export const SUBMIT_GIVE_UP_GRACE_MS = 15_000;

/** When a send that nothing acknowledged is given up. */
export const SUBMIT_GIVE_UP_AFTER_MS = SUBMIT_RETRY_AFTER_MS[SUBMIT_RETRY_AFTER_MS.length - 1] + SUBMIT_GIVE_UP_GRACE_MS;

/**
 * The repeats already due `elapsedMs` after the Enter. It becomes the new count after a repeat, so one that comes late (a
 * Mac that slept) presses Enter once, not once for each it missed.
 */
export function retriesElapsed(elapsedMs: number): number {
  return SUBMIT_RETRY_AFTER_MS.filter((after) => after <= elapsedMs).length;
}

/** What to do `elapsedMs` after the Enter when it was repeated `attempts` times and nothing acknowledged the prompt. */
export function submitRetryDecision(attempts: number, elapsedMs: number): 'retry' | 'wait' | 'give-up' {
  const dueAfter = SUBMIT_RETRY_AFTER_MS[attempts];
  if (dueAfter !== undefined) return elapsedMs >= dueAfter ? 'retry' : 'wait';
  return elapsedMs >= SUBMIT_GIVE_UP_AFTER_MS ? 'give-up' : 'wait';
}
