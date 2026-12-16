/**
 * fileOpsApi — the Files tab's batch operations on the computer this page belongs to (Dec 16 2026, VPS file management
 * P2): move, copy, trash with restore, and a zip of a selection (server/fileOps.ts, server/fileTransfer.ts). Each call
 * answers one result per item: one item's failure never stops the rest. A move or copy never replaces what is there:
 * it keeps both ("name (2).ext"), so nothing is lost by a click.
 */
import { CLIENT_ID_HEADER, CLIENT_LABEL_HEADER } from './presenceClient';
import { getClientId, getClientLabel } from './deviceIdentity';

export interface OpResult { from?: string; to?: string; path?: string; id?: string; ok: boolean; code?: string; error?: string }
export interface TrashItem { id: string; path: string; isDir: boolean; size: number; at: number }

const headers = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  [CLIENT_ID_HEADER]: getClientId(),
  [CLIENT_LABEL_HEADER]: getClientLabel(),
});

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch {
    throw new Error('The connection to this computer dropped');
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!res.ok || !data) {
    if (res.status === 404) throw new Error('This computer’s AASC is too old for this. Update it, then try again.');
    throw new Error(typeof data?.error === 'string' ? data.error : `It failed (HTTP ${res.status})`);
  }
  return data;
}

/** Pure: the folder part of a project path ("/a/b.txt" → "/a", "/b.txt" → "/"). */
export function parentOf(path: string): string {
  const cut = path.replace(/\/+$/, '').lastIndexOf('/');
  return cut <= 0 ? '/' : path.slice(0, cut);
}

/** Pure: the name part of a project path. */
export function nameOf(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? '';
}

/** Pure: each path's place in `folder` ("/docs" + "/a/x.txt" → "/docs/x.txt"). */
export function intoFolder(paths: readonly string[], folder: string): Array<{ from: string; to: string }> {
  const dir = `/${folder.trim().replace(/^\/+|\/+$/g, '')}`.replace(/^\/$/, '');
  return paths.map((from) => ({ from, to: `${dir}/${nameOf(from)}` }));
}

/** Pure: the paths a selection really acts on: one inside a chosen folder goes with that folder, not twice. */
export function topLevel(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort();
  return sorted.filter((p) => !sorted.some((q) => q !== p && p.startsWith(`${q}/`)));
}

export const moveFiles = (root: string, items: Array<{ from: string; to: string }>) =>
  call<{ results: OpResult[] }>('POST', '/api/files/move', { root, items, exists: 'rename' }).then((r) => r.results);

export const copyFiles = (root: string, items: Array<{ from: string; to: string }>) =>
  call<{ results: OpResult[] }>('POST', '/api/files/copy', { root, items, exists: 'rename' }).then((r) => r.results);

export const trashFiles = (root: string, paths: string[]) =>
  call<{ results: OpResult[] }>('POST', '/api/files/trash', { root, paths }).then((r) => r.results);

export const listTrash = (root: string) =>
  call<{ items: TrashItem[] }>('GET', `/api/files/trash?${new URLSearchParams({ root }).toString()}`).then((r) => r.items);

export const restoreTrash = (root: string, ids: string[]) =>
  call<{ results: OpResult[] }>('POST', '/api/files/trash/restore', { root, ids }).then((r) => r.results);

export const emptyTrash = (root: string, ids?: string[]) =>
  call<{ removed: number }>('POST', '/api/files/trash/empty', ids ? { root, ids } : { root }).then((r) => r.removed);

/** The URL that downloads `paths` as one .zip. */
export function selectionArchiveUrl(root: string, paths: readonly string[]): string {
  const q = new URLSearchParams({ root });
  for (const p of paths) q.append('paths', p);
  return `/api/files/archive?${q.toString()}`;
}

/** Pure: one line for a batch's results ("Moved 3", "Moved 2 · 1 failed: a.txt (Something already has that name)"). */
export function summarize(verb: string, results: readonly OpResult[]): { text: string; failed: number } {
  const ok = results.filter((r) => r.ok).length;
  const bad = results.filter((r) => !r.ok);
  if (bad.length === 0) return { text: `${verb} ${ok}`, failed: 0 };
  const first = bad[0];
  const name = nameOf(first.from ?? first.path ?? first.id ?? '');
  const why = first.error ? ` (${first.error})` : '';
  const more = bad.length > 1 ? ` and ${bad.length - 1} more` : '';
  return { text: `${verb} ${ok} · ${bad.length} failed: ${name}${why}${more}`, failed: bad.length };
}

/** The Trash panel's modal id (TrashPanel.tsx). */
export const TRASH_MODAL_ID = 'file-trash';

/** Pure: "4.2 MB", "812 B". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
