/**
 * useAgendaKeys — the board's own keys, live only while AGENDA is in view: not
 * in a text field, a menu or a dialog, and not under a session panel. A key the
 * user has bound to a shortcut stays that shortcut.
 */
import { useEffect } from 'react';
import { coversPage } from '@/hooks/useSessionPanelOpen';
import { focusAfterRemoval, moveCardFocus, type ArrowKey } from '@/lib/agendaCards';
import { useAgendaStore } from '@/stores/agendaStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { useUiStore } from '@/stores/uiStore';

interface AgendaKeyActions {
  onAdd: () => void;
  onSearch: () => void;
  onEdit: (id: string) => void;
  onQueue: (id: string) => void;
}

function takesKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement && target.type === 'checkbox') return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [role="menu"], [role="dialog"], .xterm');
}

export function useAgendaKeys({ onAdd, onSearch, onEdit, onQueue }: AgendaKeyActions): void {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return;
      const ui = useUiStore.getState();
      if (ui.activeModal || coversPage() || takesKeys(e.target)) return;
      if (useShortcutStore.getState().findActionForEvent(e)) return;

      // A subtask's row inside a board card is a task of its own (Dec 29 2026): its keys never act on the parent.
      const active = document.activeElement;
      const focusedId = active?.closest<HTMLElement>('[data-subtask-id]')?.dataset.subtaskId
        ?? active?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
      const store = useAgendaStore.getState();
      const task = focusedId ? store.tasks.get(focusedId) : undefined;
      const run = (action: () => void) => {
        e.preventDefault();
        action();
      };

      if (e.key === 'n') run(onAdd);
      else if (e.key === '/') run(onSearch);
      else if (e.key.startsWith('Arrow')) {
        if (moveCardFocus(e.key as ArrowKey)) e.preventDefault();
      }
      else if (!task || e.repeat) return;
      // Enter on one of the card's own buttons presses that button.
      else if (e.key === 'Enter' && document.activeElement instanceof HTMLInputElement) run(() => onEdit(task.id));
      else if (e.key === 'x') run(() => { focusAfterRemoval(task.id); void store.toggleTask(task.id); });
      else if (e.key === 'Backspace' || e.key === 'Delete') run(() => { focusAfterRemoval(task.id); void store.deleteTask(task.id); });
      else if (task.completed) return;
      else if (e.key === 'f') run(() => { focusAfterRemoval(task.id); void store.setFocused(task.id, !task.focusedAt); });
      else if (e.key === 'q') run(() => onQueue(task.id));
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onAdd, onSearch, onEdit, onQueue]);
}
