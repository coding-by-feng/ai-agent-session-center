/**
 * fileSystemProvider.ts — Abstraction over file system access.
 *
 * Two implementations:
 *   ApiProvider  — fetches from /api/files/* (works always, required for remote)
 *   LocalProvider — uses File System Access API (Chromium only, localhost)
 */
import { keepBothName, UploadError, uploadFileToServer, type UploadOptions, type UploadResult } from './fileUpload';

// File System Access API type augmentation (Chromium only)
declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DirEntry {
  name: string;
  type: 'dir' | 'file';
  size?: number;
  mtime?: string;
}

export interface FileContent {
  path: string;
  content?: string;
  /** When it was last changed, as the server read it (Dec 16 2026): sent back on save to catch a change since. */
  mtimeMs?: number;
  ext?: string;
  size: number;
  name: string;
  binary?: boolean;
  streamable?: boolean;
  blobUrl?: string;
  sheets?: Array<{ name: string; data: string[][] }>;
  /** Rendered HTML for Word documents (.docx), converted in-browser via mammoth. */
  docHtml?: string;
  /** Human-readable reason a Word document could not be rendered (e.g. legacy .doc). */
  docError?: string;
}

export interface GrepMatch {
  file: string;
  line: number;
  text: string;
}

export interface GrepResult {
  matches: GrepMatch[];
  truncated: boolean;
}

export interface ResolvedPath {
  absolute: string;
  kind: 'file' | 'dir';
  root: string;
  rel: string;
}

export interface FileSystemProvider {
  readonly kind: 'api' | 'local';

  listDir(projectRoot: string, relPath: string, showHidden?: boolean): Promise<{ path: string; items: DirEntry[] }>;
  readFile(projectRoot: string, relPath: string): Promise<FileContent>;
  /** Returns a URL for streaming binary content (PDF, images, video, audio). */
  streamUrl(projectRoot: string, relPath: string): string;
  /**
   * Save text. With `baseMtimeMs` (the file's `mtimeMs` when it was read), a file changed since is refused with a
   * `FileChangedError` (Dec 16 2026) instead of being overwritten. Answers the new `mtimeMs` when the server gives one.
   */
  writeFile(projectRoot: string, relPath: string, content: string, opts?: { baseMtimeMs?: number }): Promise<{ mtimeMs?: number } | void>;
  /**
   * Upload a File object, text or binary. An existing file is kept unless `opts.exists` is 'replace'
   * ('fail', the default, throws `UploadError` code 'exists'; 'rename' saves "name (2).ext").
   */
  uploadFile(projectRoot: string, relPath: string, file: File, opts?: UploadOptions): Promise<UploadResult>;
  mkdir(projectRoot: string, relPath: string): Promise<void>;
  deleteEntry(projectRoot: string, relPath: string): Promise<void>;
  searchFiles(projectRoot: string, query: string): Promise<{ results: Array<{ path: string; name: string; type: 'dir' | 'file' }>; indexing: boolean }>;
  grepContent(projectRoot: string, query: string, glob?: string): Promise<GrepResult>;
  reveal(projectRoot: string, relPath: string): Promise<void>;
  /** Open the file with the OS default application (server-side `open`). */
  openExternal(projectRoot: string, relPath: string): Promise<void>;
  invalidateSearchCache(projectRoot: string): Promise<void>;
  /** Resolve an absolute (or `~/...`) path to its canonical form + suggested browser root. */
  resolvePath(rawPath: string): Promise<ResolvedPath>;
}

/** A save refused because the file changed since it was opened (Dec 16 2026): reload it, or save over it. */
export class FileChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileChangedError';
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.mdx', '.ts', '.tsx', '.js', '.jsx', '.json', '.yaml', '.yml',
  '.toml', '.css', '.scss', '.html', '.xml', '.svg', '.py', '.go', '.rs', '.java',
  '.sh', '.bash', '.zsh', '.sql', '.graphql', '.c', '.cpp', '.h', '.hpp', '.cs',
  '.rb', '.php', '.swift', '.kt', '.lua', '.r', '.env', '.gitignore', '.dockerignore',
  '.editorconfig', '.prettierrc', '.eslintrc', '.lock', '.jsonl', '.ndjson',
  '.tex', '.bib', '.cls', '.sty', '.bst', '.ltx',
]);

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i).toLowerCase() : '';
}

