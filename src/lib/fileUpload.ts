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
