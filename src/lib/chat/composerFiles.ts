/**
 * composerFiles — files pasted (⌘V) or dropped on the chat composer (Dec 4 2026). Photos and videos are
 * the composer's own attachments; any other file is uploaded to the Mac and its path written into the
 * message (the desktop Formatted view only: a phone's files don't belong on the Mac's disk unasked).
 */
import { videoTypeOf } from './videoAttach';

export interface SortedComposerFiles {
  /** Photos and videos: the composer's attachments. */
  media: File[];
  /** Everything else: uploaded, then named by path. */
  other: File[];
}

export function sortComposerFiles(files: readonly File[]): SortedComposerFiles {
  const media: File[] = [];
  const other: File[] = [];
  for (const f of files) (f.type.startsWith('image/') || videoTypeOf(f) ? media : other).push(f);
  return { media, other };
}

/** The files a paste or drop carries; empty for a plain-text paste. */
export function filesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.files && data.files.length > 0) return Array.from(data.files);
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

/** The message text with `paths` added at the end, one space apart. */
export function withFilePaths(text: string, paths: readonly string[]): string {
  if (paths.length === 0) return text;
  const quoted = paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
  const base = text.replace(/\s+$/, '');
  return base ? `${base} ${quoted}` : quoted;
}
