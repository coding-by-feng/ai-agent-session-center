/**
 * agendaViewStore — how this device shows the AGENDA board. The choices are kept
 * in localStorage; the search, the new-task draft and the open dialog are not.
 */
import { create } from 'zustand';
import { z } from 'zod';
import { AGENDA_GROUPINGS, AGENDA_QUICK_FILTERS } from '@/lib/agendaBoard';
import { AGENDA_COLUMNS } from '@/lib/agendaColumns';

export const AGENDA_VIEW_KEY = 'aasc.agendaView';

const prefsSchema = z.object({
  quick: z.enum(AGENDA_QUICK_FILTERS).catch('all'),
  groupBy: z.enum(AGENDA_GROUPINGS).catch('priority'),
  /** The four columns (Dec 29 2026), and what AGENDA opens on; off: `layout` below. The phone always has its columns. */
  board: z.boolean().catch(true),
  layout: z.enum(['cards', 'list']).catch('cards'),
  /** The board shows only focused tasks. */
  focusOnly: z.boolean().catch(false),
  /** The column a phone shows. */
  column: z.enum(AGENDA_COLUMNS).catch('pending'),
  focusCollapsed: z.boolean().catch(false),
  /** Superfocus mode (Dec 15 2026): only the Superfocus card shows. This device only, until left. */
  superfocusMode: z.boolean().catch(false),
  sortBy: z.enum(['priority', 'dueDate', 'createdAt', 'manual']).catch('priority'),
  tag: z.string().min(1).max(100).catch('all'),
  /** Only tasks filed under this room or its sub-rooms (Dec 18 2026); 'all': every task. */
  room: z.string().min(1).max(200).catch('all'),
  showCompleted: z.boolean().catch(false),
});
export type AgendaViewPrefs = z.infer<typeof prefsSchema>;

export function readAgendaPrefs(): AgendaViewPrefs {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(AGENDA_VIEW_KEY) ?? '{}');
    return prefsSchema.catch(prefsSchema.parse({})).parse(raw);
  } catch {
    return prefsSchema.parse({}); // storage blocked or not JSON: the defaults
  }
}

export interface FailedAdd {
  id: string;
  line: string;
}

interface AgendaViewState extends AgendaViewPrefs {
  /** Kept here so leaving AGENDA and coming back does not lose a half-typed task. */
  draft: string;
  /** The task whose editor or queue dialog is open. */
  dialogTaskId: string | null;
  /** Unfinished work in a dialog, by `kind:taskId`: closing the window over it must not lose it. */
  drafts: ReadonlyMap<string, unknown>;
  /** Adds that failed while the next task was being typed. */
  failedAdds: readonly FailedAdd[];
  /** The id the line in the box was already sent with. */
  draftId: string | null;
  setPrefs: (partial: Partial<AgendaViewPrefs>) => void;
  setDraft: (draft: string) => void;
  setDialogTask: (id: string | null) => void;
  saveDraft: (key: string, draft: unknown) => void;
  dropDraft: (key: string) => void;
  setFailedAdds: (failedAdds: readonly FailedAdd[]) => void;
  /** "+ Subtask" (Dec 19 2026): the task the add box adds under, until dismissed; null: the top level. */
  subtaskOf: string | null;
  setSubtaskOf: (id: string | null) => void;
  /** Tasks whose subtasks are folded away, this device only (localStorage['agenda-folded-tasks']). */
  foldedTasks: ReadonlySet<string>;
  toggleTaskFold: (id: string) => void;
}

const FOLDED_KEY = 'agenda-folded-tasks';

function readFoldedTasks(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export const useAgendaViewStore = create<AgendaViewState>((set, get) => ({
  ...readAgendaPrefs(),
  draft: '',
  dialogTaskId: null,
  drafts: new Map(),
  failedAdds: [],
  draftId: null,
  setPrefs: (partial) => {
    set(partial);
    try {
      localStorage.setItem(AGENDA_VIEW_KEY, JSON.stringify(prefsSchema.parse(get())));
    } catch {
      // Storage blocked or full: the choice still holds until the page closes.
    }
  },
  // An edited line is a different task: it gets its own id.
  setDraft: (draft) => set({ draft, draftId: null }),
  setDialogTask: (dialogTaskId) => set({ dialogTaskId }),
  saveDraft: (key, draft) => set((s) => ({ drafts: new Map(s.drafts).set(key, draft) })),
  dropDraft: (key) => set((s) => ({ drafts: new Map([...s.drafts].filter(([k]) => k !== key)) })),
  setFailedAdds: (failedAdds) => set({ failedAdds }),
  subtaskOf: null,
  setSubtaskOf: (subtaskOf) => set({ subtaskOf }),
  foldedTasks: readFoldedTasks(),
  toggleTaskFold: (id) => {
    const next = new Set(get().foldedTasks);
    if (!next.delete(id)) next.add(id);
    set({ foldedTasks: next });
    try {
      localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
    } catch {
      // Storage blocked: the fold still holds until the page closes.
    }
  },
}));
