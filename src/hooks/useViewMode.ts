/**
 * useViewMode — a list's List / Card choice, remembered per surface in localStorage (Dec 10 2026).
 * Projects and the Prompt Queue keep theirs in uiStore and Agenda in agendaViewStore (older, shared by
 * several components); every newer surface uses this. Unknown or unreadable storage: the surface default.
 */
import { useCallback, useState } from 'react';
import type { ViewMode } from '@/components/ui/ViewModeSwitch';

export type ViewModeSurface = 'prompts' | 'history';

export const VIEW_MODE_KEY = (surface: ViewModeSurface): string => `view-mode:${surface}`;

function load(surface: ViewModeSurface, fallback: ViewMode): ViewMode {
  try {
    const saved = localStorage.getItem(VIEW_MODE_KEY(surface));
    return saved === 'list' || saved === 'card' ? saved : fallback;
  } catch {
    return fallback;
  }
}

export function useViewMode(surface: ViewModeSurface, fallback: ViewMode): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setMode] = useState<ViewMode>(() => load(surface, fallback));
  const set = useCallback((next: ViewMode) => {
    setMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY(surface), next);
    } catch {
      // Not saved: the choice lasts this visit only.
    }
  }, [surface]);
  return [mode, set];
}
