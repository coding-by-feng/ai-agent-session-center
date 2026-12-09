/**
 * droppedFiles — what a drop or paste onto the Files tab holds, folders included (Dec 9 2026).
 *
 * A dropped folder arrives as a `FileSystemDirectoryEntry` (`webkitGetAsEntry`, every Chromium and
 * Safari); its files are read recursively and keep their place under the folder. `group` is the
 * dropped folder's name, so its files show as one line in the upload list. Plain files (and every
 * paste) have no group. The entries must be taken synchronously inside the event: the list is
 * emptied once the handler returns.
 */
import type { UploadItem } from '@/stores/uploadQueueStore';

let dropSeq = 0;

/** A group key for one dropped folder: its name, kept apart from another drop of a same-named folder. */
export function groupKey(name: string): string {
  return `${name}\u0000${++dropSeq}`;
}

/** Pure: the folder name a group key shows. */
export function groupName(group: string): string {
  return group.split('\u0000')[0];
}

/** Pure: `dir` + `name` as a project-relative path. */
export function joinRel(dir: string, name: string): string {
  const base = dir === '/' || dir === '' ? '' : dir.replace(/\/+$/, '');
  return `${base}/${name}`;
}

function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  // readEntries answers in batches (100 in Chromium) until it returns an empty one.
  return new Promise((resolve, reject) => {
    const out: FileSystemEntry[] = [];
    const next = () => reader.readEntries((batch) => {
      if (batch.length === 0) { resolve(out); return; }
      out.push(...batch);
      next();
    }, reject);
    next();
  });
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walk(entry: FileSystemEntry, relDir: string, group: string | null, out: UploadItem[]): Promise<void> {
  if (entry.isFile) {
    out.push({ file: await fileOf(entry as FileSystemFileEntry), relPath: joinRel(relDir, entry.name), group });
    return;
  }
  if (entry.isDirectory) {
    const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
    for (const child of children) await walk(child, joinRel(relDir, entry.name), group, out);
  }
}

/** Everything in a DataTransfer, folders walked, placed under `targetDir`. */
export async function collectDropped(data: DataTransfer, targetDir: string): Promise<UploadItem[]> {
  const entries: Array<FileSystemEntry | null> = Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null));
  // Snapshot the files too: the list is emptied once the event returns.
  const files = Array.from(data.files ?? []);
  if (entries.length === 0 || entries.some((e) => e === null)) {
    return files.map((file) => ({ file, relPath: joinRel(targetDir, file.name), group: null }));
  }
  const out: UploadItem[] = [];
  for (const entry of entries as FileSystemEntry[]) {
    await walk(entry, targetDir, entry.isDirectory ? groupKey(entry.name) : null, out);
  }
  return out;
}
