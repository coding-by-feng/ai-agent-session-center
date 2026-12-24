// agentPlace.ts — where a terminal's agent runs: in front of it, behind another program, or not at all (Dec 24 2026).
//
// AASC asks before it types, so that a prompt never runs as a shell command. For an agent on this Mac the program in
// front of the terminal is the answer. A session opened over SSH, or inside tmux, only ever shows `ssh` or `tmux` there:
// its agent runs behind that program, and only the screen can tell whether it still does.

import { basename } from 'node:path';
import { isAgentProcessName } from './mobile/phoneProfile.js';
import type { ScreenCell } from './headlessScreen.js';
import { inputBoxOnScreen, menuOnScreen } from './promptOnScreen.js';

/** Programs that show another computer's, or another session's, terminal in this one. */
const CARRIERS: ReadonlySet<string> = new Set(['ssh', 'autossh', 'sshpass', 'mosh', 'mosh-client', 'et', 'tmux', 'screen']);

export type AgentPlace = 'here' | 'behind' | 'none';

/** By the program in front of the terminal. An unknown one is not an agent. */
export function agentPlace(foreground: string | null | undefined): AgentPlace {
  if (isAgentProcessName(foreground)) return 'here';
  // Linux names tmux's client `tmux: client`.
  const name = basename((foreground ?? '').split(':')[0].trim()).toLowerCase();
  return CARRIERS.has(name) ? 'behind' : 'none';
}

/** tmux's status line, on the screen's last row: `[claude-x1] 0:claude*   "host" 12:30 24-Dec-26`. */
const TMUX_STATUS_RE = /^\s*\[[^\]]{1,80}\]\s*\d+:/u;
/** A shell waiting for a command: `kason@vps:~$`, `root@vps:~#`, `%`, `❯`, `➜  site git:(main) ✗`. */
const SHELL_PROMPT_RE = /(?:[$#%>❯»λ]|^\s*➜\s.*)\s*$/u;

/**
 * What a terminal with an agent behind `ssh` or `tmux` shows: its input box or a question of its own ('agent'), a shell
 * waiting for a command ('shell'), or neither ('unclear': it is drawing, or its screen isn't one AASC can read).
 */
export function behindOnScreen(rows: readonly ScreenCell[][] | null): 'agent' | 'shell' | 'unclear' {
  if (!rows) return 'unclear';
  if (inputBoxOnScreen(rows) || menuOnScreen(rows)) return 'agent';
  const shown = rows.map((cells) => cells.map((c) => c.ch).join('')).filter((row) => row.trim() !== '');
  if (TMUX_STATUS_RE.test(shown[shown.length - 1] ?? '')) shown.pop();
  return SHELL_PROMPT_RE.test(shown[shown.length - 1] ?? '') ? 'shell' : 'unclear';
}
