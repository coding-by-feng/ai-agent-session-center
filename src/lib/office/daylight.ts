/**
 * Day or evening in the 3D office. `auto` follows the app's theme: a light theme is day, a dark one evening. The table
 * names every theme, so adding a theme without deciding this does not compile.
 */
import type { ThemeName } from '@/stores/settingsStore';

export const OFFICE_TIMES = ['auto', 'day', 'evening'] as const;
export type OfficeTime = (typeof OFFICE_TIMES)[number];
export type Daylight = 'day' | 'evening';

const THEME_DAYLIGHT: Readonly<Record<ThemeName, Daylight>> = {
  'command-center': 'evening',
  cyberpunk: 'evening',
  warm: 'day',
  dracula: 'evening',
  solarized: 'evening',
  nord: 'evening',
  monokai: 'evening',
  light: 'day',
  blonde: 'day',
  blueprint: 'evening',
  'aurora-glass': 'evening',
  cassette: 'day',
  'classic-mono': 'day',
  'windows-xp': 'day',
};

export function isOfficeTime(value: unknown): value is OfficeTime {
  return (OFFICE_TIMES as readonly unknown[]).includes(value);
}

export function resolveDaylight(time: unknown, theme: ThemeName): Daylight {
  return time === 'day' || time === 'evening' ? time : (THEME_DAYLIGHT[theme] ?? 'evening');
}
