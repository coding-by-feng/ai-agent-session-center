/**
 * agendaStore — the agenda's tasks. Every write shows at once and is put back,
 * with a toast, if the server refuses it. A list read from the server never
 * replaces a task whose save is still on its way (or finished after the read
 * began), so a live update can arrive at any moment.
 */
import { create } from 'zustand';
import { showToast } from '@/components/ui/ToastContainer';
import type { AgendaTask, AgendaFilter } from '@/types';
import type { AgendaTaskRoom } from '@/types/agenda';
import { columnOf, type AgendaColumn } from '@/lib/agendaColumns';
import { childrenIndex, subtreeProgress } from '@/lib/agendaTree';

export type NewAgendaTask = Omit<AgendaTask, 'id' | 'completed' | 'completedAt' | 'focusedAt' | 'startedAt' | 'reviewAt' | 'statusNote' | 'order' | 'createdAt' | 'updatedAt'>;
/** `dueDate: null` clears the date (the server's update schema takes null to mean "none"). */
export type AgendaTaskEdit = Partial<Pick<AgendaTask, 'title' | 'description' | 'priority' | 'tags'>> & {
  dueDate?: string | null;
  /** The room to file it under (Dec 18 2026, src/lib/agendaRooms.ts), as a snapshot; null: Ungrouped. */
  room?: AgendaTaskRoom | null;
  /** The task to put it under (Dec 19 2026, src/lib/agendaTree.ts); null: the top level. The server refuses a loop. */
  parentId?: string | null;
};
type ServerEdit = Omit<AgendaTaskEdit, 'room' | 'parentId'> & {
  parentId?: string | null;
  roomId?: string | null;
  completed?: boolean;
  focused?: boolean;
  superfocused?: boolean;
  started?: boolean;
  reviewing?: boolean;
  statusNote?: string | null;
  /** Undo of a completion: the server puts back the note it cleared, which this device may not have been shown. */
  keepNote?: boolean;
  order?: number | null;
  linkSession?: AgendaLinkTarget;
  unlinkSession?: string | { sessionId: string; computerId: string };
};

/** A session to link (Dec 8 2026: `computerId` / `computer` for another paired computer's). */
export interface AgendaLinkTarget {
  sessionId: string;
  title: string;
  computerId?: string;
  computer?: string;
}

/** The same session id on two computers is two sessions (server/agendaTaskChanges.ts `agendaLinkKey`). */
const sameLink = (a: { sessionId: string; computerId?: string }, b: { sessionId: string; computerId?: string }): boolean =>
  a.sessionId === b.sessionId && (a.computerId ?? '') === (b.computerId ?? '');

interface AgendaState {
  tasks: Map<string, AgendaTask>;
  loading: boolean;
  /** The list has been read at least once. */
  loaded: boolean;
  /** The last read failed. */
  loadError: boolean;
  filter: AgendaFilter;

  fetchTasks: () => Promise<void>;
  /** The server says the agenda changed (or the socket is back): re-read a list that is in use. */
  noteRemoteChange: () => void;
  /** Resolves to whether it was saved. `quiet`: the caller reports a failure itself.
   *  `id`: the same one on a second try, so a lost answer never adds the task twice. */
  createTask: (data: NewAgendaTask, opts?: { quiet?: boolean; id?: string }) => Promise<boolean>;
  /** Resolves to whether it was saved. */
  updateTask: (id: string, data: AgendaTaskEdit, opts?: { quiet?: boolean }) => Promise<boolean>;
  /** Gone at once; sent after the undo window, or right away when the caller already asked. */
  deleteTask: (id: string, opts?: { immediate?: boolean }) => Promise<void>;
  toggleTask: (id: string) => Promise<void>;
  /** Sets completion outright (idempotent, unlike toggleTask): agenda sync's Undo. */
  setCompleted: (id: string, completed: boolean) => Promise<void>;
  setFocused: (id: string, focused: boolean) => Promise<void>;
  /**
   * Superfocus (Dec 15 2026): on makes it the one task (and puts it in Focus); the one that had it stays in Focus. Off is
   * "Back to Focus".
   */
  setSuperfocus: (id: string, on: boolean) => Promise<void>;
  /** ▶ In progress (Dec 8 2026): on stamps `startedAt`, off clears it. */
  setStarted: (id: string, started: boolean) => Promise<void>;
  /** Move a task to a column of the board (Dec 29 2026, lib/agendaColumns). Shipped is the same as ticking it. */
  setColumn: (id: string, column: AgendaColumn) => Promise<void>;
  /** A dragged card's new place (Dec 8 2026; lib/agendaOrder.orderForMove). */
  moveTask: (id: string, order: number) => Promise<void>;
  /** Link a session to the task (Dec 2 2026), or rename its link. Resolves to whether it was saved. */
  linkSession: (id: string, session: AgendaLinkTarget) => Promise<boolean>;
  /** `computerId`: the link is to that paired computer's session. */
  unlinkSession: (id: string, sessionId: string, computerId?: string) => Promise<boolean>;
  exitFocus: () => Promise<void>;
  setFilter: (partial: Partial<AgendaFilter>) => void;
}

