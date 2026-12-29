/**
 * "Change for festivals by itself" (off until the person turns it on): the style a date brings, or null.
 *
 * Halloween and Christmas have fixed dates. The four moon festivals come from the table below, which covers 2026 to
 * 2035; after that they simply do not come round until the table is extended. Ramadan and Eid follow the Umm al-Qura
 * calendar, so a country that goes by its own moon sighting can be a day off.
 */
import { DEFAULT_OFFICE_STYLE, isOfficeStyleId, type OfficeStyleId } from './styles';

export const FESTIVAL_TABLE_YEARS: readonly [number, number] = [2026, 2035];

type Day = `${number}-${number}-${number}`;

/** First day of the lunar year. */
const LUNAR_NEW_YEAR: readonly Day[] = ['2026-2-17', '2027-2-6', '2028-1-26', '2029-2-13', '2030-2-3', '2031-1-23', '2032-2-11', '2033-1-31', '2034-2-19', '2035-2-8'];
/** [first day of Ramadan, Eid al-Fitr]. */
const RAMADAN: ReadonlyArray<readonly [Day, Day]> = [
  ['2026-2-18', '2026-3-20'], ['2027-2-8', '2027-3-9'], ['2028-1-28', '2028-2-26'], ['2029-1-16', '2029-2-14'], ['2030-1-5', '2030-2-4'],
  ['2030-12-26', '2031-1-24'], ['2031-12-16', '2032-1-14'], ['2032-12-4', '2033-1-3'], ['2033-11-23', '2033-12-23'], ['2034-11-12', '2034-12-12'], ['2035-11-1', '2035-12-1'],
];
const DIWALI: readonly Day[] = ['2026-11-8', '2027-10-29', '2028-10-17', '2029-11-5', '2030-10-26', '2031-11-14', '2032-11-2', '2033-10-22', '2034-11-10', '2035-10-30'];
const MID_AUTUMN: readonly Day[] = ['2026-9-25', '2027-9-15', '2028-10-3', '2029-9-22', '2030-9-12', '2031-10-1', '2032-9-19', '2033-9-8', '2034-9-27', '2035-9-16'];

/** A calendar day as a plain number, so a clock change or a time zone never shifts a window. */
const dayNumber = (y: number, m: number, d: number): number => Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
const parse = (day: Day): number => {
  const [y, m, d] = day.split('-').map(Number);
  return dayNumber(y, m, d);
};
interface Window { style: OfficeStyleId; from: number; to: number }
const around = (style: OfficeStyleId, days: readonly Day[], before: number, after: number): Window[] =>
  days.map((day) => ({ style, from: parse(day) - before, to: parse(day) + after }));

/** Where two overlap the shorter festival is listed first and wins; Ramadan is a month long, so it comes last. */
const MOON_WINDOWS: readonly Window[] = [
  ...around('lunar', LUNAR_NEW_YEAR, 1, 6),
  ...around('diwali', DIWALI, 2, 2),
  ...around('midautumn', MID_AUTUMN, 3, 1),
];
const RAMADAN_WINDOWS: readonly Window[] = RAMADAN.map(([start, eid]) => ({ style: 'eid', from: parse(start), to: parse(eid) + 2 }));

export function festivalStyleOn(date: Date): OfficeStyleId | null {
  const month = date.getMonth() + 1;
  const d = date.getDate();
  const today = dayNumber(date.getFullYear(), month, d);
  const hit = (w: Window) => today >= w.from && today <= w.to;
  const moon = MOON_WINDOWS.find(hit);
  if (moon) return moon.style;
  if (month === 10 && d >= 25) return 'halloween';
  if (month === 12 && d >= 15 && d <= 26) return 'christmas';
  return RAMADAN_WINDOWS.find(hit)?.style ?? null;
}

/** The style to draw: the festival's while its days last and the switch is on, otherwise the chosen one. */
export function resolveOfficeStyle(chosen: unknown, festivals: boolean, now: Date): OfficeStyleId {
  const base = isOfficeStyleId(chosen) ? chosen : DEFAULT_OFFICE_STYLE;
  return (festivals && festivalStyleOn(now)) || base;
}
