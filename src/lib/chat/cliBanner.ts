/**
 * cliBanner — what an agent CLI's start-up screen says, read from its terminal lines (Dec 11 2026).
 *
 * The Formatted view's start card (ChatStartCard) shows a new session's agent, version and folder instead
 * of the raw terminal. They come from the banner each CLI prints: Codex's `>_ OpenAI Codex (v0.175.0)`
 * with the folder under it (or a boxed `directory: ~/…` row), Claude Code's `Claude Code v2.1.300` with
 * its `~/…` folder. Box-drawing borders are ignored. Anything it cannot read is left out, so the card
 * falls back to the session's own fields: it never shows the raw lines instead.
 *
 * `startupErrorOf` finds the line a CLI prints when it failed to start, matching the server's
 * `startup_failed` fault (server/interruptionDetector.ts) so the card can show it at once.
 */

export interface CliBanner {
  agent: string | null;
  version: string | null;
  folder: string | null;
}

const BOX_RE = /[│┃║╭╮╰╯┌┐└┘─━═╔╗╚╝]/g;
const AGENT_RES: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'Codex', re: /\bOpenAI Codex\b/i },
  { name: 'Claude Code', re: /\bClaude Code\b/i },
];
const VERSION_RE = /\bv(\d+\.\d+\.\d+[\w.-]*)/;
/**
 * `~`, or a path of two or more parts: `/help for help` is not a folder. A part may hold a space ("Application
 * Support", Dec 17 2026: where AASC's built-in centrals start), as long as the line has nothing but the path.
 */
const FOLDER_RE = /^(?:(?:directory|cwd|folder):\s*)?(~(?:\/\S(?:[^\n]*\S)?)?|\/[^\s/]+\/(?:\S(?:[^\n]*\S)?)?)$/i;
/** The same words as the server's `startup_failed` pattern. */
const STARTUP_ERROR_RE = /\b(?:account\/read|initialize|thread\/start) failed\b|\(code -32\d{3}\)\s*$/i;

function clean(line: string): string {
  return line.replace(BOX_RE, ' ').replace(/^[\s>›_]*(?=[~/A-Za-z])/, '').trim();
}

/**
 * Is the start card's agent ready (Dec 17 2026)? Once the Mac has the session out of `connecting` (a hook, or Codex's
 * `›` input row seen by codexReadyWatch), yes. The banner only names the agent, version and folder: it scrolls out of
 * the 40 lines the phone reads (an AASC central prints more at start-up), and a Codex sat on "Starting…" for good.
 */
export function startCardState(_banner: CliBanner, status: string): 'starting' | 'ready' {
  return status === 'connecting' ? 'starting' : 'ready';
}

export function parseCliBanner(lines: readonly string[]): CliBanner {
  let agent: string | null = null;
  let version: string | null = null;
  let folder: string | null = null;
  let agentAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i]);
    if (!line) continue;
    if (agent === null) {
      const hit = AGENT_RES.find(({ re }) => re.test(line));
      if (hit) {
        agent = hit.name;
        agentAt = i;
        version = VERSION_RE.exec(line)?.[1] ?? null;
        continue;
      }
    }
    // The folder sits below the agent's line, within the banner's first few rows.
    if (agent !== null && folder === null && i - agentAt <= 6) {
      const m = FOLDER_RE.exec(line);
      if (m) folder = m[1].trim();
    }
  }
  return { agent, version, folder };
}

/** The newest start-up failure line in `lines`, without its `Error:` prefix; null when there is none. */
export function startupErrorOf(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = clean(lines[i]);
    if (line && line.length <= 300 && STARTUP_ERROR_RE.test(line)) {
      // Codex repeats the call's name ("account/read failed: account/read failed: …"): say it once.
      return line.replace(/^(?:[■•●]\s*)?Error:\s*/i, '').replace(/^(.+?: )\1+/, '$1');
    }
  }
  return null;
}
