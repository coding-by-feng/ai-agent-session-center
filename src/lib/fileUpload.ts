/**
 * fileUpload — send one file into a project on the computer this page belongs to (Dec 9 2026).
 *
 * `PUT /api/files/upload` with the raw bytes (server/fileTransfer.ts): no base64, no 50 MB JSON limit,
 * progress from the XHR upload events, cancelled by an AbortSignal. An existing file is kept unless the
 * caller says `exists: 'replace'`; the default answers `UploadError { code: 'exists', size }` so the
 * Files tab can ask. Works the same in a Client window and a browser on a VPS: the API is at the root.
 */
import { CLIENT_ID_HEADER, CLIENT_LABEL_HEADER } from './presenceClient';
import { getClientId, getClientLabel } from './deviceIdentity';

export type ExistsPolicy = 'fail' | 'replace' | 'rename';

export interface UploadOptions {
  exists?: ExistsPolicy;
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

export interface UploadResult {
  /** Where it was saved, project-relative ("/notes (2).md" after a rename). */
  path: string;
  size: number;
}

export type UploadErrorCode = 'exists' | 'is_directory' | 'too_large' | 'no_space' | 'aborted' | 'network' | 'failed';

export class UploadError extends Error {
  readonly code: UploadErrorCode;
  readonly status: number;
  /** For `exists`: the size of the file already there. */
  readonly size?: number;
  constructor(message: string, code: UploadErrorCode, status = 0, size?: number) {
    super(message);
    this.name = 'UploadError';
    this.code = code;
    this.status = status;
    this.size = size;
  }
}

const KNOWN_CODES = new Set<UploadErrorCode>(['exists', 'is_directory', 'too_large', 'no_space']);

/** Pure: the error an answer means. */
export function uploadErrorFrom(status: number, body: unknown): UploadError {
  const b = (body && typeof body === 'object' ? body : {}) as { error?: unknown; code?: unknown; size?: unknown };
  const code = typeof b.code === 'string' && KNOWN_CODES.has(b.code as UploadErrorCode) ? (b.code as UploadErrorCode) : 'failed';
  const message = typeof b.error === 'string' && b.error
    ? b.error
    : status === 404 ? 'This computer’s AASC is too old to take uploads. Update it, then try again.' : `Upload failed (HTTP ${status})`;
  return new UploadError(message, code, status, typeof b.size === 'number' ? b.size : undefined);
}

export function uploadUrl(root: string, relPath: string, exists: ExistsPolicy): string {
  return `/api/files/upload?${new URLSearchParams({ root, path: relPath, exists }).toString()}`;
}

export function uploadToServer(root: string, relPath: string, file: Blob, opts: UploadOptions = {}): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { reject(new UploadError('Cancelled', 'aborted')); return; }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl(root, relPath, opts.exists ?? 'fail'));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader(CLIENT_ID_HEADER, getClientId());
    xhr.setRequestHeader(CLIENT_LABEL_HEADER, getClientLabel());
    xhr.responseType = 'text';
    const onAbort = () => xhr.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => opts.signal?.removeEventListener('abort', onAbort);
    xhr.upload.onprogress = (e) => opts.onProgress?.(e.loaded, e.lengthComputable ? e.total : file.size);
    xhr.onload = () => {
      done();
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText || 'null'); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        const b = (body ?? {}) as { path?: unknown; size?: unknown };
        resolve({ path: typeof b.path === 'string' ? b.path : relPath, size: typeof b.size === 'number' ? b.size : file.size });
      } else {
        reject(uploadErrorFrom(xhr.status, body));
      }
    };
    xhr.onerror = () => { done(); reject(new UploadError('The connection to this computer dropped', 'network')); };
    xhr.onabort = () => { done(); reject(new UploadError('Cancelled', 'aborted')); };
    xhr.send(file);
  });
}

/** Pure: "name (2).ext", "name (3).ext", … — the first one `taken` says is free (same rule as the server). */
export function keepBothName(name: string, taken: (candidate: string) => boolean): string {
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0;
  const stem = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

// ---------------------------------------------------------------------------
// Chunked uploads (Dec 16 2026, VPS file management P1): a file past CHUNKED_FROM goes up in the server's pieces
// (`/api/files/uploads`, server/fileTransfer.ts), so no proxy's body limit stops it, and a dropped piece is sent again
// instead of the whole file. A server without those routes (older) gets the single PUT above.
// ---------------------------------------------------------------------------

/** Files larger than this go up in pieces. */
export const CHUNKED_FROM = 32 * 1024 ** 2;
/** Pieces in flight at once, for one file. */
export const CHUNK_PARALLEL = 3;
/** Tries per piece before the upload fails; waits double from 500 ms. */
export const CHUNK_TRIES = 5;

interface ChunkDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

const defaultChunkDeps = (): ChunkDeps => ({
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});

const jsonHeaders = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  [CLIENT_ID_HEADER]: getClientId(),
  [CLIENT_LABEL_HEADER]: getClientLabel(),
});

