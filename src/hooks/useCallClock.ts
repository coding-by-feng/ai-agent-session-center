// useCallClock — the time now, ticking once a second while `on` (a live call's duration). Shared by the corner call
// panel and the CALL tab (Dec 3 2026).
import { useEffect, useState } from 'react';

export function useCallClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
