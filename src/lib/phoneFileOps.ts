/**
 * phoneFileOps — changing files from the phone's Project tab (Dec 24 2026). The Mac's own routes (fileOpsApi,
 * fileUpload); a paired phone needs Full control for each (server/mobile/phoneFullRoutes.ts). Nothing here replaces a
 * file by accident: a new name that is taken is refused, an upload keeps both, a save checks the file didn't change.
 */
import { ApiFileSystemProvider } from './fileSystemProvider';
import { moveFiles, nameOf, parentOf, trashFiles, type OpResult } from './fileOpsApi';
import { uploadToServer } from './fileUpload';

const provider = new ApiFileSystemProvider();

/** Why `name` can't be a file's name, or null. */
export function nameProblem(name: string): string | null {
  const clean = name.trim();
  if (!clean) return 'Give it a name';
  if (clean === '.' || clean === '..' || /[/\\]/.test(clean) || clean.includes('\0')) return 'A name can’t contain a slash';
  return new TextEncoder().encode(clean).length > 255 ? 'That name is too long' : null;
}

export const inFolder = (folder: string, name: string): string => `${folder === '/' ? '' : folder.replace(/\/+$/, '')}/${name.trim()}`;

function only(results: OpResult[]): OpResult {
  const [first] = results;
  if (!first?.ok) throw new Error(first?.error || 'It could not be done');
  return first;
}

async function move(root: string, from: string, to: string): Promise<string> {
  // `exists: 'fail'`: moveFiles would keep both under another name, which is not the name that was asked for.
  const res = await fetch('/api/files/move', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root, items: [{ from, to }], exists: 'fail' }),
  }).catch(() => { throw new Error('Couldn’t reach the Mac. Check the connection and try again.'); });
  const body = (await res.json().catch(() => null)) as { results?: OpResult[]; error?: string } | null;
  if (!res.ok || !body?.results) throw new Error(body?.error || `It failed (HTTP ${res.status})`);
  return only(body.results).to ?? to;
}

/** Its new path. */
export const renamePath = (root: string, path: string, name: string): Promise<string> => move(root, path, inFolder(parentOf(path), name));

/** Its new path; both are kept when the folder has one of that name ("name (2).ext"). */
export async function movePath(root: string, path: string, folder: string): Promise<string> {
  const to = inFolder(folder, nameOf(path));
  return only(await moveFiles(root, [{ from: path, to }])).to ?? to;
}

export async function trashPath(root: string, path: string): Promise<void> {
  only(await trashFiles(root, [path]));
}

export const makeFolder = (root: string, path: string): Promise<void> => provider.mkdir(root, path);

/** An empty file; refused when the name is taken. */
export async function makeFile(root: string, path: string): Promise<void> {
  await uploadToServer(root, path, new Blob([]), { exists: 'fail' });
}

/** Throws FileChangedError when the file changed since `baseMtimeMs`; leave that out to save over it. */
export const saveText = (root: string, path: string, content: string, baseMtimeMs?: number) =>
  provider.writeFile(root, path, content, { baseMtimeMs });

// ── Unsaved edits ────────────────────────────────────────────────────────────

/** An edit not saved yet: kept on the phone, so leaving the tab or the app loses nothing. */
export interface FileDraft {
  text: string;
  /** The file's time when the edit began. */
  baseMtimeMs?: number;
}

const draftKey = (root: string, path: string): string => `phone-file-draft:${root}\n${path}`;

export function loadDraft(root: string, path: string): FileDraft | null {
  try {
    const raw = JSON.parse(localStorage.getItem(draftKey(root, path)) ?? 'null') as Partial<FileDraft> | null;
    return raw && typeof raw.text === 'string' ? { text: raw.text, ...(typeof raw.baseMtimeMs === 'number' ? { baseMtimeMs: raw.baseMtimeMs } : {}) } : null;
  } catch {
    return null;
  }
}

/** False when the phone couldn't keep it (no room). */
export function saveDraft(root: string, path: string, draft: FileDraft | null): boolean {
  try {
    if (draft) localStorage.setItem(draftKey(root, path), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(root, path));
    return true;
  } catch {
    return false;
  }
}
