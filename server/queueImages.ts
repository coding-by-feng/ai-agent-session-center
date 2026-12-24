// queueImages.ts — where uploaded prompt images live, and how a request names one (AASC-42).
//
// POST /api/queue-images saves each image as `queue-img-<ms>-<random>.<ext>` here
// and answers with the paths and their ids (the file names). The queue's sender saves an item's
// photos the same way (queueItemSend.ts); one that can't be saved stops the send. A prompt sent through
// the Mac (POST /api/sessions/:id/prompt) names its images by id only; the server
// turns an id back into the path it types, so a request can never point the CLI at
// another file.

import { mkdirSync, statSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import log from './logger.js';

export const QUEUE_IMAGES_DIR = '/tmp/claude-queue-images';

/** The exact shape of a saved image's file name. */
const QUEUE_IMAGE_ID_RE = /^queue-img-\d{1,16}-[a-z0-9]{1,12}\.[A-Za-z0-9_]{1,10}$/;

export function isQueueImageId(id: string): boolean {
  return QUEUE_IMAGE_ID_RE.test(id);
}

/** The id of a saved image: its file name. */
export function queueImageId(path: string): string {
  return basename(path);
}

/** The path of a saved image that still exists, or null (a malformed id, or swept after 24 h). */
export function resolveQueueImage(id: string, dir: string = QUEUE_IMAGES_DIR): string | null {
  if (!isQueueImageId(id)) return null;
  const path = join(dir, id);
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

const IMAGE_DATA_URL_RE = /^data:image\/([\w.+-]+);base64,(.+)$/;

/** `image/svg+xml` → svg, `image/jpeg` → jpg: the file's ending, as QUEUE_IMAGE_ID_RE takes it. */
const extensionOf = (type: string): string => (type === 'jpeg' ? 'jpg' : type.split('+')[0].replace(/\W/g, '').slice(0, 10));

/** Save pictures for an agent to read: each one's path, or null for one that isn't a picture or couldn't be written. */
export function saveQueueImages(images: ReadonlyArray<{ dataUrl: string }>, dir: string): (string | null)[] {
  try {
    mkdirSync(dir, { recursive: true });
  } catch { /* every write below fails and says so */ }
  return images.map((image) => {
    // Read from a stored queue, where a client may have saved anything.
    const match = typeof image?.dataUrl === 'string' ? IMAGE_DATA_URL_RE.exec(image.dataUrl) : null;
    const ext = match ? extensionOf(match[1]) : '';
    if (!match || !ext) return null;
    const path = join(dir, `queue-img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
    try {
      const bytes = Buffer.from(match[2], 'base64');
      if (bytes.length === 0) return null;
      writeFileSync(path, bytes);
      return path;
    } catch (err: unknown) {
      log.warn('queue-images', `Saving a picture failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  });
}
