/**
 * noteDrafts — a note being typed, by session, for the phone's Notes tab, which goes away on every tab change
 * (Dec 25 2026). A store rather than the editor's own state: a save or a photo that finishes after the tab was left
 * still lands in the text, and an editor opened meanwhile shows it. Until a reload; never stored.
 */
import { create } from 'zustand';

interface NoteDraftState {
  drafts: ReadonlyMap<string, string>;
  setDraft: (key: string, text: string) => void;
  /** The session was re-keyed (/clear, a resume): its draft follows, unless the new one has text already. */
  moveDraft: (oldKey: string, newKey: string) => void;
}

function withDraft(drafts: ReadonlyMap<string, string>, key: string, text: string): ReadonlyMap<string, string> {
  const next = new Map(drafts);
  if (text) next.set(key, text);
  else next.delete(key);
  return next;
}

export const useNoteDraftStore = create<NoteDraftState>((set) => ({
  drafts: new Map(),
  setDraft: (key, text) => set((s) => ({ drafts: withDraft(s.drafts, key, text) })),
  moveDraft: (oldKey, newKey) =>
    set((s) => {
      const text = s.drafts.get(oldKey);
      if (!text || oldKey === newKey) return s;
      const rest = withDraft(s.drafts, oldKey, '');
      return { drafts: rest.get(newKey) ? rest : withDraft(rest, newKey, text) };
    }),
}));
