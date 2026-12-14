/**
 * sentPromptImages — the images a sent prompt carried, as the queue's History → Sent tab shows them (Dec 4 2026).
 * The Mac keeps a copy of each `[Image #N]` a Claude prompt named (server/promptImages.ts); this reads them back,
 * once per prompt, and turns a row into what "Queue again" adds: the text without its dead placeholders, plus the
 * images as queue attachments.
 */
import type { QueueImageAttachment } from '@/stores/queueStore';

const PLACEHOLDER_RE = /\[Image #\d{1,4}\]/g;

export function hasImagePlaceholders(text: string): boolean {
  return /\[Image #\d{1,4}\]/.test(text);
}

/** The text with its `[Image #N]` placeholders removed and the blank space they leave tidied. */
export function withoutImagePlaceholders(text: string): string {
  return text.replace(PLACEHOLDER_RE, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

type Fetch = (url: string) => Promise<Response>;

const cache = new Map<string, Promise<QueueImageAttachment[]>>();

/** The kept images of one prompt, read once (a failure is not cached, so a later look tries again). */
export function fetchPromptImages(sessionId: string, timestamp: number, fetchImpl: Fetch): Promise<QueueImageAttachment[]> {
  const key = `${sessionId}:${timestamp}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const read = (async () => {
    const res = await fetchImpl(`/api/sessions/${encodeURIComponent(sessionId)}/prompt-images?ts=${timestamp}`);
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as { data?: { images?: unknown } };
    const images = Array.isArray(body.data?.images) ? body.data.images : [];
    return images
      .filter((i): i is { name: string; dataUrl: string } => !!i && typeof i.name === 'string' && typeof i.dataUrl === 'string' && i.dataUrl.startsWith('data:image/'))
      .map((i) => ({ name: i.name, dataUrl: i.dataUrl }));
  })();
  cache.set(key, read);
  read.catch(() => cache.delete(key));
  return read;
}

/** For tests. */
export function __clearPromptImageCache(): void {
  cache.clear();
}
