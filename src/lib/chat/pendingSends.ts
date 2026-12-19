/**
 * @module pendingSends
 * A prompt sent from the chat composer shows as your bubble at once (Dec 14 2026), before the CLI
 * writes it to its transcript, and in the Formatted view even when it was queued (that view hides
 * queue rows). This decides which of those bubbles are still needed. Pure.
 *
 *   send   until a user row with the same text, newer than the send, loads; at most SEND_TTL_MS
 *   queue  while the session's queue holds the text, and QUEUE_GRACE_MS after it left (sent: the
 *          row is about to load; removed or edited: the bubble goes)
 *
 * Each row answers one bubble, oldest first, so the same text sent twice waits for two rows.
 */
import type { ChatEntry } from '@/types/chat';
import { unwrapPastedContent } from '@/lib/pastedContent';

export interface PendingSend {
  id: string;
  text: string;
  images: number;
  how: 'send' | 'queue';
  /** Epoch ms of the send, on this device's clock. */
  at: number;
  /** Last time the session's queue was seen holding it (queued sends only). */
  seenInQueueAt?: number;
}

export const SEND_TTL_MS = 10 * 60_000;
export const QUEUE_GRACE_MS = 60_000;
/** Allowance for the CLI's clock (another computer) being behind this device's. */
const CLOCK_SLACK_MS = 60_000;

/** The text as a transcript row would carry it: image markers out, whitespace collapsed. */
export function normalizeSent(text: string): string {
  return text.replace(/\[Image #\d+\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A photo sent with a prompt is typed as its file path on the Mac (`/tmp/claude-queue-images/queue-img-…`, see
 * server/queueImages.ts), after the text, so the CLI's row carries the paths (Dec 18 2026).
 */
const QUEUE_IMAGE_PATH_RE = /(?:\/private)?\/tmp\/claude-queue-images\/queue-img-\d+-[a-z0-9]+\.[A-Za-z0-9_]+/g;

function queueImageCount(entry: ChatEntry): number {
  return entry.kind === 'user' ? (entry.text.match(QUEUE_IMAGE_PATH_RE)?.length ?? 0) : 0;
}

function rowText(entry: ChatEntry): string | null {
  // A long paste comes back wrapped in <pasted_content> (an older Mac's server does not unwrap it).
  if (entry.kind === 'user') return normalizeSent(unwrapPastedContent(entry.text).replace(QUEUE_IMAGE_PATH_RE, ' '));
  if (entry.kind === 'command') {
    const name = entry.name.startsWith('/') ? entry.name : `/${entry.name}`;
    return normalizeSent(`${name} ${entry.args ?? ''}`);
  }
  return null;
}

function answers(entry: ChatEntry, send: PendingSend): boolean {
  if (entry.timestamp < send.at - CLOCK_SLACK_MS) return false;
  const text = rowText(entry);
  if (text === null) return false;
  const sent = normalizeSent(send.text);
  if (sent === '') return entry.kind === 'user' && ((entry.images ?? 0) > 0 || queueImageCount(entry) > 0) && text === '';
  // Spaces aside: where the CLI cut a long paste, a line break of the original can be lost or one added.
  return text === sent || text.replace(/\s/g, '') === sent.replace(/\s/g, '');
}

/** The sends still waiting for their row, in the order they were sent. */
export function visiblePendingSends(
  sends: readonly PendingSend[],
  entries: readonly ChatEntry[],
  queueTexts: ReadonlySet<string>,
  now: number,
): PendingSend[] {
  const used = new Set<number>();
  const out: PendingSend[] = [];
  for (const send of [...sends].sort((a, b) => a.at - b.at)) {
    const row = entries.findIndex((entry, i) => !used.has(i) && answers(entry, send));
    if (row !== -1) {
      used.add(row);
      continue;
    }
    if (send.how === 'send' && now - send.at > SEND_TTL_MS) continue;
    if (send.how === 'queue' && !queueTexts.has(normalizeSent(send.text)) && now - (send.seenInQueueAt ?? send.at) > QUEUE_GRACE_MS) continue;
    out.push(send);
  }
  return out;
}
