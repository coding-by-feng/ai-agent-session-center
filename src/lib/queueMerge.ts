/**
 * @module queueMerge
 * Three-way merge of ONE session's prompt queue, by item id.
 *
 * Why this exists: the queue is shared by whole-list writes. Every window pushes
 * its entire list a moment after each edit, and the server keeps the last list it
 * was given. With one writer that is fine. With two (the docked queue and a float,
 * or two devices) it is not: window F pushes a list built before it saw that window
 * M had sent an item and removed it, M applies that list wholesale, and the item is
 * back — to be sent a second time. M's own pending push (built before F's arrived)
 * then overwrites the server with a list that has lost what F just added.
 *
 * So a window holding edits the server has not seen yet does not replace its list
 * with the incoming one. It merges, from three lists:
 *
 *   base   — what this window last knew the server to hold
 *   local  — what it holds now (base + its pending edits)
 *   remote — what just arrived
 *
 * and pushes the result. The rules, per item id:
 *
 *   - Remote order wins, and remote items come first.
 *   - An item this window removed since base stays removed, even though remote
 *     still lists it. Removal is usually the scheduler consuming a sent item, and
 *     bringing it back sends the prompt twice.
 *   - An item the remote removed stays removed, even if this window edited it.
 *     (A deletion beats an edit: the edit would only resurrect it.)
 *   - An item both sides hold is merged field by field: every field this window
 *     changed since base keeps this window's value (one both sides changed goes to
 *     this window), every other field takes the remote's, so an edit made
 *     elsewhere still lands. By field, not by item, because the scheduler keeps
 *     rewriting an item's own bookkeeping (lastFiredAt, nextFireAt, execState) in
 *     one window while its text is being edited in another, and keeping either
 *     side's whole copy would throw the other's change away.
 *   - An item only this window has, and base never had, is its own pending add:
 *     kept, after the remote items. Unless the Mac marked it (`send`): then the Mac
 *     had it, and it is gone because the agent took it or a person removed it.
 *   - The Mac's mark (`send`, server/queueItemSend.ts) is always the remote's: only
 *     the Mac sets it. A window can only have taken that same mark off, by changing
 *     the item.
 *   - Words this window changed while the Mac was already typing the prompt as it
 *     was come too late. The item keeps the Mac's, and this window's become a prompt
 *     of their own right behind it, switched off (`withLateEdit`).
 *
 * It is NOT a protocol. Two pushes that are on the wire at the same moment are
 * still resolved by whichever the server handles last; this only covers the long
 * window in which one side's push is waiting out its debounce. See
 * `queueStore.applyRemoteQueue`.
 *
 * Pure, like the other queue helpers, so the rules are testable without a store.
 */
import { getActiveStep, isSending, itemType } from '@/lib/queueStep';
import type { QueueAutomationConfig, QueueItem } from '@/stores/queueStore';

/**
 * Fields that do not make an item "changed". `position` is the item's place in the
 * list, which the merge decides; `sessionId` is the key the list lives under, which
 * differs only when a window has re-keyed the session first; `send` has a rule of its
 * own (`mergedMark`).
 */
const IGNORED_FIELDS: ReadonlySet<string> = new Set(['position', 'sessionId', 'send']);

/** Structural equality for JSON-shaped values; an `undefined` field equals an absent one. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, i) => sameValue(value, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameValue(left[key], right[key])) return false;
  }
  return true;
}

/** Do two queue automation configs say the same thing? Structural, like the items: an absent field equals `undefined`. */
export function sameAutomation(a: unknown, b: unknown): boolean {
  return sameValue(a, b);
}

/** The fields (other than the ignored ones) on which two items differ. */
function changedFields(from: QueueItem, to: QueueItem): string[] {
  const before = from as unknown as Record<string, unknown>;
  const after = to as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => !IGNORED_FIELDS.has(key) && !sameValue(before[key], after[key]));
}

/**
 * One session's automation switches, merged key by key against the config the server last held. A switch this
 * window changed since `base` keeps this window's value (one both sides changed goes to this window, the person
 * wins, and one the window cleared stays cleared); every other switch takes the remote's, so a central's own
 * `queue_pause` lands beside the person's `autoEnter` flip instead of undoing it. Disjoint keys are what two
 * writers each chose, not a combination nobody did. Returns `mine` itself when the window changed nothing the
 * remote did not also say, so a caller can tell "nothing to apply" by identity; never edits an input.
 */
export function mergeAutomation(
  base: QueueAutomationConfig,
  mine: QueueAutomationConfig,
  theirs: QueueAutomationConfig,
): QueueAutomationConfig {
  const before = base as unknown as Record<string, unknown>;
  const local = mine as unknown as Record<string, unknown>;
  const remote = theirs as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...remote };
  for (const key of new Set([...Object.keys(before), ...Object.keys(local)])) {
    if (sameValue(before[key], local[key])) continue;
    if (local[key] === undefined) delete merged[key];
    else merged[key] = local[key];
  }
  return sameValue(merged, local) ? mine : (merged as unknown as QueueAutomationConfig);
}