const DEFAULT_FILTER: AgendaFilter = {
  search: '',
  priority: 'all',
  tag: 'all',
  showCompleted: false,
  sortBy: 'priority',
};

export const UNDO_MS = 6000;
/** = server MAX_AGENDA_SESSION_LINKS: the oldest link goes first. */
const MAX_SESSION_LINKS = 20;
const ERROR_MS = 8000;
const REMOTE_DEBOUNCE_MS = 150;
const TEMP_PREFIX = 'temp-';
const TITLE_IN_TOAST = 40;

/** A task the server has not answered for yet: there is no id to act on. */
export const isUnsavedTask = (id: string): boolean => id.startsWith(TEMP_PREFIX);

const short = (title: string) => (title.length > TITLE_IN_TOAST ? `${title.slice(0, TITLE_IN_TOAST - 1)}…` : title);

const REQUEST_MS = 15_000;

class NotFoundError extends Error {}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  // A write that never answers would hold up every later save of its task.
  const res = await (init ? fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_MS) }) : fetch(url));
  if (res.status === 404) throw new NotFoundError('The task is gone');
  const json = await res.json() as { ok?: boolean; data?: T };
  if (!json.ok) throw new Error('The server refused the change');
  return json.data as T;
}

/** Not `crypto.randomUUID`: a browser reaching the server over plain http on the LAN has none. */
export function newAgendaId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16)).map((v, i) => (i === 6 ? (v & 0x0f) | 0x40 : i === 8 ? (v & 0x3f) | 0x80 : v));
  const hex = [...bytes].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// Write bookkeeping, outside the store: nothing draws it.
let clock = 0;
/** When the newest read that was applied, and the newest read of all, began. */
let appliedRead = 0;
let latestRead = 0;
let remoteTimer: ReturnType<typeof setTimeout> | null = null;

/** The saves of one task, sent one at a time so the server sees them in order. */
interface SaveLine {
  count: number;
  tail: Promise<unknown>;
  /** The last copy the server is known to hold. */
  confirmed: AgendaTask;
  /** A read skipped this task meanwhile: read again once the line is empty. */
  stale: boolean;
}
const lines = new Map<string, SaveLine>();
/** When each task's newest write was answered. */
const settledAt = new Map<string, number>();
const pendingDeletes = new Set<string>();
/** What Undo restores when a save was answered after the delete. */
const deletedCopies = new Map<string, AgendaTask>();

const same = (a: AgendaTask, b: AgendaTask) => JSON.stringify(a) === JSON.stringify(b);

