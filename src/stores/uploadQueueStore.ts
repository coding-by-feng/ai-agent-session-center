/**
 * uploadQueueStore — the Files tab's uploads (Dec 9 2026): every dropped, pasted or picked file is a
 * row, sent UPLOAD_CONCURRENCY at a time through its provider (raw `PUT /api/files/upload`, or the
 * local folder). A file that already exists waits for Replace / Keep both / Skip; Cancel aborts one
 * row or a whole dropped folder (`group`). The tree refreshes once the queue goes quiet, and rows that
 * finished cleanly clear themselves after DONE_CLEAR_MS; failures and questions stay until dismissed.
 */
import { plainError } from '@/lib/requestJson';
import { create } from 'zustand';
import type { FileSystemProvider } from '@/lib/fileSystemProvider';
import { UploadError, type ExistsPolicy } from '@/lib/fileUpload';

export const UPLOAD_CONCURRENCY = 4;
export const DONE_CLEAR_MS = 4000;

export type UploadState = 'queued' | 'uploading' | 'exists' | 'done' | 'failed' | 'cancelled' | 'skipped';

export interface UploadRow {
  id: string;
  root: string;
  relPath: string;
  file: File;
  /** A dropped folder's top name; rows of one folder show as one line. */
  group: string | null;
  sent: number;
  state: UploadState;
  exists: ExistsPolicy;
  error?: string;
  existingSize?: number;
  /** Where it was saved, when renamed. */
  savedAs?: string;
}

export interface UploadItem {
  file: File;
  relPath: string;
  group?: string | null;
}

interface UploadQueueState {
  rows: UploadRow[];
  enqueue: (root: string, items: UploadItem[], provider: FileSystemProvider) => void;
  answerExists: (id: string, choice: 'replace' | 'rename' | 'skip') => void;
  cancel: (id: string) => void;
  cancelGroup: (group: string) => void;
  dismiss: (id: string) => void;
  dismissGroup: (group: string) => void;
}

const providers = new Map<string, FileSystemProvider>();
const controllers = new Map<string, AbortController>();
let seq = 0;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
let wroteSinceQuiet = false;

const ACTIVE: ReadonlySet<UploadState> = new Set(['queued', 'uploading']);

export const useUploadQueueStore = create<UploadQueueState>((set, get) => {
  const patch = (id: string, change: Partial<UploadRow>) =>
    set((s) => ({ rows: s.rows.map((r) => (r.id === id ? { ...r, ...change } : r)) }));

  const settle = () => {
    const rows = get().rows;
    if (rows.some((r) => ACTIVE.has(r.state))) return;
    if (wroteSinceQuiet) {
      wroteSinceQuiet = false;
      document.dispatchEvent(new CustomEvent('filetree:refresh'));
    }
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(() => {
      clearTimer = null;
      set((s) => ({ rows: s.rows.filter((r) => r.state !== 'done' && r.state !== 'skipped' && r.state !== 'cancelled') }));
    }, DONE_CLEAR_MS);
  };

  const run = async (row: UploadRow) => {
    const provider = providers.get(row.id);
    if (!provider) return;
    const controller = new AbortController();
    controllers.set(row.id, controller);
    patch(row.id, { state: 'uploading', sent: 0, error: undefined });
    try {
      const result = await provider.uploadFile(row.root, row.relPath, row.file, {
        exists: row.exists,
        signal: controller.signal,
        onProgress: (sent) => patch(row.id, { sent }),
      });
      wroteSinceQuiet = true;
      patch(row.id, { state: 'done', sent: row.file.size, savedAs: result.path !== row.relPath ? result.path : undefined });
    } catch (err) {
      const e = err instanceof UploadError ? err : null;
      if (e?.code === 'aborted') patch(row.id, { state: 'cancelled' });
      else if (e?.code === 'exists') patch(row.id, { state: 'exists', existingSize: e.size });
      else patch(row.id, { state: 'failed', error: plainError(err instanceof Error ? err.message : String(err)) });
    } finally {
      controllers.delete(row.id);
      pump();
    }
  };

  const pump = () => {
    const rows = get().rows;
    let running = rows.filter((r) => r.state === 'uploading').length;
    for (const row of rows) {
      if (running >= UPLOAD_CONCURRENCY) break;
      if (row.state !== 'queued') continue;
      running++;
      void run(row);
    }
    settle();
  };

  const finish = (id: string, state: UploadState) => {
    controllers.get(id)?.abort();
    providers.delete(id);
    patch(id, { state });
  };

  return {
    rows: [],
    enqueue: (root, items, provider) => {
      if (items.length === 0) return;
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
      const added = items.map((item): UploadRow => {
        const id = `up-${++seq}`;
        providers.set(id, provider);
        return { id, root, relPath: item.relPath, file: item.file, group: item.group ?? null, sent: 0, state: 'queued', exists: 'fail' };
      });
      set((s) => ({ rows: [...s.rows, ...added] }));
      pump();
    },
    answerExists: (id, choice) => {
      if (choice === 'skip') { finish(id, 'skipped'); settle(); return; }
      patch(id, { state: 'queued', exists: choice, existingSize: undefined });
      pump();
    },
    cancel: (id) => {
      const row = get().rows.find((r) => r.id === id);
      if (!row || !ACTIVE.has(row.state)) return;
      finish(id, 'cancelled');
      settle();
    },
    cancelGroup: (group) => {
      for (const r of get().rows) if (r.group === group && ACTIVE.has(r.state)) finish(r.id, 'cancelled');
      settle();
    },
    dismiss: (id) => {
      providers.delete(id);
      set((s) => ({ rows: s.rows.filter((r) => r.id !== id) }));
    },
    dismissGroup: (group) => {
      set((s) => ({ rows: s.rows.filter((r) => r.group !== group || ACTIVE.has(r.state) || r.state === 'exists') }));
    },
  };
});

/** Test-only: forget every row and pending timer. */
export function resetUploadQueue(): void {
  for (const c of controllers.values()) c.abort();
  controllers.clear();
  providers.clear();
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = null;
  wroteSinceQuiet = false;
  useUploadQueueStore.setState({ rows: [] });
}