function isTextByName(name: string): boolean {
  const ext = extOf(name);
  if (ext === '') return true; // extensionless files treated as text
  return TEXT_EXTENSIONS.has(ext);
}

// ---------------------------------------------------------------------------
// API Provider (default — fetches from Express backend)
// ---------------------------------------------------------------------------


/** POST `{ root, path }` to a file action route; throws the server's `error` (or the status) on a refusal. */
async function postFileAction(url: string, root: string, path: string): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ root, path }),
  });
  if (res.ok) return;
  const data = await res.json().catch(() => null) as { error?: unknown } | null;
  throw new Error(typeof data?.error === 'string' && data.error ? data.error : `HTTP ${res.status}`);
}

export class ApiFileSystemProvider implements FileSystemProvider {
  readonly kind = 'api' as const;

  async listDir(projectRoot: string, relPath: string, showHidden = false) {
    const params = new URLSearchParams({ root: projectRoot, path: relPath });
    if (showHidden) params.set('showHidden', 'true');
    const res = await fetch(`/api/files/list?${params}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(data.error || res.statusText);
    }
    return res.json();
  }

  async readFile(projectRoot: string, relPath: string): Promise<FileContent> {
    const params = new URLSearchParams({ root: projectRoot, path: relPath });
    const res = await fetch(`/api/files/read?${params}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(data.error || res.statusText);
    }
    return res.json();
  }

  streamUrl(projectRoot: string, relPath: string): string {
    const params = new URLSearchParams({ root: projectRoot, path: relPath });
    return `/api/files/stream?${params}`;
  }

  /** Dec 16 2026: the raw text to `PUT /api/files/content` (no JSON size cap), checked against the read's mtime. */
  async writeFile(projectRoot: string, relPath: string, content: string, opts: { baseMtimeMs?: number } = {}) {
    const res = await fetch(`/api/files/content?${new URLSearchParams({ root: projectRoot, path: relPath }).toString()}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...(opts.baseMtimeMs === undefined ? {} : { 'X-AASC-Base-Mtime': String(opts.baseMtimeMs) }),
      },
      body: content,
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; mtimeMs?: number };
    if (res.status === 412) throw new FileChangedError(data.error || 'It was changed since you opened it');
    if (!res.ok) throw new Error(data.error || 'Write failed');
    return { mtimeMs: data.mtimeMs };
  }

  /** Raw bytes to `PUT /api/files/upload` (Dec 9 2026; base64 JSON before, capped near 37 MB). */
  uploadFile(projectRoot: string, relPath: string, file: File, opts?: UploadOptions) {
    return uploadFileToServer(projectRoot, relPath, file, opts);
  }

  async mkdir(projectRoot: string, relPath: string) {
    const res = await fetch('/api/files/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: projectRoot, path: relPath }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Mkdir failed' }));
      throw new Error(data.error || 'Mkdir failed');
    }
  }

  async deleteEntry(projectRoot: string, relPath: string) {
    const res = await fetch('/api/files/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: projectRoot, path: relPath }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Delete failed' }));
      throw new Error(data.error || 'Delete failed');
    }
  }

  async searchFiles(projectRoot: string, query: string) {
    const params = new URLSearchParams({ root: projectRoot, q: query });
    const res = await fetch(`/api/files/search?${params}`);
    if (!res.ok) return { results: [], indexing: false };
    return res.json();
  }

  async grepContent(projectRoot: string, query: string, glob?: string): Promise<GrepResult> {
    const params = new URLSearchParams({ root: projectRoot, q: query });
    if (glob) params.set('glob', glob);
    const res = await fetch(`/api/files/grep?${params}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Grep failed' }));
      throw new Error(data.error || 'Grep failed');
    }
    return res.json();
  }

