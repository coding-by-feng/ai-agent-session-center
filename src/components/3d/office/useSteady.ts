import { useMemo } from 'react';

/** The same object back for as long as it holds the same things. */
export function useSteady<T>(value: T): T {
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the value
  return useMemo(() => value, [key]);
}
