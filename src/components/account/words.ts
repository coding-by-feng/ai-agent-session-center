/** The User Center's times and dates, in the person's language. */
import { plainError } from '@/lib/requestJson';
import type { Translate } from '@/lib/i18n';
import { useLanguageStore } from '@/stores/languageStore';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function ago(t: Translate, at: number, now: number): string {
  const passed = Math.max(0, now - at);
  if (passed < MINUTE) return t('uc.time.now');
  if (passed < HOUR) return t('uc.time.minutes', { count: Math.floor(passed / MINUTE) });
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (passed < DAY && at >= midnight) return t('uc.time.hours', { count: Math.floor(passed / HOUR) });
  const days = Math.ceil((midnight - at) / DAY);
  if (days <= 1) return passed < 6 * HOUR ? t('uc.time.hours', { count: Math.floor(passed / HOUR) }) : t('uc.time.yesterday');
  return days <= 14 ? t('uc.time.days', { count: days }) : dayOf(at, now);
}

/** "12 Dec", with the year when it isn't this one. */
export function dayOf(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString(useLanguageStore.getState().language, { day: 'numeric', month: 'short', year });
}

export function reason(err: unknown): string {
  return plainError(err instanceof Error ? err.message : String(err));
}
