// queueRows.ts — a call's rows as items of the session's Queue panel (Jan 2 2027). A picture goes along as the queue's
// own attachment, read from where the call saved it, so it outlives the 24 h sweep of that folder. Any other file, or a
// picture too large to keep in a queue, is named in the text by its path.

import { readFileSync, statSync } from 'fs';
import { extname } from 'path';
import type { CallAttachment } from './callAttach.js';
import { MAX_QUEUE_IMAGES } from '../../src/lib/queueImageLimits.js';
import { typedText, type CallRow } from './callRows.js';

export interface QueueEntry {
  text: string;
  images: { name: string; dataUrl: string }[];
}

/** What Claude Code and Codex read, and a queue keeps. */
const IMAGE_TYPES: Readonly<Record<string, string>> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif' };
/** One picture, and all of one send: the whole queue syncs as a payload of 8 MB, base64 a third larger than the file. */
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const IMAGES_MAX_BYTES = 4 * 1024 * 1024;

export function queueEntries(rows: readonly CallRow[]): QueueEntry[] {
  let room = IMAGES_MAX_BYTES;
  const pictureOf = (file: CallAttachment): { name: string; dataUrl: string } | null => {
    const type = file.kind === 'photo' && file.path ? IMAGE_TYPES[extname(file.path).toLowerCase()] : undefined;
    if (!type || !file.path) return null;
    try {
      const { size } = statSync(file.path);
      if (size > IMAGE_MAX_BYTES || size > room) return null;
      const dataUrl = `data:image/${type};base64,${readFileSync(file.path).toString('base64')}`;
      room -= size;
      return { name: file.name, dataUrl };
    } catch {
      return null;
    }
  };
  return rows.map((row) => {
    let pictures = 0;
    const read = row.files.map((file) => {
      // The queue sends no item with more pictures than this: the others go by their path.
      const picture = pictures < MAX_QUEUE_IMAGES ? pictureOf(file) : null;
      if (picture) pictures += 1;
      return { file, picture };
    });
    return {
      text: typedText(row, read.filter((r) => r.picture === null).map((r) => r.file)),
      images: read.flatMap((r) => (r.picture ? [r.picture] : [])),
    };
  });
}
