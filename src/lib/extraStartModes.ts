/**
 * extraStartModes.ts — the modes OpenCode and Antigravity start in (Dec 29 2026), with the flag each is and whether a
 * phone needs Full control for it. Shared by the desktop's quick launch (launchPermission.ts), the phone's New session
 * form and the Mac's phone launch rules (server/mobile), so the three can't disagree. Claude's are in runMode.ts.
 *
 * `fullControl` follows Claude's rule: a mode that still asks is a normal phone launch, one that approves by itself is
 * not. OpenCode's `--auto` approves whatever isn't denied, which is Claude's Bypass. What Antigravity's `auto` still
 * asks isn't written down (`agy --help`), so it counts as one that doesn't.
 */
import type { RunModeId } from './runMode.js';

export type ExtraAgentCommand = 'opencode' | 'agy';

export interface ExtraStartMode {
  id: RunModeId;
  label: string;
  /** Added after the agent's command; empty for Default. */
  flags: string;
  /** From a phone, only with Full control. */
  fullControl: boolean;
}

const DEFAULT_START: ExtraStartMode = { id: 'default', label: 'Default', flags: '', fullControl: false };

/** `opencode --help` / `agy --help` (OpenCode 2.3.2, agy 1.5.14). */
export const EXTRA_START_MODES: Readonly<Record<ExtraAgentCommand, readonly ExtraStartMode[]>> = {
  opencode: [
    DEFAULT_START,
    { id: 'auto', label: 'Auto-approve', flags: '--auto', fullControl: true },
  ],
  agy: [
    DEFAULT_START,
    { id: 'acceptEdits', label: 'Accept edits', flags: '--mode accept-edits', fullControl: false },
    { id: 'plan', label: 'Plan', flags: '--mode plan', fullControl: false },
    { id: 'auto', label: 'Auto', flags: '--mode auto', fullControl: true },
    { id: 'bypassPermissions', label: 'Bypass permissions', flags: '--dangerously-skip-permissions', fullControl: true },
  ],
};

/** The modes of a bare launch command (`opencode`, `agy`); none for any other line. */
export function extraStartModes(command: unknown): readonly ExtraStartMode[] {
  return command === 'opencode' || command === 'agy' ? EXTRA_START_MODES[command] : [];
}

/** The mode called `id` of a bare launch command, or undefined when that agent has no such mode. */
export function extraStartMode(command: unknown, id: unknown): ExtraStartMode | undefined {
  return extraStartModes(command).find((m) => m.id === id);
}
