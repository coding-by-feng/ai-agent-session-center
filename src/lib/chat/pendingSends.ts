/**
 * @module pendingSends
 * A prompt sent from the chat shows as your bubble at once (Dec 14 2026), before the CLI writes it to its transcript.
 * This decides which of those bubbles are still needed. Pure.
 *
 * A bubble goes when a user row with the same text, newer than the send, loads; when the agent didn't take it, so the
 * session's queue holds it now under the same key (Dec 24 2026); or after SEND_TTL_MS. A prompt you queue has none: the
 * queue shows it. Each row answers one bubble, oldest first, so the same text sent twice waits for two rows.
 */
import type { ChatEntry } from '@/types/chat';
import { namesPhoto, samePrompt } from '@/lib/samePrompt';

export interface PendingSend {
  /** Its request key on the Mac: a queued copy carries it in its mark. */
  id: string;
  text: string;
  images: number;
  /** Epoch ms of the send, on this device's clock. */
  at: number;
}

export const SEND_TTL_MS = 10 * 60_000;
/** Allowance for the CLI's clock (another computer) being behind this device's. */
const CLOCK_SLACK_MS = 60_000;

/** What was sent, as its row says it. */
function rowText(entry: ChatEntry): string | null {
  if (entry.kind === 'user') return entry.text;
  if (entry.kind !== 'command') return null;
  const name = entry.name.startsWith('/') ? entry.name : `/${entry.name}`;
  return `${name} ${entry.args ?? ''}`;
}

/** Is the row nothing but photos? */
function isOnlyPhotos(entry: ChatEntry): boolean {
  if (entry.kind !== 'user') return false;
  return ((entry.images ?? 0) > 0 || namesPhoto(entry.text)) && !hasWords(entry.text);
}

const hasWords = (text: string): boolean => samePrompt(text, text);

function answers(entry: ChatEntry, send: PendingSend): boolean {
  if (entry.timestamp < send.at - CLOCK_SLACK_MS) return false;
  const said = rowText(entry);
  if (said === null) return false;
  return hasWords(send.text) ? samePrompt(send.text, said) : isOnlyPhotos(entry);
}

/** The sends still waiting for their row, in the order they were sent. `queuedKeys`: the marks in the session's queue. */
export function visiblePendingSends(
  sends: readonly PendingSend[], entries: readonly ChatEntry[], queuedKeys: ReadonlySet<string>, now: number,
): PendingSend[] {
  const used = new Set<number>();
  const out: PendingSend[] = [];
  for (const send of [...sends].sort((a, b) => a.at - b.at)) {
    const row = entries.findIndex((entry, i) => !used.has(i) && answers(entry, send));
    if (row !== -1) used.add(row);
    else if (!queuedKeys.has(send.id) && now - send.at <= SEND_TTL_MS) out.push(send);
  }
  return out;
}
