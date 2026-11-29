/**
 * useSwitcherCollapse — which frames of the devices switcher are folded (Nov 29 2026), kept in localStorage so the
 * panel opens as it was left, like the session strip's frames. A broken or foreign value reads as "none folded".
 */
import { useCallback, useState } from 'react';

export const SWITCHER_COLLAPSE_KEY = 'aasc.devicesSwitcher.collapsed';

function read(): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(SWITCHER_COLLAPSE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

function write(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(SWITCHER_COLLAPSE_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage full or blocked: the fold still holds while the panel is open.
  }
}

export function useSwitcherCollapse(): { collapsed: ReadonlySet<string>; toggle: (id: string) => void } {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(read);
  const toggle = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      write(next);
      return next;
    });
  }, []);
  return { collapsed, toggle };
}
