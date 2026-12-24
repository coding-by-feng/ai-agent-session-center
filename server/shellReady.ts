/**
 * @module shellReady
 * When does a new terminal's shell wait for a command? AASC types the agent's launch line then.
 *
 * zsh, bash 5.1+ and fish switch bracketed paste on (`ESC[?2004h`) at the moment their line editor starts to read, so
 * that says it exactly. Until Dec 24 2026 only the prompt's last character was looked at ($ % # >). The switch comes
 * after the prompt, so no zsh prompt ever matched: 472 of 473 launches waited the full 2 s. The character still decides
 * for a shell without the switch (macOS's bash 3.2, sh, a remote dash).
 */
import type { IDisposable, IPty } from 'node-pty';
import log from './logger.js';

/** Output must be quiet this long: a banner's lines come in bursts, and one may end like a prompt. */
export const SHELL_SETTLE_MS = 50;
/** The newest output that is kept to look at. */
const BUFFER_CHARS = 4_096;
/** A longer last line is output, not a prompt. */
const MAX_PROMPT_CHARS = 200;

const PASTE_ON = '\x1b[?2004h';
const PASTE_OFF = '\x1b[?2004l';
const PROMPT_END_RE = /[#$%>]\s*$/;
/** Colours, cursor moves, private modes and titles. */
// eslint-disable-next-line no-control-regex
const ESCAPES_RE = /\x1b\[[?0-9;]*[a-zA-Z]|\x1b\].*?(?:\x07|\x1b\\)|\x1b[=>]/g;

/** Does the output so far end with a shell waiting for a command? */
function waitsForCommand(output: string): boolean {
  const on = output.lastIndexOf(PASTE_ON);
  if (on >= 0 && on > output.lastIndexOf(PASTE_OFF)) return true;
  const lastLine = output.replace(ESCAPES_RE, '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).pop() ?? '';
  return lastLine.length < MAX_PROMPT_CHARS && PROMPT_END_RE.test(lastLine);
}

/** Resolves true once the shell waits for a command; false when it exited, or `timeoutMs` passed without a sign of it. */
export function whenShellReady(pty: Pick<IPty, 'onData' | 'onExit'>, terminalId: string, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let buffer = '';
    let settle: ReturnType<typeof setTimeout> | null = null;
    const listeners: IDisposable[] = [];
    const finish = (ready: boolean): void => {
      clearTimeout(limit);
      if (settle) clearTimeout(settle);
      listeners.splice(0).forEach((l) => l.dispose());
      resolve(ready);
    };
    const limit = setTimeout(() => {
      log.warn('pty', `The shell of ${terminalId} showed no prompt in ${timeoutMs} ms: sending the command anyway`);
      finish(false);
    }, timeoutMs);
    listeners.push(
      pty.onData((data) => {
        buffer = (buffer + data).slice(-BUFFER_CHARS);
        if (settle) clearTimeout(settle);
        settle = setTimeout(() => { if (waitsForCommand(buffer)) finish(true); }, SHELL_SETTLE_MS);
      }),
      pty.onExit(() => finish(false)),
    );
  });
}
