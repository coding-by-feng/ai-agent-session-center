/** Local calendar days as YYYY-MM-DD (Dec 19 2026, plan D14: phone Days). */

/** YYYY-MM-DD of a local date. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The local day `delta` days from `day` (noon, so a daylight-saving change can't skip one). */
export function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + delta, 12));
}

