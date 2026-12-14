/**
 * fileDownload — the PROJECT tab's Download button (Dec 7 2026): save the open file as a copy.
 *
 * Served from the Mac (`/api/files/stream`): `&download=1` makes the server answer as an
 * attachment, so the browser (or Electron's Save dialog) saves the real bytes, whatever the type
 * and size, without reading the file into this page. From a local folder (the File System Access
 * provider has no URL) it saves the blob the viewer already holds, or the text it shows.
 */

export interface DownloadSource {
  /** The provider's stream URL for the file; empty for a local folder. */
  streamUrl: string;
  /** A blob: URL the viewer already made (local folder). */
  blobUrl?: string;
  /** The text the viewer shows, when nothing else is available. */
  content?: string;
}

export type DownloadTarget = { href: string; temporary: boolean } | null;

/** Where to save the file from; `temporary` means the caller revokes the URL after the click. */
export function downloadTarget(src: DownloadSource): DownloadTarget {
  if (src.streamUrl) return { href: `${src.streamUrl}&download=1`, temporary: false };
  if (src.blobUrl) return { href: src.blobUrl, temporary: false };
  if (src.content !== undefined) {
    return { href: URL.createObjectURL(new Blob([src.content], { type: 'text/plain' })), temporary: true };
  }
  return null;
}

/** Save `name` from the source. False when there is nothing to save. */
export function downloadFile(src: DownloadSource, name: string): boolean {
  const target = downloadTarget(src);
  if (!target) return false;
  const a = document.createElement('a');
  a.href = target.href;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (target.temporary) setTimeout(() => URL.revokeObjectURL(target.href), 0);
  return true;
}

/** Pure: the address of a project folder as a .zip (`GET /api/files/archive`, Dec 9 2026). */
export function folderArchiveUrl(root: string, relPath: string): string {
  return `/api/files/archive?${new URLSearchParams({ root, path: relPath || '/' }).toString()}`;
}

/**
 * Save a project folder as `<name>.zip`. The server streams it as an attachment, so the browser
 * (or Electron's Save dialog; a Client window allows its own origin, `isOwnDownload`) saves it
 * without this page holding it.
 */
export function downloadFolder(root: string, relPath: string): void {
  const a = document.createElement('a');
  a.href = folderArchiveUrl(root, relPath);
  a.rel = 'noopener';
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
