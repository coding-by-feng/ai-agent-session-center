import { useEffect, useState } from 'react';
import { resolveOfficeStyle } from '@/lib/office/festivals';
import type { OfficeStyleId } from '@/lib/office/styles';
import { useSettingsStore } from '@/stores/settingsStore';

const CHECK_MS = 10 * 60_000;

/** The style to draw now: the chosen one, or the festival's while the switch is on. Looks at the date now and then, so a
 *  dashboard left open changes on the day. */
export function useOfficeStyle(): OfficeStyleId {
  const chosen = useSettingsStore((s) => s.officeStyle);
  const festivals = useSettingsStore((s) => s.officeFestivals);
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    if (!festivals) return undefined;
    const timer = setInterval(() => setToday(new Date()), CHECK_MS);
    return () => clearInterval(timer);
  }, [festivals]);
  return resolveOfficeStyle(chosen, festivals, today);
}
