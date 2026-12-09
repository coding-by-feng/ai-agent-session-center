// agendaSyncConflicts.ts — the toast for an edit that lost to another computer's (Dec 8 2026, agenda cloud sync).
// The Mac's sync kept the cloud's value for a field both computers changed; Undo puts this Mac's value back as an
// ordinary edit, which syncs out like any other.
import { showToast } from '@/components/ui/ToastContainer';
import { useAgendaStore } from '@/stores/agendaStore';
import type { AgendaSyncConflict } from '@/types/agendaSync';

export const CONFLICT_TOAST_MS = 10_000;
const TITLE_IN_TOAST = 40;
const short = (title: string) => (title.length > TITLE_IN_TOAST ? `${title.slice(0, TITLE_IN_TOAST - 1)}…` : title);

/** Puts this Mac's lost values back. */
export async function undoAgendaConflict(conflict: AgendaSyncConflict): Promise<void> {
  const store = useAgendaStore.getState();
  const { completed, ...edit } = conflict.lost;
  if (Object.keys(edit).length > 0) await store.updateTask(conflict.taskId, edit);
  // Set outright, never toggled: every window gets the toast, and the list may not have re-read yet.
  if (completed !== undefined) await store.setCompleted(conflict.taskId, completed);
}

export function showAgendaSyncConflicts(conflicts: readonly AgendaSyncConflict[]): void {
  if (conflicts.length === 0) return;
  const message = conflicts.length === 1
    ? `Changed on another computer: "${short(conflicts[0].title)}"`
    : `${conflicts.length} tasks were changed on another computer`;
  showToast(message, 'warning', CONFLICT_TOAST_MS, {
    label: 'Undo',
    onClick: () => {
      for (const c of conflicts) void undoAgendaConflict(c);
    },
  });
}
