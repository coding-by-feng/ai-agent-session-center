// test/shellReady.test.ts — when a new terminal's shell takes a command (Dec 24 2026).
// AASC types the agent's launch line once the shell waits for one. It looked only at the prompt's last character
// ($ % # >). zsh switches bracketed paste on right after its prompt, so no zsh prompt ever matched: 472 of 473 launches
// waited the full 2 s. The bytes are recorded from zsh 5.9 (a prompt that is only a path) and macOS's bash 3.2.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { SHELL_SETTLE_MS, whenShellReady } from '../server/shellReady.js';

const LIMIT = 2_000;
let data: (chunk: string) => void;
let exit: () => void;
let open: number;

/** The PTY's two events, as node-pty hands them out. */
const pty = () => {
  open = 0;
  const listen = <T>(keep: (fn: T) => void) => (fn: T) => { keep(fn); open += 1; return { dispose: () => { open -= 1; } }; };
  return { onData: listen<(d: string) => void>((fn) => { data = fn; }), onExit: listen<() => void>((fn) => { exit = fn; }) };
};

/** What it answered, and after how long. */
function start(): { ready: boolean | null; at: number } {
  const t0 = Date.now();
  const box = { ready: null as boolean | null, at: -1 };
  void whenShellReady(pty() as never, 'term-1', LIMIT).then((ready) => { box.ready = ready; box.at = Date.now() - t0; });
  return box;
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ZSH_PATH_PROMPT = ['\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m      \r \r', '\x1b]2;me@mac:~/app\x07\x1b]1;~/app\x07', '\x1b]7;file://mac.local/app\x1b\\', '\r\x1b[0m\x1b[27m\x1b[24m\x1b[J\x1b[32m/Users/me/app\x1b[00m \x1b[K'];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('whenShellReady', () => {
  it('hears zsh’s line editor start to read, whatever the prompt looks like', async () => {
    const shell = start();
    for (const chunk of ZSH_PATH_PROMPT) data(chunk);
    await pass(300);
    expect(shell.ready).toBeNull();
    data('\x1b[?1h\x1b=');
    data('\x1b[?2004h');
    await pass(SHELL_SETTLE_MS);
    expect(shell).toEqual({ ready: true, at: 300 + SHELL_SETTLE_MS });
    expect(open).toBe(0);
  });

  it('also when the signal comes in two pieces, or in the prompt’s own chunk', async () => {
    const split = start();
    data('~/app ');
    data('\x1b[?20');
    data('04h');
    await pass(SHELL_SETTLE_MS);
    expect(split.ready).toBe(true);

    const joined = start();
    data('me@mac ~ % \x1b[K\x1b[?1h\x1b=\x1b[?2004h');
    await pass(SHELL_SETTLE_MS);
    expect(joined.ready).toBe(true);
  });

  it('is not fooled by a shell that switched it off again to run something', async () => {
    const shell = start();
    data('\x1b[?2004h~/app \x1b[?2004l\r\n');
    data('loading…');
    await pass(1_000);
    expect(shell.ready).toBeNull();
    data('\r\n~/app \x1b[?2004h');
    await pass(SHELL_SETTLE_MS);
    expect(shell.ready).toBe(true);
  });

  it.each(['me$ ', 'me@mac ~ % ', 'root# ', 'PS C:\\> '])('knows the prompt %j of a shell without the signal', async (prompt) => {
    const shell = start();
    data('\r\nThe default interactive shell is now zsh.\r\n\x1b[?1034h');
    await pass(SHELL_SETTLE_MS);
    expect(shell.ready).toBeNull();
    data(prompt);
    await pass(SHELL_SETTLE_MS);
    expect(shell.ready).toBe(true);
  });

  it('waits for a quiet moment: a banner’s line may end like a prompt', async () => {
    const shell = start();
    data('Load average > ');
    await pass(SHELL_SETTLE_MS - 10);
    data('0.4\r\n');
    await pass(SHELL_SETTLE_MS);
    expect(shell.ready).toBeNull();
  });

  it('says no when the shell exits, or never shows a sign', async () => {
    const gone = start();
    exit();
    await pass(0);
    expect(gone.ready).toBe(false);
    expect(open).toBe(0);

    const silent = start();
    data('nothing like a prompt');
    await pass(LIMIT);
    expect(silent).toEqual({ ready: false, at: LIMIT });
    expect(open).toBe(0);
  });
});