export const useAgendaStore = create<AgendaState>((set, get) => {
  const put = (task: AgendaTask) => set((s) => ({ tasks: new Map(s.tasks).set(task.id, task) }));
  const drop = (id: string) => set((s) => ({ tasks: new Map([...s.tasks].filter(([key]) => key !== id)) }));

  /** One write of an existing task: shown now, sent when the task's earlier saves are answered. */
  async function write(
    id: string,
    optimistic: AgendaTask,
    send: () => Promise<AgendaTask>,
    retry: () => void,
    quiet = false,
  ): Promise<AgendaTask | null> {
    const prev = get().tasks.get(id);
    if (!prev || isUnsavedTask(id)) return null;
    const line: SaveLine = lines.get(id) ?? { count: 0, tail: Promise.resolve(), confirmed: prev, stale: false };
    const waiting = line.count > 0 ? line.tail : null;
    const turn = line.count + 1;
    const job = waiting ? waiting.then(send, send) : send();
    // The line is bookkeeping shared by its saves, not state: it is replaced by none of them.
    lines.set(id, Object.assign(line, { count: turn, tail: job }));
    put(optimistic);
    const isLast = () => line.tail === job;
    try {
      const saved = await job;
      line.confirmed = saved;
      return saved;
    } catch {
      if (isLast()) line.stale = true; // the answer may be what was lost: ask for the truth
      if (!quiet) {
        showToast(`Not saved: "${short(prev.title)}"`, 'error', ERROR_MS, isLast() ? { label: 'Retry', onClick: retry } : undefined);
      }
      return null;
    } finally {
      if (isLast()) {
        lines.delete(id);
        settledAt.set(id, ++clock);
        if (!pendingDeletes.has(id) && get().tasks.has(id)) put(line.confirmed);
        else if (pendingDeletes.has(id)) deletedCopies.set(id, line.confirmed);
        if (line.stale) get().noteRemoteChange();
      }
    }
  }

  const edit = (id: string, optimistic: Partial<AgendaTask>, body: ServerEdit, retry: () => void, quiet = false) => {
    const prev = get().tasks.get(id);
    if (!prev) return Promise.resolve(null);
    return write(id, { ...prev, ...optimistic }, () => request<AgendaTask>(`/api/agenda/${id}`, jsonBody('PUT', body)), retry, quiet);
  };

  /** Undo of a completion: back to the Focus, the column and the line it had. */
  async function reopen(before: AgendaTask): Promise<void> {
    const now = new Date().toISOString();
    const superfocused = !!before.superfocusedAt;
    const focused = superfocused || !!before.focusedAt;
    const { startedAt, reviewAt, statusNote, order } = before;
    if (superfocused) clearOtherSuperfocus(before.id);
    await edit(
      before.id,
      { completed: false, completedAt: undefined, focusedAt: focused ? now : undefined, superfocusedAt: superfocused ? now : undefined, startedAt, reviewAt, statusNote, order },
      {
        completed: false, focused, keepNote: true,
        ...(superfocused ? { superfocused: true } : {}),
        ...(startedAt ? { started: true } : {}),
        ...(reviewAt ? { reviewing: true } : {}),
        ...(order !== undefined ? { order } : {}),
      },
      () => void reopen(before),
    );
  }

  /** Subtasks still open under a task: completing it leaves them on the board. */
  function openInside(id: string): number {
    const { tasks } = get();
    const { done, total } = subtreeProgress(childrenIndex(tasks.values()), tasks, id);
    return total - done;
  }

  /** Shown at once: the task that had Superfocus stays in Focus without it (the server does the same). */
  function clearOtherSuperfocus(id: string): void {
    for (const t of get().tasks.values()) {
      if (t.id !== id && t.superfocusedAt) {
        put({ ...t, superfocusedAt: undefined });
      }
    }
  }

  /** The wanted state, never "the other one": a Retry after a lost answer must not flip it back. */
  async function setCompleted(id: string, completed: boolean, before?: AgendaTask): Promise<void> {
    // A Retry keeps the first try's copy: by then the task on screen may already be the shipped one.
    const prev = before ?? get().tasks.get(id);
    if (!prev) return;
    const now = new Date().toISOString();
    const saved = await edit(
      id,
      { completed, completedAt: completed ? now : undefined, focusedAt: undefined, superfocusedAt: undefined, ...(completed ? { startedAt: undefined, reviewAt: undefined, statusNote: undefined } : {}), updatedAt: now },
      { completed },
      () => void setCompleted(id, completed, prev),
    );
    if (saved?.completed) {
      const left = openInside(id);
      const still = left === 0 ? '' : ` · ${left} subtask${left === 1 ? '' : 's'} still open`;
      showToast(`Completed "${short(prev.title)}"${still}`, 'success', UNDO_MS, { label: 'Undo', onClick: () => void reopen(prev) });
    }
  }

  async function sendDelete(task: AgendaTask): Promise<void> {
    await lines.get(task.id)?.tail.catch(() => undefined);
    try {
      await request(`/api/agenda/${task.id}`, { method: 'DELETE' });
      drop(task.id);
    } catch (err) {
      if (!(err instanceof NotFoundError)) { // 404: someone else deleted it first
        put(deletedCopies.get(task.id) ?? task);
        showToast(`Not deleted: "${short(task.title)}"`, 'error', ERROR_MS, {
          label: 'Retry',
          onClick: () => void get().deleteTask(task.id),
        });
        get().noteRemoteChange();
      }
    } finally {
      pendingDeletes.delete(task.id);
      deletedCopies.delete(task.id);
      settledAt.set(task.id, ++clock);
    }
  }

  return {
    tasks: new Map(),
    loading: false,
    loaded: false,
    loadError: false,
    filter: { ...DEFAULT_FILTER },

    fetchTasks: async () => {
      const began = ++clock;
      latestRead = began;
      set({ loading: true });
      try {
        const list = await request<AgendaTask[]>('/api/agenda');
        if (appliedRead > began) return; // a newer read has answered
        if (!Array.isArray(list)) throw new Error('Unexpected agenda list');
        appliedRead = began;
        set(({ tasks }) => {
          const isOurs = (id: string) => lines.has(id) || pendingDeletes.has(id) || (settledAt.get(id) ?? 0) > began;
          lines.forEach((line) => { line.stale = true; });
          const listed = new Set(list.map((t) => TEMP_PREFIX + t.id));
          const ours = [...tasks].filter(([id]) => isOurs(id) || (isUnsavedTask(id) && !listed.has(id)));
          const theirs = list.filter((t) => !isOurs(t.id)).map((t): [string, AgendaTask] => {
            const held = tasks.get(t.id);
            return [t.id, held && same(held, t) ? held : t];
          });
          return { tasks: new Map([...ours, ...theirs]), loading: false, loaded: true, loadError: false };
        });
      } catch {
        if (latestRead === began && appliedRead < began) set({ loading: false, loadError: true });
      }
    },

    noteRemoteChange: () => {
      if ((!get().loaded && !get().loadError) || remoteTimer) return;
      remoteTimer = setTimeout(() => {
        remoteTimer = null;
        void get().fetchTasks();
      }, REMOTE_DEBOUNCE_MS);
    },

    createTask: async (data, opts) => {
      const id = opts?.id ?? newAgendaId();
      const tempId = TEMP_PREFIX + id;
      const now = new Date().toISOString();
      put({ ...data, id: tempId, completed: false, createdAt: now, updatedAt: now });
      try {
        const { room, ...fields } = data;
        const saved = await request<AgendaTask>('/api/agenda', jsonBody('POST', { ...fields, id, ...(room ? { roomId: room.id } : {}) }));
        settledAt.set(saved.id, ++clock);
        set((s) => ({ tasks: new Map([...s.tasks].filter(([key]) => key !== tempId)).set(saved.id, saved) }));
        return true;
      } catch {
        drop(tempId);
        if (!opts?.quiet) {
          showToast(`Not added: "${short(data.title)}"`, 'error', ERROR_MS, {
            label: 'Retry',
            onClick: () => void get().createTask(data, { id }),
          });
        }
        return false;
      }
    },

    updateTask: async (id, data, opts) => {
      const prev = get().tasks.get(id);
      if (!prev) return false;
      const dueDate = data.dueDate === null ? undefined : data.dueDate ?? prev.dueDate;
      const { room, parentId, ...fields } = data;
      // Filing it under a room, or under another task, is not an edit of the task (the server keeps updatedAt too).
      const optimistic = {
        ...fields,
        dueDate,
        ...(room === undefined ? {} : { room: room ?? undefined }),
        ...(parentId === undefined ? {} : { parentId: parentId ?? undefined }),
        updatedAt: Object.keys(fields).length > 0 ? new Date().toISOString() : prev.updatedAt,
      };
      const filed: ServerEdit = room === undefined ? fields : { ...fields, roomId: room?.id ?? null };
      const body: ServerEdit = parentId === undefined ? filed : { ...filed, parentId };
      return !!await edit(id, optimistic, body, () => void get().updateTask(id, data), opts?.quiet);
    },

    linkSession: async (id, session) => {
      const prev = get().tasks.get(id);
      if (!prev) return false;
      const now = new Date().toISOString();
      const list = prev.sessions ?? [];
      const sessions = list.some((l) => sameLink(l, session))
        ? list.map((l) => (sameLink(l, session) ? { ...l, ...session } : l))
        : [...list, { ...session, linkedAt: now }].slice(-MAX_SESSION_LINKS);
      return !!await edit(id, { sessions }, { linkSession: session }, () => void get().linkSession(id, session));
    },

    unlinkSession: async (id, sessionId, computerId) => {
      const prev = get().tasks.get(id);
      if (!prev) return false;
      const rest = (prev.sessions ?? []).filter((l) => !sameLink(l, { sessionId, computerId }));
      return !!await edit(
        id,
        { sessions: rest.length > 0 ? rest : undefined },
        { unlinkSession: computerId ? { sessionId, computerId } : sessionId },
        () => void get().unlinkSession(id, sessionId, computerId),
      );
    },

    deleteTask: async (id, opts) => {
      const task = get().tasks.get(id);
      if (!task || isUnsavedTask(id)) return;
      pendingDeletes.add(id);
      drop(id);
      if (opts?.immediate) {
        await sendDelete(task);
        return;
      }
      // Closing the app inside the window keeps the task: nothing was sent.
      let sent = false;
      const timer = setTimeout(() => {
        sent = true;
        void sendDelete(task);
      }, UNDO_MS);
      showToast(`Deleted "${short(task.title)}"`, 'info', UNDO_MS, {
        label: 'Undo',
        onClick: () => {
          if (sent) {
            showToast('Too late to undo: the task was already deleted', 'warning');
            return;
          }
          clearTimeout(timer);
          pendingDeletes.delete(id);
          put(deletedCopies.get(id) ?? task);
          deletedCopies.delete(id);
          get().noteRemoteChange();
        },
      });
    },

    toggleTask: async (id) => {
      const prev = get().tasks.get(id);
      if (prev) await setCompleted(id, !prev.completed);
    },

    setCompleted: (id, completed) => setCompleted(id, completed),

    setFocused: async (id, focused) => {
      const prev = get().tasks.get(id);
      // Entering or leaving FOCUS drops the dragged place: the two sections are ordered apart (the server does the same).
      const moved = !!prev && !!prev.focusedAt !== focused;
      const saved = await edit(
        id,
        { focusedAt: focused ? prev?.focusedAt ?? new Date().toISOString() : undefined, ...(focused ? {} : { superfocusedAt: undefined }), ...(moved ? { order: undefined } : {}) },
        { focused },
        () => void get().setFocused(id, focused),
      );
      if (saved && focused && !saved.focusedAt && !saved.completed) {
        showToast('This AASC server does not support Focus yet. Update it first.', 'error', ERROR_MS);
      }
    },

    setSuperfocus: async (id, on) => {
      const prev = get().tasks.get(id);
      if (!prev) return;
      const now = new Date().toISOString();
      if (on) clearOtherSuperfocus(id);
      const moved = on && !prev.focusedAt;
      const saved = await edit(
        id,
        on
          ? { superfocusedAt: prev.superfocusedAt ?? now, focusedAt: prev.focusedAt ?? now, ...(moved ? { order: undefined } : {}) }
          : { superfocusedAt: undefined },
        { superfocused: on },
        () => void get().setSuperfocus(id, on),
      );
      if (saved && on && !saved.superfocusedAt && !saved.completed) {
        showToast('This AASC server does not support Superfocus yet. Update it first.', 'error', ERROR_MS);
      }
    },

    setStarted: async (id, started) => {
      const prev = get().tasks.get(id);
      if (!prev) return;
      const saved = await edit(
        id,
        // Either way it leaves Reviewing, and the line about its step goes with the column (the server does the same).
        {
          startedAt: started ? prev.startedAt ?? new Date().toISOString() : undefined,
          reviewAt: undefined,
          ...(started && columnOf(prev) === 'working' ? {} : { statusNote: undefined }),
        },
        { started },
        () => void get().setStarted(id, started),
      );
      if (saved && started && !saved.startedAt && !saved.completed) {
        showToast('This AASC server does not support In progress yet. Update it first.', 'error', ERROR_MS);
      }
    },

    setColumn: async (id, column) => {
      const prev = get().tasks.get(id);
      if (!prev || columnOf(prev) === column) return;
      if (column === 'shipped') {
        await setCompleted(id, true);
        return;
      }
      const now = new Date().toISOString();
      const started = column !== 'pending';
      const reviewing = column === 'reviewing';
      const saved = await edit(
        id,
        {
          completed: false, completedAt: undefined, statusNote: undefined,
          startedAt: started ? prev.startedAt ?? now : undefined,
          reviewAt: reviewing ? now : undefined,
          ...(prev.completed ? { updatedAt: now } : {}),
        },
        // `completed` only when it changes: sent alone it would count as an edit of the task and make it look fresh.
        { ...(prev.completed ? { completed: false } : {}), started, ...(reviewing ? { reviewing } : {}) },
        () => void get().setColumn(id, column),
      );
      if (saved && started && !saved.startedAt && !saved.completed) {
        showToast('This AASC server does not support In progress yet. Update it first.', 'error', ERROR_MS);
      } else if (saved && reviewing && !saved.reviewAt && !saved.completed) {
        showToast('This AASC server does not support Reviewing yet. Update it first.', 'error', ERROR_MS);
      }
    },

    moveTask: async (id, order) => {
      const saved = await edit(id, { order }, { order }, () => void get().moveTask(id, order));
      if (saved && saved.order === undefined) {
        showToast('This AASC server does not keep a dragged order yet. Update it first.', 'error', ERROR_MS);
      }
    },

    exitFocus: async () => {
      const focused = [...get().tasks.values()].filter((t) => t.focusedAt);
      await Promise.all(focused.map((t) => get().setFocused(t.id, false)));
    },

    setFilter: (partial) => set((state) => ({ filter: { ...state.filter, ...partial } })),
  };
});
