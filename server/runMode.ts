/**
 * @module runMode
 * Switches a running Claude to another run mode (Dec 24 2026), the way a person does: Shift+Tab until the line under the
 * input box names it. Recorded from Claude Code 2.1.357: manual → accept edits → plan → auto → manual, and `bypass
 * permissions` among them when it was started with it.
 *
 * The screen is read before every key, and a key is pressed only while the input box is there: in a permission dialog
 * the same Shift+Tab answers "yes, and allow all edits".
 */
import type { SwitchableMode } from '../src/lib/runMode.js';
import type { ScreenCell } from './headlessScreen.js';
import { inputBoxOnScreen } from './promptOnScreen.js';

export type ScreenMode = SwitchableMode | 'bypassPermissions' | 'dontAsk';

export type RunModeResult =
  | 'switched'
  /** No input box: a question, a panel, or a terminal too narrow to name its mode. */
  | 'unreadable'
  /** Every mode came by and this one was not among them (an account or a policy without it). */
  | 'not-offered'
  | 'no-terminal';

export interface RunModeDeps {
  read(terminalId: string): Promise<ScreenCell[][] | null>;
  /** False when the terminal is gone. */
  write(terminalId: string, data: string): boolean;
  wait(ms: number): Promise<void>;
}

const SHIFT_TAB = '\x1b[Z';
const LOOK_EVERY_MS = 80;
/** How long the line may take to change after a key. */
const CHANGE_WAIT_MS = 1_500;
/** Five modes and one to spare. */
const MAX_PRESSES = 6;

const RULE_RE = /─{10,}/u;
const MODE_RE = /(manual mode|accept edits|plan mode|auto mode|bypass permissions|don['’]t ask) on\b/iu;
const NAMES: Readonly<Record<string, ScreenMode>> = {
  'manual mode': 'default', 'accept edits': 'acceptEdits', 'plan mode': 'plan', 'auto mode': 'auto', 'bypass permissions': 'bypassPermissions',
};

/** The mode the line under Claude's input box names, or null when there is no box or no such line. */
export function modeOnScreen(cells: readonly ScreenCell[][]): ScreenMode | null {
  if (!inputBoxOnScreen(cells)) return null;
  const rows = cells.map((row) => row.map((c) => c.ch).join(''));
  const rule = rows.reduce((last, row, i) => (RULE_RE.test(row) ? i : last), -1);
  for (const row of rows.slice(rule + 1)) {
    const name = MODE_RE.exec(row)?.[1].toLowerCase();
    if (name) return NAMES[name] ?? 'dontAsk';
  }
  return null;
}

export async function switchRunMode(terminalId: string, target: SwitchableMode, deps: RunModeDeps): Promise<RunModeResult> {
  const look = async (): Promise<ScreenMode | null | 'gone'> => {
    const cells = await deps.read(terminalId);
    return cells ? modeOnScreen(cells) : 'gone';
  };
  let mode = await look();
  for (let presses = 0; ; presses += 1) {
    if (mode === 'gone') return 'no-terminal';
    if (mode === null) return 'unreadable';
    if (mode === target) return 'switched';
    if (presses === MAX_PRESSES) return 'not-offered';
    if (!deps.write(terminalId, SHIFT_TAB)) return 'no-terminal';
    const before = mode;
    for (let waited = 0; waited < CHANGE_WAIT_MS && mode === before; waited += LOOK_EVERY_MS) {
      await deps.wait(LOOK_EVERY_MS);
      mode = await look();
    }
    // The key did nothing: pressing on blindly could overshoot once it catches up.
    if (mode === before) return 'unreadable';
  }
}