async function bodyOf(res: Response): Promise<unknown> {
  try { return await res.json(); } catch { return null; }
}

class NoChunkRoutes extends Error {}

/** Sends `file` in pieces. Rejects with an UploadError like `uploadToServer`; NoChunkRoutes when the server has none. */
export async function uploadInChunks(
  root: string,
  relPath: string,
  file: Blob,
  opts: UploadOptions = {},
  deps: ChunkDeps = defaultChunkDeps(),
): Promise<UploadResult> {
  const aborted = () => opts.signal?.aborted === true;
  if (aborted()) throw new UploadError('Cancelled', 'aborted');
  const begin = await deps.fetch('/api/files/uploads', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ root, path: relPath, size: file.size, exists: opts.exists ?? 'fail' }),
  }).catch(() => { throw new UploadError('The connection to this computer dropped', 'network'); });
  if (begin.status === 404) throw new NoChunkRoutes();
  if (!begin.ok) throw uploadErrorFrom(begin.status, await bodyOf(begin));
  const { id, chunkSize } = (await bodyOf(begin)) as { id: string; chunkSize: number };
  const q = (extra: Record<string, string> = {}) => new URLSearchParams({ root, ...extra }).toString();
  const cancel = () => { void deps.fetch(`/api/files/uploads/${id}?${q()}`, { method: 'DELETE', headers: jsonHeaders() }).catch(() => {}); };

  const offsets: number[] = [];
  for (let at = 0; at < file.size; at += chunkSize) offsets.push(at);
  let confirmed = 0;
  opts.onProgress?.(0, file.size);

  const sendOne = async (offset: number): Promise<void> => {
    const piece = file.slice(offset, Math.min(offset + chunkSize, file.size));
    for (let attempt = 1; ; attempt++) {
      if (aborted()) throw new UploadError('Cancelled', 'aborted');
      let res: Response | null = null;
      try {
        res = await deps.fetch(`/api/files/uploads/${id}?${q({ offset: String(offset) })}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', [CLIENT_ID_HEADER]: getClientId(), [CLIENT_LABEL_HEADER]: getClientLabel() },
          body: piece,
          signal: opts.signal,
        });
      } catch {
        if (aborted()) throw new UploadError('Cancelled', 'aborted');
      }
      if (res?.ok) {
        confirmed += piece.size;
        opts.onProgress?.(confirmed, file.size);
        return;
      }
      // 4xx other than a timeout is the server saying no: trying again would not help.
      if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        throw uploadErrorFrom(res.status, await bodyOf(res));
      }
      if (attempt >= CHUNK_TRIES) throw new UploadError('The connection to this computer kept dropping', 'network');
      await deps.sleep(500 * 2 ** (attempt - 1));
    }
  };

  try {
    let next = 0;
    const worker = async () => {
      while (next < offsets.length) {
        const offset = offsets[next++];
        await sendOne(offset);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHUNK_PARALLEL, offsets.length) }, worker));
    const done = await deps.fetch(`/api/files/uploads/${id}/complete?${q()}`, { method: 'POST', headers: jsonHeaders(), body: '{}' })
      .catch(() => { throw new UploadError('The connection to this computer dropped', 'network'); });
    const body = (await bodyOf(done)) as { path?: unknown; size?: unknown } | null;
    if (!done.ok) throw uploadErrorFrom(done.status, body);
    return { path: typeof body?.path === 'string' ? body.path : relPath, size: typeof body?.size === 'number' ? body.size : file.size };
  } catch (err) {
    cancel();
    throw err;
  }
}

/** One file to the server: in pieces past CHUNKED_FROM (single PUT on a server without them), else one PUT. */
export async function uploadFileToServer(root: string, relPath: string, file: Blob, opts: UploadOptions = {}): Promise<UploadResult> {
  if (file.size <= CHUNKED_FROM) return uploadToServer(root, relPath, file, opts);
  try {
    return await uploadInChunks(root, relPath, file, opts);
  } catch (err) {
    if (err instanceof NoChunkRoutes) return uploadToServer(root, relPath, file, opts);
    throw err;
  }
}
