/**
 * composerDraftStore — what the phone's composer holds for each session before
 * it is sent (AASC-41 / AASC-42 / AASC-44).
 *
 * Others put text into a draft: the chat's "Pull back" on a queued prompt, a
 * diff line's "Comment" ("src/ui/icons.tsx:41 — "). The composer reads and edits
 * the same draft, so the text is waiting there when you get back to the chat.
 * Kept in localStorage on this phone (never credentials), so a draft survives a
 * reload or the app being closed; storage failures leave it in memory only.
 *
 * Phone-only (src/__tests__/phoneChunkBoundary.test.ts).
 */
import { create } from 'zustand';
import type { QueueImageAttachment } from '@/stores/queueStore';

const STORAGE_KEY = 'aasc.composerDrafts';

function load(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

function save(drafts: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    /* private mode or full: the draft lives in memory only */
  }
}

interface ComposerDraftState {
  drafts: Record<string, string>;
  setDraft: (sessionId: string, text: string) => void;
  /** Add `text` on a line of its own after what is there. */
  appendToDraft: (sessionId: string, text: string) => void;
  /** A session re-keyed (/clear, a resume): its draft follows the new id (after any draft already there). */
  moveDraft: (oldId: string, newId: string) => void;
  /**
   * A sheet another screen asked this session's composer to open (Oct 20 2026: Info →
   * Model opens the composer's model sheet, the one model sheet, so the change goes
   * out the way the composer sends it). The composer clears it when it opens it.
   */
  sheetRequest: ComposerSheetRequest | null;
  /**
   * Images for a session's composer to attach (Dec 3 2026: the desktop Formatted view takes the
   * images AASC typed into Claude's input box along with its text). The composer takes them and clears it.
   */
  imagesRequest: { sessionId: string; images: QueueImageAttachment[] } | null;
  offerImages: (sessionId: string, images: QueueImageAttachment[]) => void;
  clearImagesRequest: () => void;
  requestSheet: (sessionId: string, sheet: ComposerSheetRequest['sheet']) => void;
  clearSheetRequest: () => void;
}

export interface ComposerSheetRequest {
  sessionId: string;
  sheet: 'model';
}

/** `text` after `draft`, on a new line unless the draft is empty or already ends one. */
export function appendedDraft(draft: string, text: string): string {
  if (!draft) return text;
  return draft.endsWith('\n') ? `${draft}${text}` : `${draft}\n${text}`;
}

function withDraft(drafts: Record<string, string>, sessionId: string, text: string): Record<string, string> {
  if (text) return { ...drafts, [sessionId]: text };
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== sessionId));
}

export const useComposerDraftStore = create<ComposerDraftState>((set) => ({
  drafts: load(),
  setDraft: (sessionId, text) =>
    set((s) => {
      if ((s.drafts[sessionId] ?? '') === text) return s;
      const drafts = withDraft(s.drafts, sessionId, text);
      save(drafts);
      return { drafts };
    }),
  appendToDraft: (sessionId, text) =>
    set((s) => {
      if (!text.trim()) return s;
      const drafts = withDraft(s.drafts, sessionId, appendedDraft(s.drafts[sessionId] ?? '', text));
      save(drafts);
      return { drafts };
    }),
  moveDraft: (oldId, newId) =>
    set((s) => {
      const moving = s.drafts[oldId];
      if (!moving || oldId === newId) return s;
      const drafts = withDraft(withDraft(s.drafts, oldId, ''), newId, appendedDraft(s.drafts[newId] ?? '', moving));
      save(drafts);
      return { drafts };
    }),
  sheetRequest: null,
  imagesRequest: null,
  offerImages: (sessionId, images) =>
    set((s) => {
      if (images.length === 0) return s;
      const earlier = s.imagesRequest?.sessionId === sessionId ? s.imagesRequest.images : [];
      return { imagesRequest: { sessionId, images: [...earlier, ...images] } };
    }),
  clearImagesRequest: () => set({ imagesRequest: null }),
  requestSheet: (sessionId, sheet) => set({ sheetRequest: { sessionId, sheet } }),
  clearSheetRequest: () => set({ sheetRequest: null }),
}));
