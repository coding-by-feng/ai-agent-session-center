/**
 * Sending a composed prompt to a terminal's PTY (queue Auto-Enter / "send now").
 *
 * Auto-Enter quirk: CLI TUIs such as Claude Code / Codex treat
 * `text + "\r"` arriving in a SINGLE pty read as a bracketed-paste-like burst
 * and insert the trailing carriage return as a literal newline — so the prompt
 * is typed but never submitted. Writing the prompt text, pausing briefly so the
 * TUI has consumed it, then writing a STANDALONE "\r" makes the carriage return
 * register as a real Enter keypress. This mirrors the working manual flow (paste
 * the text, then press Enter as a separate keystroke).
 */

/** Pause between the prompt-text write and the submitting Enter keystroke. */
export const SUBMIT_ENTER_DELAY_MS = 1000;

/**
 * The same pause when uploaded image paths were appended to the prompt. Claude
 * Code takes a pasted image path in slowly — ~1.3 s on an idle CLI, longer while
 * SessionStart hooks run after a /clear — and an Enter that lands before it is
 * done is swallowed: the text sits in the input box, unsent. 1 s lost that race.
 * Anything slower still is caught by the queue's Enter retry (submitConfirm.ts).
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

/** The submit delay for a prompt carrying `imageCount` appended image paths, `textLength` characters long. */
export function submitDelayFor(imageCount: number, textLength = 0): number {
  const base = imageCount <= 0 ? SUBMIT_ENTER_DELAY_MS : IMAGE_SUBMIT_ENTER_DELAY_MS + (imageCount - 1) * EXTRA_IMAGE_ENTER_DELAY_MS;
  const extra = textLength > LONG_PASTE_CHARS ? Math.ceil((textLength - LONG_PASTE_CHARS) / 1_000) * PASTE_DELAY_PER_1000_MS : 0;
  return base + extra;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function writeToTerminalApi(terminalId: string, data: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/terminals/${terminalId}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * What a prompt with attached images types: the text, then one image path per line. With no
 * text (an image-only prompt, Nov 8 2026) just the paths — a leading "\n" would be a stray
 * blank line first. Mirrors the server's phone path (`server/promptSubmit.ts`).
 */
export function withImagePaths(text: string, paths: readonly string[]): string {
  if (paths.length === 0) return text;
  return [...(text ? [text] : []), ...paths].join('\n');
}

/**
 * Write `text` to the terminal, then — when `autoEnter` is set — submit it with a
 * SEPARATE Enter keystroke (`\r`) after `delayMs`. The submit `\r` is never
 * concatenated onto the text (that is the bug this avoids). Returns true only if
 * every attempted write succeeded; if the text write fails, no Enter is sent.
 */
export async function sendPromptToTerminal(
  terminalId: string,
  text: string,
  autoEnter: boolean,
  delayMs: number = SUBMIT_ENTER_DELAY_MS,
): Promise<boolean> {
  const textOk = await writeToTerminalApi(terminalId, text);
  if (!textOk) return false;
  if (!autoEnter) return true;
  await sleep(delayMs);
  return pressEnterInTerminal(terminalId);
}

/** Press Enter alone — the standalone `\r` that submits whatever is in the input box. */
export function pressEnterInTerminal(terminalId: string): Promise<boolean> {
  return writeToTerminalApi(terminalId, '\r');
}