/** `item` with this mark, or with none. */
export function withMark(item: QueueItem, send: QueueItem['send'] | null): QueueItem {
  const next = { ...item };
  if (send) next.send = send;
  else delete next.send;
  return next;
}

/** The mark both copies come to: the remote's, unless this window took that very mark off by changing the item. */
function mergedMark(before: QueueItem | undefined, mine: QueueItem, theirs: QueueItem): QueueItem['send'] {
  const takenOff = !!before?.send && !mine.send && theirs.send?.id === before.send.id && theirs.send.state === before.send.state;
  return takenOff ? undefined : theirs.send;
}

/**
 * The one item both sides hold. `before` is its copy in base, if base had one: with
 * none there is nothing to say which side changed what, and this window's copy is the
 * one carrying the edits it is trying not to lose.
 */
function mergeItem(before: QueueItem | undefined, mine: QueueItem, theirs: QueueItem): QueueItem {
  const send = mergedMark(before, mine, theirs);
  if (!before) return sameValue(mine.send, send) ? mine : withMark(mine, send);
  const mineChanged = changedFields(before, mine);
  if (mineChanged.length === 0) return sameValue(theirs.send, send) ? theirs : withMark(theirs, send);

  const merged = withMark(theirs, send) as unknown as Record<string, unknown>;
  const local = mine as unknown as Record<string, unknown>;
  for (const key of mineChanged) {
    // A field this window cleared is cleared in the result too, not left at the remote's value.
    if (local[key] === undefined) delete merged[key];
    else merged[key] = local[key];
  }
  return merged as unknown as QueueItem;
}

/** Did this window change the very words the Mac is typing? Not for a loop: it has the new ones from its next time on. */
function editCameLate(before: QueueItem | undefined, mine: QueueItem, theirs: QueueItem): boolean {
  if (!isSending(theirs) || itemType(theirs) === 'loop') return false;
  const { execState, execStepIdx } = theirs;
  const typed = (item: QueueItem) => getActiveStep({ ...item, execState, execStepIdx });
  return !sameValue(typed(mine), typed(theirs)) && (!before || !sameValue(typed(mine), typed(before)));
}

/**
 * An item the Mac has started to type, beside this window's copy of it. Usually one item. Words that were saved too late
 * can't be sent any more, nor may they be lost or go out as a second prompt by themselves: they become an item of their
 * own, switched off until a person turns it on.
 */
export function withLateEdit(before: QueueItem | undefined, mine: QueueItem, theirs: QueueItem, newId: () => number): QueueItem[] {
  if (!editCameLate(before, mine, theirs)) return [mergeItem(before, mine, theirs)];
  const copy: QueueItem = { ...withMark(mine, null), id: newId(), disabled: true };
  delete copy.execState;
  delete copy.execStepIdx;
  delete copy.forceStart;
  return [theirs, copy];
}

/** Does `merged` hold words that were saved too late: an item neither side had? */
export function hasLateEdit(merged: readonly QueueItem[], local: readonly QueueItem[], remote: readonly QueueItem[]): boolean {
  const known = new Set([...local, ...remote].map((it) => it.id));
  return merged.some((it) => !known.has(it.id));
}

/** An id no item in these lists has: the time, or the next one free. */
export function freshItemId(now: number, ...lists: ReadonlyArray<readonly QueueItem[]>): number {
  const taken = new Set(lists.flat().map((it) => it.id));
  let id = now;
  while (taken.has(id)) id += 1;
  return id;
}

/**
 * Merge `local` and `remote` against the `base` both descend from. Returns a new
 * list with dense positions; none of the inputs is modified. See the module comment
 * for the rules.
 */
export function mergeQueueItems(
  base: readonly QueueItem[],
  local: readonly QueueItem[],
  remote: readonly QueueItem[],
  now = Date.now(),
): QueueItem[] {
  const baseById = new Map(base.map((it) => [it.id, it]));
  const localById = new Map(local.map((it) => [it.id, it]));
  const remoteIds = new Set(remote.map((it) => it.id));

  const merged: QueueItem[] = [];

  for (const theirs of remote) {
    const before = baseById.get(theirs.id);
    const mine = localById.get(theirs.id);
    if (!mine) {
      // Gone here. If base had it, this window removed it: it stays gone.
      // If base never had it, it is someone else's add.
      if (!before) merged.push(theirs);
      continue;
    }
    merged.push(...withLateEdit(before, mine, theirs, () => freshItemId(now, base, local, remote, merged)));
  }

  for (const mine of local) {
    if (remoteIds.has(mine.id)) continue;
    // Base had it and remote does not: the remote removed it, and that wins. The same for one the Mac marked.
    if (baseById.has(mine.id) || mine.send) continue;
    merged.push(mine);
  }

  return merged.map((it, index) => (it.position === index ? it : { ...it, position: index }));
}
