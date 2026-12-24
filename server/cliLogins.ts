// cliLogins.ts — a CLI login another screen can finish (Dec 24 2026): the sign-in page's address read off the login
// terminal, and the code from that page typed back into it. Recorded from Claude Code 2.1.358 and Codex 0.179.0.
//
// A login belongs to the device that opened it, or to this Mac: whoever enters the code decides which account this
// machine uses.

import { stripAnsi } from '../src/lib/ansi.js';
import type { CliLoginProgress } from '../src/types/cliAuth.js';
import type { AgentCli } from '../src/types/cliVersions.js';

/** Where the two CLIs send people to sign in. Any other address on the screen is not offered. */
const SIGN_IN_HOSTS: Readonly<Record<AgentCli, ReadonlySet<string>>> = {
  claude: new Set(['claude.ai', 'claude.com', 'platform.claude.com', 'console.anthropic.com']),
  codex: new Set(['auth.openai.com', 'chatgpt.com']),
};
// eslint-disable-next-line no-control-regex
const URL_RE = /https:\/\/[^\s\x07\x1b"'<>]+/gu;
/** Codex's one-time code: `JCBA-TGFFR`. */
const DEVICE_CODE_RE = /^\s*([A-Z0-9]{4}-[A-Z0-9]{4,6})\s*$/mu;
const PASTE_RE = /Paste code here if prompted\s*>/gu;
const PROBLEM_RE = /^(?!.*(?:Paste code here|https:)).*(?:doesn['’]t look like|invalid|expired|failed|error|command not found).*$/gimu;
const TAIL_BYTES = 16 * 1024;

/** What went wrong since the last code: nothing while a new one is being tried. `turns`: the text between prompts. */
function problemIn(turns: readonly string[]): string | null {
  const last = turns.at(-1) ?? '';
  // A code is echoed on its prompt's own line, which is not a message.
  const said = last.trim() === '' ? turns.at(-2) ?? '' : last;
  return said.split('\n').slice(1).join('\n').match(PROBLEM_RE)?.at(-1)?.trim().slice(0, 200) ?? null;
}

export interface LoginTerminals {
  /** The end of what the terminal printed, or null when it is gone. */
  tail(terminalId: string, bytes: number): string | null;
  exists(terminalId: string): boolean;
  /** Its CLI is in front, so keys go to it and not to the shell. */
  agentInFront(terminalId: string): boolean;
  write(terminalId: string, data: string): void;
  close(terminalId: string): void;
}

interface Login {
  cli: AgentCli;
  /** '' is this Mac. */
  device: string;
}

const isSignInPage = (cli: AgentCli, raw: string): boolean => {
  try {
    return SIGN_IN_HOSTS[cli].has(new URL(raw).hostname);
  } catch {
    return false;
  }
};

/** What a login terminal shows. A Codex login on this Mac finishes in its browser and shows no code. */
export function readLogin(cli: AgentCli, raw: string): Pick<CliLoginProgress, 'url' | 'code' | 'takesCode' | 'problem'> {
  const text = stripAnsi(raw).replace(/\r/gu, '');
  const turns = text.split(PASTE_RE);
  const url = (raw.match(URL_RE) ?? []).filter((found) => isSignInPage(cli, found)).at(-1) ?? null;
  return {
    url,
    code: cli === 'codex' ? DEVICE_CODE_RE.exec(text)?.[1] ?? null : null,
    takesCode: cli === 'claude' && turns.length > 1 && turns.at(-1)?.trim() === '',
    problem: problemIn(turns),
  };
}

export interface CliLogins {
  /** The login this device already has open for `cli`, or null. */
  openOne(cli: AgentCli, device: string): string | null;
  opened(terminalId: string, cli: AgentCli, device: string): void;
  /** Null when there is no such login, or it isn't this device's. */
  progress(terminalId: string, device: string): CliLoginProgress | null;
  /** False when nothing takes a code there now. */
  enterCode(terminalId: string, device: string, code: string): boolean;
  cancel(terminalId: string, device: string): boolean;
}

export function createCliLogins(terminals: LoginTerminals): CliLogins {
  const logins = new Map<string, Login>();

  const mine = (terminalId: string, device: string): Login | null => {
    const login = logins.get(terminalId);
    return login && (device === '' || login.device === device) ? login : null;
  };
  const running = (terminalId: string): boolean => terminals.exists(terminalId) && terminals.agentInFront(terminalId);

  return {
    openOne(cli, device) {
      for (const [terminalId, login] of logins) {
        if (login.cli === cli && login.device === device && running(terminalId)) return terminalId;
      }
      return null;
    },
    opened(terminalId, cli, device) {
      for (const id of logins.keys()) if (!terminals.exists(id)) logins.delete(id);
      logins.set(terminalId, { cli, device });
    },
    progress(terminalId, device) {
      const login = mine(terminalId, device);
      if (!login) return null;
      // `&& exit`: only a finished login closes its shell by itself.
      if (!terminals.exists(terminalId)) return { cli: login.cli, state: 'finished', url: null, code: null, takesCode: false, problem: null };
      const read = readLogin(login.cli, terminals.tail(terminalId, TAIL_BYTES) ?? '');
      const state = terminals.agentInFront(terminalId) || !read.url ? 'open' : 'stopped';
      return { cli: login.cli, state, ...read };
    },
    enterCode(terminalId, device, code) {
      const login = mine(terminalId, device);
      if (login?.cli !== 'claude' || !running(terminalId)) return false;
      if (!readLogin('claude', terminals.tail(terminalId, TAIL_BYTES) ?? '').takesCode) return false;
      terminals.write(terminalId, code);
      terminals.write(terminalId, '\r');
      return true;
    },
    cancel(terminalId, device) {
      if (!mine(terminalId, device)) return false;
      logins.delete(terminalId);
      if (terminals.exists(terminalId)) terminals.close(terminalId);
      return true;
    },
  };
}
