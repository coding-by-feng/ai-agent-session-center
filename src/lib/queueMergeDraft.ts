/**
 * queueMergeDraft — merging several queued prompts into one (Dec 14 2026).
 *
 * The QUEUE tab's Select → Merge builds a draft from the selected items with
 * `mergeQueueDraft`, the user reviews it in `QueueItemEditModal`, and
 * `queueStore.mergeItems` swaps the items for the result in one write.
 *
 * Rules:
 *  - Only plain Once items merge: no Loop or Schedule, no before/after chain
 *    steps, not mid-chain and not forced by ⚡ NOW. A paused (disabled) Once
 *    item may merge; the result is active.
 *  - Texts join in queue order with a blank line between them.
 *  - Slash commands and Codex `$skills` a part ENDS with (`… /skill-finder /rar`)
 *    are pulled off, deduplicated in order of first appearance and put once on
 *    the last line. A part that STARTS with one (`/clear …`) is refused: moving
 *    it would change what it does.
 *  - Images are combined in order and must fit one prompt's caps
 *    (`queueImageLimits`); a draft that would drop any is refused.
 */
import type { QueueItem, QueueImageAttachment } from '@/stores/queueStore';
import { MAX_PROMPT_IMAGES_CHARS, MAX_QUEUE_IMAGES } from './queueImageLimits';
import { isSending } from './queueStep';

/** A trailing `/command` or `$skill` token at the very end of a text. */
const TRAILING_COMMAND = /(?:^|\s)([/$][A-Za-z][\w:.-]*)\s*$/;
/** A text that begins with a command. */
const LEADING_COMMAND = /^\s*[/$][A-Za-z]/;

/** Why one item can't be merged, or null when it can. */
export function unmergeableReason(item: QueueItem): string | null {
  const type = item.type ?? 'once';
  if (type === 'loop') return 'Loop prompts can’t be merged';
  if (type === 'schedule') return 'Scheduled prompts can’t be merged';
  if ((item.beforeChain?.length ?? 0) > 0 || (item.afterChain?.length ?? 0) > 0) {
    return 'Prompts with chain steps can’t be merged';
  }
  if ((item.execState && item.execState !== 'idle') || item.forceStart || isSending(item)) return 'This prompt is being sent';
  if (LEADING_COMMAND.test(item.text)) return 'A prompt that starts with a command can’t be merged';
  return null;
}

/** A text split into its body and the commands it ends with, in their order. */
export function splitTrailingCommands(text: string): { body: string; commands: string[] } {
  let body = text.trimEnd();
  const commands: string[] = [];
  for (;;) {
    const m = TRAILING_COMMAND.exec(body);
    if (!m) break;
    commands.unshift(m[1]);
    body = body.slice(0, m.index).trimEnd();
  }
  return { body, commands };
}

export type MergeDraft =
  | { ok: true; text: string; images: QueueImageAttachment[] }
  | { ok: false; reason: string };

/** The merged prompt for `items` (already in queue order). */
export function mergeQueueDraft(items: readonly QueueItem[]): MergeDraft {
  if (items.length < 2) return { ok: false, reason: 'Select at least two prompts to merge' };
  for (const item of items) {
    const reason = unmergeableReason(item);
    if (reason) return { ok: false, reason };
  }
  const bodies: string[] = [];
  const commands: string[] = [];
  for (const item of items) {
    const { body, commands: own } = splitTrailingCommands(item.text);
    if (body) bodies.push(body);
    for (const c of own) if (!commands.includes(c)) commands.push(c);
  }
  const images = items.flatMap((i) => i.images ?? []);
  if (images.length > MAX_QUEUE_IMAGES) {
    return { ok: false, reason: `A prompt holds at most ${MAX_QUEUE_IMAGES} images: these have ${images.length}` };
  }
  if (images.reduce((n, i) => n + i.dataUrl.length, 0) > MAX_PROMPT_IMAGES_CHARS) {
    return { ok: false, reason: 'These prompts’ images are too large together for one prompt' };
  }
  const parts = commands.length > 0 ? [...bodies, commands.join(' ')] : bodies;
  return { ok: true, text: parts.join('\n\n'), images };
}
