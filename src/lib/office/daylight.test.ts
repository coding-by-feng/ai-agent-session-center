import { describe, expect, it } from 'vitest';
import { THEMES } from '@/stores/settingsStore';
import { isOfficeTime, resolveDaylight } from './daylight';

describe('resolveDaylight', () => {
  it('a fixed time wins over the theme', () => {
    expect(resolveDaylight('day', 'command-center')).toBe('day');
    expect(resolveDaylight('evening', 'light')).toBe('evening');
  });
  it('otherwise a light theme is day and a dark one evening', () => {
    expect(resolveDaylight('auto', 'light')).toBe('day');
    expect(resolveDaylight('auto', 'command-center')).toBe('evening');
    expect(resolveDaylight('something saved by a newer version', 'warm')).toBe('day');
  });
  it('knows every theme', () => {
    for (const { name } of THEMES) expect(['day', 'evening']).toContain(resolveDaylight('auto', name));
  });
  it('recognises its own values only', () => {
    expect(isOfficeTime('auto')).toBe(true);
    expect(isOfficeTime('noon')).toBe(false);
  });
});
