/**
 * phoneListViewStore — how this phone draws its Sessions list (Dec 25 2026), set in the list's View sheet: two-line
 * rows and quiet sessions as chips (both on from the start, both kept on this phone), and Arrange, which shows the
 * sessions' ≡ handles until Done and is never kept. Which rooms and projects are shown is uiStore's room and project
 * filter, as on the desktop.
 */
import { create } from 'zustand';

export const PHONE_LIST_VIEW_KEY = 'aasc.phoneListView';

interface SavedLook {
  twoLine: boolean;
  quietChips: boolean;
}

interface PhoneListViewState extends SavedLook {
  arranging: boolean;
  setTwoLine: (on: boolean) => void;
  setQuietChips: (on: boolean) => void;
  setArranging: (on: boolean) => void;
}

const DEFAULTS: SavedLook = { twoLine: true, quietChips: true };

function readLook(): SavedLook {
  try {
    const saved = JSON.parse(localStorage.getItem(PHONE_LIST_VIEW_KEY) ?? '{}') as Partial<Record<keyof SavedLook, unknown>> | null;
    return {
      twoLine: typeof saved?.twoLine === 'boolean' ? saved.twoLine : DEFAULTS.twoLine,
      quietChips: typeof saved?.quietChips === 'boolean' ? saved.quietChips : DEFAULTS.quietChips,
    };
  } catch {
    return DEFAULTS;
  }
}

function saveLook({ twoLine, quietChips }: SavedLook): void {
  try {
    localStorage.setItem(PHONE_LIST_VIEW_KEY, JSON.stringify({ twoLine, quietChips }));
  } catch {
    /* the look lasts until reload */
  }
}

export const usePhoneListViewStore = create<PhoneListViewState>((set, get) => ({
  ...readLook(),
  arranging: false,
  setTwoLine: (twoLine) => {
    set({ twoLine });
    saveLook(get());
  },
  setQuietChips: (quietChips) => {
    set({ quietChips });
    saveLook(get());
  },
  setArranging: (arranging) => set({ arranging }),
}));
