/**
 * agendaMediaStore — the agenda's attachments (Dec 19 2026, server/agendaMedia.ts): one list for every task, read
 * once by AGENDA and again on each agenda_update, so cards draw thumbnails without a request each.
 */
import { create } from 'zustand';
import { authFetch } from '@/hooks/useAuth';
import { fileToDataUrl } from '@/lib/noteMedia';

export interface AgendaMediaItem {
  id: string;
  taskId: string;
  name: string;
  mime: string;
  bytes: number;
  inline: boolean;
  url: string;
  createdAt: number;
}

export const AGENDA_MEDIA_MAX_BYTES = 25 * 1024 * 1024;

interface AgendaMediaState {
  byTask: Map<string, AgendaMediaItem[]>;
  /** Read at least once (AGENDA was opened): only then does an agenda_update re-read it. */
  loaded: boolean;
  load: () => Promise<void>;
  upload: (taskId: string, file: File) => Promise<{ ok: true; item: AgendaMediaItem } | { ok: false; error: string }>;
  remove: (id: string) => Promise<boolean>;
}

function group(items: readonly AgendaMediaItem[]): Map<string, AgendaMediaItem[]> {
  const byTask = new Map<string, AgendaMediaItem[]>();
  for (const item of items) byTask.set(item.taskId, [...(byTask.get(item.taskId) ?? []), item]);
  return byTask;
}

export const useAgendaMediaStore = create<AgendaMediaState>((set, get) => ({
  byTask: new Map(),
  loaded: false,

  load: async () => {
    try {
      const res = await authFetch('/api/agenda-media');
      if (!res.ok) return; // an older server, or a device that may not read them: no attachments shown
      const body = (await res.json()) as { data?: AgendaMediaItem[] };
      set({ byTask: group(body.data ?? []), loaded: true });
    } catch {
      /* offline: keep what was shown */
    }
  },

  upload: async (taskId, file) => {
    if (file.size > AGENDA_MEDIA_MAX_BYTES) return { ok: false, error: `${file.name} is over 25 MB.` };
    try {
      const dataUrl = await fileToDataUrl(file);
      const res = await authFetch(`/api/agenda/${encodeURIComponent(taskId)}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, dataUrl }),
      });
      const body = (await res.json().catch(() => null)) as { data?: AgendaMediaItem; error?: string } | null;
      if (!res.ok || !body?.data) return { ok: false, error: body?.error || `${file.name} was not uploaded.` };
      const item = body.data;
      set((s) => {
        const next = new Map(s.byTask);
        next.set(taskId, [...(next.get(taskId) ?? []).filter((m) => m.id !== item.id), item]);
        return { byTask: next };
      });
      return { ok: true, item };
    } catch {
      return { ok: false, error: `${file.name} was not uploaded: no connection.` };
    }
  },

  remove: async (id) => {
    const before = get().byTask;
    set((s) => ({ byTask: new Map([...s.byTask].map(([task, items]) => [task, items.filter((m) => m.id !== id)])) }));
    try {
      const res = await authFetch(`/api/agenda-media/${id}`, { method: 'DELETE' });
      if (res.ok || res.status === 404) return true;
    } catch { /* fall through */ }
    set({ byTask: before });
    return false;
  },
}));
