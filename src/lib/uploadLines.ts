/** Pure helpers for the Files tab's upload list (UploadQueue, Dec 9 2026). */
import type { UploadRow } from '@/stores/uploadQueueStore';

/** Pure: a byte count as people read it. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export const uploadPct = (sent: number, total: number) => (total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 100);
export const isActiveUpload = (r: UploadRow) => r.state === 'queued' || r.state === 'uploading';

export type UploadLine =
  | { kind: 'file'; row: UploadRow }
  | { kind: 'group'; group: string; rows: UploadRow[] };

/** Pure: the lines to show. A folder's files fold into one line; its questions and failures stay apart. */
export function uploadLines(rows: readonly UploadRow[]): UploadLine[] {
  const out: UploadLine[] = [];
  const groups = new Map<string, UploadRow[]>();
  for (const row of rows) {
    const apart = row.state === 'exists' || row.state === 'failed';
    if (row.group && !apart) {
      let list = groups.get(row.group);
      if (!list) {
        list = [];
        groups.set(row.group, list);
        out.push({ kind: 'group', group: row.group, rows: list });
      }
      list.push(row);
    } else {
      out.push({ kind: 'file', row });
    }
  }
  return out;
}

