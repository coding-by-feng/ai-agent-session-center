import { useEffect, useState } from 'react';

/** The time, read again every `everyMs`: fresh when the component mounts, and no `Date.now()` in a render. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
