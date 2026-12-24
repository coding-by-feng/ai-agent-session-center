// callLines.ts — the pure parts of a desktop call's transcript and ＋ Add chips (moved out of voiceCallStore.ts on
// Dec 24 2026, when the store began to hold several calls). The store re-exports them.
import type { CallTranscriptLine } from '../../../mobile/shell/src/voiceCall';
import type { AddedKind } from '../../../mobile/shell/src/callAdd';

/** A transcript line with the time it began (ms), for the CALL tab's bubbles. Stamped here, on the desktop only. */
export type DesktopCallLine = CallTranscriptLine & { at: number };

/**
 * Carries each line's time over from `prev` to `next`: a line kept as is, or the last line grown by a delta, keeps its
 * time; a new line gets `now`. The shared helpers (addTranscript, addCentralReplies) know nothing of `at`.
 */
export function stampLines(prev: readonly DesktopCallLine[], next: readonly CallTranscriptLine[], now: number): DesktopCallLine[] {
  const last = prev[prev.length - 1];
  return next.map((line) => {
    const kept = prev.find((p) => p === line);
    if (kept) return kept;
    if (last && line.role === last.role && line.text.startsWith(last.text) && next[next.length - 1] === line) {
      return { ...line, at: last.at };
    }
    return { ...line, at: now };
  });
}

/**
 * One thing added for the next question (Dec 8 2026, ＋ Add): shown at once while it uploads, then `ready` with the
 * server's id, or `failed` with why (kept until ✕). A ready chip goes once the server no longer holds it (the next
 * question took it); `readyAt` keeps a progress answer asked for before the upload finished from clearing it.
 */
export interface CallAddedChip {
  key: string;
  name: string;
  kind: AddedKind | null;
  state: 'uploading' | 'ready' | 'failed';
  id: string | null;
  message: string | null;
  /** An object URL for an image's thumbnail; revoked when the chip goes. */
  preview: string | null;
  readyAt: number | null;
}

/**
 * The server's `pending` is the truth (Dec 8 2026, review): a question takes every item, and one the session never
 * answered puts them back (voiceCall.ts `putBack`); an upload that timed out here may have landed there. So a ready
 * chip the server no longer holds goes, and an item it holds that no chip shows comes back as a ready chip (no
 * thumbnail), replacing a failed chip of the same name. A chip ready after the read was asked for stays as it is.
 */
export function reconcileAdded(
  chips: readonly CallAddedChip[],
  pending: readonly { id: string; kind: AddedKind; name: string }[],
  askedAt: number,
  removed: ReadonlySet<string>,
  nextKey: () => string,
): { added: CallAddedChip[]; dropped: CallAddedChip[] } {
  const held = new Set(pending.map((p) => p.id));
  const shown = new Set(chips.map((c) => c.id).filter((id): id is string => id !== null));
  const back = pending.filter((p) => !shown.has(p.id) && !removed.has(p.id));
  const backNames = new Set(back.map((p) => p.name));
  const dropped = chips.filter(
    (c) =>
      (c.state === 'ready' && c.readyAt !== null && c.readyAt <= askedAt && c.id !== null && !held.has(c.id)) ||
      (c.state === 'failed' && backNames.has(c.name)),
  );
  if (dropped.length === 0 && back.length === 0) return { added: [...chips], dropped: [] };
  return {
    added: [
      ...chips.filter((c) => !dropped.includes(c)),
      ...back.map((p): CallAddedChip => ({
        key: nextKey(), name: p.name, kind: p.kind, state: 'ready', id: p.id, message: null, preview: null, readyAt: askedAt,
      })),
    ],
    dropped,
  };
}

