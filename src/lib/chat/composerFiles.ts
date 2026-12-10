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

/** Where the caret (or the selection) was in the box; null when it had no focus. */
export interface ComposerSelection {
  start: number;
  end: number;
}

/**
 * The message text with uploaded `paths` put in the way the terminal view puts them (Dec 10 2026): at the caret,
 * replacing a selection, joined by one space (useTerminal pastes `paths.join(' ')`). A space is added on a side only
 * where the paths would touch a word, and the caret lands right after them. With no caret they go at the end. No
 * quoting: an uploaded path never holds a space (server/terminalFilesRouter.ts turns them into `-`).
 */
export function insertFilePaths(
  text: string,
  paths: readonly string[],
  selection: ComposerSelection | null,
): { text: string; caret: number } {
  const joined = paths.join(' ');
  if (selection === null) {
    const base = text.replace(/\s+$/, '');
    if (joined === '') return { text, caret: text.length };
    const out = base ? `${base} ${joined}` : joined;
    return { text: out, caret: out.length };
  }
  const start = Math.min(Math.max(0, selection.start), text.length);
  const end = Math.min(Math.max(start, selection.end), text.length);
  if (joined === '') return { text, caret: start };
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : '';
  const trail = after !== '' && !/^\s/.test(after) ? ' ' : '';
  const head = `${before}${lead}${joined}`;
  return { text: `${head}${trail}${after}`, caret: head.length };
}
