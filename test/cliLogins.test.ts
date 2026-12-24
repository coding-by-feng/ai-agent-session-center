// test/cliLogins.test.ts — reading a login terminal and entering its code. The outputs are the CLIs' own bytes (Claude Code
// 2.1.358, Codex 0.179.0, recorded with no account); the links' secrets are replaced.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCliLogins, readLogin, type CliLogins } from '../server/cliLogins.js';

const PAGE = 'https://claude.ai/oauth/authorize?z-SAMPLE_sample-0123456789';
const CLAUDE = `claude auth login && exit\r\nOpening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${PAGE}\x07\x1b[94m${PAGE}\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > `;
const REFUSED = `${CLAUDE}abc\r\r\nThat doesn't look like the full code. Copy all of it, including the # in the middle.\r\nPaste code here if prompted > `;
const CODEX = 'Follow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n1. Open this link in your browser and sign in to your account\r\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\r\n\r\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\r\n   \x1b[94mABCD-EFGHJ\x1b[0m\r\n\r\n';

describe('readLogin', () => {
  it('reads Claude’s page and that it takes a code', () => {
    expect(readLogin('claude', CLAUDE)).toEqual({ url: PAGE, code: null, takesCode: true, problem: null });
  });

  it('says what was wrong with a code, until another is tried', () => {
    expect(readLogin('claude', REFUSED)).toMatchObject({ takesCode: true, problem: expect.stringMatching(/^That doesn't look like the full code/) });
    expect(readLogin('claude', `${REFUSED}abcdefgh#error`)).toMatchObject({ takesCode: false, problem: null });
    expect(readLogin('claude', `${CLAUDE}abcdefgh#x\r\nLogin failed: expired\r\n`)).toMatchObject({ takesCode: false, problem: 'Login failed: expired' });
  });

  it('reads Codex’s page and its code', () => {
    expect(readLogin('codex', CODEX)).toEqual({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-EFGHJ', takesCode: false, problem: null });
  });

  it.each(['http://claude.ai/x', 'https://claude.ai.evil.example/x', 'https://evil.example/claude.ai', 'https://claude.ai@evil.example/'])('never offers %s', (url) => {
    expect(readLogin('claude', `visit: ${url}\r\n`).url).toBeNull();
  });
});

describe('createCliLogins', () => {
  let out: string | null;
  let inFront: boolean;
  let write: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;
  let logins: CliLogins;
  beforeEach(() => {
    out = CLAUDE; inFront = true; write = vi.fn(); close = vi.fn();
    logins = createCliLogins({ tail: () => out, exists: () => out !== null, agentInFront: () => inFront, write, close });
    logins.opened('t1', 'claude', 'phone-1');
  });

  it('types the code, then Enter', () => {
    expect(logins.enterCode('t1', 'phone-1', 'code#state')).toBe(true);
    expect(write.mock.calls).toEqual([['t1', 'code#state'], ['t1', '\r']]);
  });

  it('is only for the device that opened it, and this Mac', () => {
    expect(logins.progress('t1', 'phone-2')).toBeNull();
    expect(logins.enterCode('t1', 'phone-2', 'code#state')).toBe(false);
    expect(logins.cancel('t1', 'phone-2')).toBe(false);
    expect(logins.progress('t1', '')).toMatchObject({ state: 'open', url: PAGE });
    expect(logins.progress('t2', '')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it('types nothing into a shell, or when Claude is not asking', () => {
    inFront = false;
    expect(logins.enterCode('t1', 'phone-1', 'code#state')).toBe(false);
    inFront = true; out = 'Opening browser to sign in…';
    expect(logins.enterCode('t1', 'phone-1', 'code#state')).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('is finished once its terminal closed, stopped when the CLI ended and left the shell', () => {
    inFront = false;
    expect(logins.progress('t1', 'phone-1')).toMatchObject({ state: 'stopped' });
    out = null;
    expect(logins.progress('t1', 'phone-1')).toMatchObject({ state: 'finished', url: null });
  });

  it('finds the one already open, and closes it on cancel', () => {
    expect(logins.openOne('claude', 'phone-1')).toBe('t1');
    expect(logins.openOne('claude', 'phone-2')).toBeNull();
    expect(logins.openOne('codex', 'phone-1')).toBeNull();
    expect(logins.cancel('t1', 'phone-1')).toBe(true);
    expect(close).toHaveBeenCalledWith('t1');
    expect(logins.openOne('claude', 'phone-1')).toBeNull();
  });
});