  // Both throw the server's reason on a refusal (Nov 17 2026): they used to swallow it, so a path the
  // server couldn't find opened nothing and said nothing (FileOpenChooser, ProjectTab's Reveal).
  async reveal(projectRoot: string, relPath: string) {
    await postFileAction('/api/files/reveal', projectRoot, relPath);
  }

  async openExternal(projectRoot: string, relPath: string) {
    await postFileAction('/api/files/open-external', projectRoot, relPath);
  }

  async invalidateSearchCache(projectRoot: string) {
    await fetch('/api/files/search/invalidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: projectRoot }),
    }).catch(() => {});
  }

  async resolvePath(rawPath: string): Promise<ResolvedPath> {
    const params = new URLSearchParams({ path: rawPath });
    const res = await fetch(`/api/files/resolve?${params}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(data.error || 'Failed to resolve path');
    }
    return res.json();
  }
}

// ---------------------------------------------------------------------------
// Local Provider (File System Access API — Chromium only)
// ---------------------------------------------------------------------------

const STREAMABLE_EXTENSIONS = new Set([
  '.pdf', '.xlsx', '.xls', '.docx', '.doc',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg',
  '.bmp', '.ico', '.avif', '.mp4', '.webm', '.ogg', '.mov', '.mp3', '.wav',
  '.flac', '.aac', '.m4a',
]);

const SKIP_DIRS = new Set([
  'node_modules', '.git', '__pycache__', 'venv', '.next', '.nuxt',
  'dist', 'build', 'coverage', '.cache', '.turbo', '.svelte-kit',
]);

export class LocalFileSystemProvider implements FileSystemProvider {
  readonly kind = 'local' as const;
  private handles = new Map<string, FileSystemDirectoryHandle>();

  /** Check if the File System Access API is available. */
  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
  }

  /** Prompt user to pick a directory, store the handle. */
  async requestAccess(projectRoot: string): Promise<boolean> {
    try {
      const handle = await window.showDirectoryPicker!({ mode: 'readwrite' });
      this.handles.set(projectRoot, handle);
      return true;
    } catch {
      return false;
    }
  }

  hasAccess(projectRoot: string): boolean {
    return this.handles.has(projectRoot);
  }

  private getHandle(projectRoot: string): FileSystemDirectoryHandle {
    const h = this.handles.get(projectRoot);
    if (!h) throw new Error('No local access granted for this project. Call requestAccess() first.');
    return h;
  }

  private async resolveHandle(root: FileSystemDirectoryHandle, relPath: string): Promise<FileSystemDirectoryHandle | FileSystemFileHandle> {
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    let current: FileSystemDirectoryHandle = root;
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i]);
    }
    if (parts.length === 0) return current;
    const last = parts[parts.length - 1];
    try {
      return await current.getDirectoryHandle(last);
    } catch {
      return await current.getFileHandle(last);
    }
  }

  private async resolveDir(root: FileSystemDirectoryHandle, relPath: string): Promise<FileSystemDirectoryHandle> {
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    let current: FileSystemDirectoryHandle = root;
    for (const part of parts) {
      current = await current.getDirectoryHandle(part);
    }
    return current;
  }

  async listDir(projectRoot: string, relPath: string, showHidden = false) {
    const root = this.getHandle(projectRoot);
    const dir = await this.resolveDir(root, relPath);
    const items: DirEntry[] = [];

    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory' && SKIP_DIRS.has(name)) continue;
      if (!showHidden && name.startsWith('.')) continue;
      if (handle.kind === 'file') {
        try {
          const file = await (handle as FileSystemFileHandle).getFile();
          items.push({ name, type: 'file', size: file.size, mtime: new Date(file.lastModified).toISOString() });
        } catch {
          items.push({ name, type: 'file' });
        }
      } else {
        items.push({ name, type: 'dir' });
      }
    }

    items.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    return { path: relPath, items };
  }

  async readFile(projectRoot: string, relPath: string): Promise<FileContent> {
    const root = this.getHandle(projectRoot);
    const handle = await this.resolveHandle(root, relPath) as FileSystemFileHandle;
    const file = await handle.getFile();
    const name = file.name;
    const ext = extOf(name).replace('.', '');
    const size = file.size;

    if (STREAMABLE_EXTENSIONS.has(extOf(name))) {
      const blobUrl = URL.createObjectURL(file);
      return { path: relPath, streamable: true, ext, size, name, blobUrl };
    }

    if (!isTextByName(name) || size > 10 * 1024 * 1024) {
      return { path: relPath, binary: true, size, name };
    }

    const content = await file.text();
    return { path: relPath, content, ext, size, name };
  }

  streamUrl(_projectRoot: string, _relPath: string): string {
    // Local provider creates blob URLs in readFile instead
    return '';
  }

  async writeFile(projectRoot: string, relPath: string, content: string) {
    const root = this.getHandle(projectRoot);
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: true });
    }
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
  }

  async uploadFile(projectRoot: string, relPath: string, file: File, opts: UploadOptions = {}) {
    const root = this.getHandle(projectRoot);
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: true });
    }
    let name = parts[parts.length - 1];
    const existing = await dir.getFileHandle(name).then((h) => h.getFile(), () => null);
    const policy = opts.exists ?? 'fail';
    if (existing && policy === 'fail') throw new UploadError('A file has that name', 'exists', 409, existing.size);
    if (existing && policy === 'rename') {
      const taken = new Set<string>();
      for await (const key of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) taken.add(key.toLowerCase());
      name = keepBothName(name, (n) => taken.has(n.toLowerCase()));
    }
    if (opts.signal?.aborted) throw new UploadError('Cancelled', 'aborted');
    const fileHandle = await dir.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(file);
    await writable.close();
    opts.onProgress?.(file.size, file.size);
    return { path: '/' + [...parts.slice(0, -1), name].join('/'), size: file.size };
  }

  async mkdir(projectRoot: string, relPath: string) {
    const root = this.getHandle(projectRoot);
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    let dir = root;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create: true });
    }
  }

  async deleteEntry(projectRoot: string, relPath: string) {
    const root = this.getHandle(projectRoot);
    const parts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    if (parts.length === 0) throw new Error('Cannot delete project root');
    let parent = root;
    for (let i = 0; i < parts.length - 1; i++) {
      parent = await parent.getDirectoryHandle(parts[i]);
    }
    await parent.removeEntry(parts[parts.length - 1], { recursive: true });
  }

  async searchFiles(projectRoot: string, query: string) {
    // Fall back to API for fuzzy search (requires server-side index)
    const api = new ApiFileSystemProvider();
    return api.searchFiles(projectRoot, query);
  }

  async grepContent(projectRoot: string, query: string, glob?: string): Promise<GrepResult> {
    // Fall back to API for grep (requires server-side grep/ripgrep)
    const api = new ApiFileSystemProvider();
    return api.grepContent(projectRoot, query, glob);
  }

  async reveal(projectRoot: string, relPath: string) {
    // Fall back to API (requires server-side open command)
    const api = new ApiFileSystemProvider();
    return api.reveal(projectRoot, relPath);
  }

  async openExternal(projectRoot: string, relPath: string) {
    // Fall back to API (requires server-side open command)
    const api = new ApiFileSystemProvider();
    return api.openExternal(projectRoot, relPath);
  }

  async invalidateSearchCache(projectRoot: string) {
    const api = new ApiFileSystemProvider();
    return api.invalidateSearchCache(projectRoot);
  }

  async resolvePath(rawPath: string): Promise<ResolvedPath> {
    const api = new ApiFileSystemProvider();
    return api.resolvePath(rawPath);
  }
}

// ---------------------------------------------------------------------------
// Singleton + detection
// ---------------------------------------------------------------------------

let _provider: FileSystemProvider | null = null;

export function getFileSystemProvider(): FileSystemProvider {
  if (!_provider) {
    _provider = new ApiFileSystemProvider();
  }
  return _provider;
}

export function setFileSystemProvider(p: FileSystemProvider): void {
  _provider = p;
}

/** Check if we're running on localhost (candidate for local FS access). */
export function isLocalHost(): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}
