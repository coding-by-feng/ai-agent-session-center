/**
 * runMode.ts — Claude's run modes: how much it does before it asks (Dec 24 2026). Shared by the server, which switches
 * a running session (server/runMode.ts), and the sheets that offer them. Codex takes its mode only at launch
 * (launchPermission.ts).
 */
import type { Session } from '../types/session.js';

/** Claude's own names, as its hooks and `--permission-mode` spell them. */
export type RunModeId = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';

export interface RunMode {
  id: RunModeId;
  label: string;
  note: string;
}

export const RUN_MODES: readonly RunMode[] = [
  { id: 'default', label: 'Default', note: 'Asks before it changes or runs anything' },
  { id: 'acceptEdits', label: 'Accept edits', note: 'Edits files itself, asks before commands' },
  { id: 'plan', label: 'Plan', note: 'Only reads and plans' },
  { id: 'auto', label: 'Auto', note: 'Decides itself, asks when unsure' },
  { id: 'bypassPermissions', label: 'Bypass permissions', note: 'Never asks. Restarts this session' },
];

/** The modes Shift+Tab reaches in a running session. Bypass must be there from the start. */
export const SWITCHABLE_MODES = ['default', 'acceptEdits', 'plan', 'auto'] as const;
export type SwitchableMode = (typeof SWITCHABLE_MODES)[number];

/** The mode the session runs in, as last reported; null until its CLI has said. */
export function currentRunMode(session: Pick<Session, 'permissionMode' | 'planMode'>): RunModeId | null {
  if (session.planMode) return 'plan';
  return RUN_MODES.find((m) => m.id === session.permissionMode)?.id ?? null;
}
