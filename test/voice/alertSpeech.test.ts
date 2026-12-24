import { describe, it, expect } from 'vitest';
import { spokenRule } from '../../server/voice/alertSpeech.js';
import { ALERT_LEVELS, DEFAULT_ALERT_CONFIG } from '../../src/lib/attention.js';

describe('spokenRule (alert levels cascade to calls, Dec 24 2026)', () => {
  it('maps the default table: silent and quiet never, normal and loud at the next pause, urgent first', () => {
    const rules = Object.fromEntries(ALERT_LEVELS.map((l) => [l, spokenRule(l, DEFAULT_ALERT_CONFIG.levels[l])]));
    expect(rules).toEqual({ silent: 'never', quiet: 'never', normal: 'pause', loud: 'pause', urgent: 'first' });
  });

  it('follows the person\'s edited outputs, not the level name', () => {
    expect(spokenRule('quiet', { sound: 'normal' })).toBe('pause');
    expect(spokenRule('loud', { sound: 'none' })).toBe('never');
    expect(spokenRule('urgent', { sound: 'none' })).toBe('never');
  });
});
