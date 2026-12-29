/**
 * @module extraAgentApproval
 * What the approval timer (approvalDetector.ts) may guess for the agents that are not Claude or Codex (Dec 29 2026).
 *
 * The timer reads "no PostToolUse yet" as a permission dialog, and its checks against that are Claude's: the spinner's
 * wording, and child processes, which an OpenCode TUI always has (its own server). OpenCode's plugin reports every
 * dialog (`permission.asked`), so there is nothing to guess. agy's hooks report none, so its guess is checked against
 * the screen, by the words its own dialogs use (read from the agy 1.6.4 program and its release notes).
 */
import type { Session } from '../src/types/session.js';

/** The rendered screen's rows, top to bottom; null when it can't be read. */
export type ReadScreenRows = (session: Session) => Promise<string[] | null>;

const AGY_DIALOG_RE =
  /\b(?:Run this command|Allow access to this [\w ]{1,20}|Allow calling this tool|Do you want to proceed)\s?\?|\bYes, (?:allow|accept)\b|\bNo, deny\b/i;

/** Frame characters, which split a question a narrow dialog wraps. */
const FRAME_RE = /[│┃|╎┆╭╮╰╯─━┌┐└┘]/g;

/** Does this screen show one of agy's permission dialogs? */
export function agyDialogOnScreen(rows: readonly string[]): boolean {
  return AGY_DIALOG_RE.test(rows.join(' ').replace(FRAME_RE, ' ').replace(/\s+/g, ' '));
}

/** Does this agent report every permission dialog itself, so that a timer can only be wrong? */
export function reportsItsOwnDialogs(cliSource: string | null | undefined): boolean {
  return cliSource === 'opencode';
}

/** Is this agent's guess decided by its screen? */
export function dialogIsOnlyOnScreen(cliSource: string | null | undefined): boolean {
  return cliSource === 'antigravity';
}
