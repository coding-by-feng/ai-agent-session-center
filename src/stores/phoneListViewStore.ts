/**
 * phoneListViewStore — how this phone draws its Sessions list, set in the list's View sheet: Card or List (Dec 27 2026,
 * the desktop rail's two looks; it replaced the "Two-line rows" and "Quiet sessions as chips" switches of Dec 25), and
 * Arrange, which shows the sessions' ≡ handles until Done and is never kept. The look is this phone's own, apart from
 * the Mac's. Which rooms and projects are shown is uiStore's room and project filter, as on the desktop.
 */
import { create } from 'zustand';

export const PHONE_LIST_VIEW_KEY = 'aasc.phoneListView';

/** `card`: a box each, with what the session is doing. `list`: one line each. */
export type PhoneListLook = 'card' | 'list';

interface PhoneListViewState {
  look: PhoneListLook;
  arranging: boolean;
  setLook: (look: PhoneListLook) => void;
  setArranging: (on: boolean) => void;
}

/** Card unless List was chosen: what the older switches saved reads as Card too, the closest to those rows. */
function readLook(): PhoneListLook {
  try {
    const saved = JSON.parse(localStorage.getItem(PHONE_LIST_VIEW_KEY) ?? '{}') as { look?: unknown } | null;
    return saved?.look === 'list' ? 'list' : 'card';
  } catch {
    return 'card';
  }
}

export const usePhoneListViewStore = create<PhoneListViewState>((set) => ({
  look: readLook(),
  arranging: false,
  setLook: (look) => {
    set({ look });
    try {
      localStorage.setItem(PHONE_LIST_VIEW_KEY, JSON.stringify({ look }));
    } catch {
      /* the look lasts until reload */
    }
  },
  setArranging: (arranging) => set({ arranging }),
}));
