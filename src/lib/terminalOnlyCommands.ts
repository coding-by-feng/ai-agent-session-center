/**
 * terminalOnlyCommands — slash commands that open the CLI's own screen (a menu, a dialog, a picker)
 * instead of starting a turn (Dec 4 2026). The desktop Formatted view can't show those screens, so its
 * composer types such a command into the terminal and switches that session back to the terminal,
 * where the user answers it. `/model` and `/effort` are not here: the composer offers its own sheet.
 */
import type { CliName } from '@/lib/cliDetect';

const CLAUDE = new Set([
  'mcp', 'config', 'settings', 'login', 'logout', 'permissions', 'doctor', 'resume', 'agents', 'hooks',
  'ide', 'memory', 'status', 'theme', 'terminal-setup', 'plugin', 'plugins', 'export', 'rewind',
  'privacy-settings', 'output-style', 'install-github-app', 'statusline', 'help', 'add-dir', 'vim',
]);

const CODEX = new Set(['mcp', 'approvals', 'permissions', 'resume', 'status', 'logout', 'theme', 'experimental']);

/** The command name in `text` ("/mcp list" → "mcp"), or null when it isn't a one-line slash command. */
export function slashCommandName(text: string): string | null {
  const t = text.trim();
  if (!t.startsWith('/') || /[\r\n]/.test(t)) return null;
  const name = t.slice(1).split(/\s/, 1)[0].toLowerCase();
  return /^[a-z][a-z0-9:_-]*$/.test(name) ? name : null;
}

/** Does `text` open a screen of the CLI's own, which only the terminal shows? */
export function isTerminalOnlyCommand(text: string, cli: CliName | null | undefined): boolean {
  const name = slashCommandName(text);
  if (!name) return false;
  if (cli === 'claude') return CLAUDE.has(name);
  if (cli === 'codex') return CODEX.has(name);
  return false;
}
