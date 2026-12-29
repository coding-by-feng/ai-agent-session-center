import { describe, expect, it } from 'vitest';
import {
  ALERT_LEVELS,
  DEFAULT_ALERT_CONFIG,
  alertLevelSummary,
  describeAlertLevel,
  isAlertLevel,
  legacyFlags,
  levelAfterAlert,
  levelAfterMute,
  ownAlertLevel,
  parseAlertConfig,
  readAlertConfigBody,
  resolveAlertLevel,
  roomAlertLevelOf,
} from './attention';

describe('the five levels', () => {
  it('run from Silent to Urgent', () => {
    expect(ALERT_LEVELS).toEqual(['silent', 'quiet', 'normal', 'loud', 'urgent']);
  });

  it('default to Mute, Alert and a Normal that notifies every moment (Dec 18 2026), with Urgent repeating every 5 min', () => {
    const { levels, defaultLevel } = DEFAULT_ALERT_CONFIG;
    expect(defaultLevel).toBe('normal');
    expect(levels.silent).toEqual({ sound: 'none', notify: 'none', push: false, card: 'off', glow: false, hint: false, repeatMin: 0 });
    expect(levels.quiet).toEqual({ sound: 'none', notify: 'none', push: false, card: 'off', glow: false, hint: true, repeatMin: 0 });
    expect(levels.normal).toEqual({ sound: 'normal', notify: 'all', push: true, card: 'shake', glow: true, hint: true, repeatMin: 0 });
    expect(levels.loud).toEqual({ sound: 'loud', notify: 'all', push: true, card: 'robot', glow: true, hint: true, repeatMin: 0 });
    expect(levels.urgent).toEqual({ sound: 'loud', notify: 'all', push: true, card: 'robot', glow: true, hint: true, repeatMin: 5 });
  });

  it('knows a level when it sees one', () => {
    expect(isAlertLevel('loud')).toBe(true);
    expect(isAlertLevel('LOUD')).toBe(false);
    expect(isAlertLevel(undefined)).toBe(false);
    expect(isAlertLevel(3)).toBe(false);
  });
});

describe('a session’s level', () => {
  it('is its own level first', () => {
    expect(ownAlertLevel({ alertLevel: 'quiet' })).toBe('quiet');
    expect(resolveAlertLevel({ alertLevel: 'quiet' }, 'loud', 'normal')).toBe('quiet');
  });

  it('reads the two older switches when it has no level (an older client or snapshot): Alert wins over Mute', () => {
    expect(ownAlertLevel({ muted: true })).toBe('silent');
    expect(ownAlertLevel({ alerted: true })).toBe('loud');
    expect(ownAlertLevel({ alerted: true, muted: true })).toBe('loud');
    expect(ownAlertLevel({ alerted: false, muted: false })).toBeUndefined();
  });

  it('then follows its room, then the default', () => {
    expect(resolveAlertLevel({}, 'loud', 'normal')).toBe('loud');
    expect(resolveAlertLevel({}, undefined, 'quiet')).toBe('quiet');
    expect(resolveAlertLevel({ muted: false }, null, 'normal')).toBe('normal');
  });

  it('ignores a level it does not know, wherever it comes from', () => {
    expect(resolveAlertLevel({ alertLevel: 'deafening' as never }, 'bogus' as never, 'normal')).toBe('normal');
  });

  it('says where the level came from, for the picker', () => {
    expect(describeAlertLevel({ alertLevel: 'loud' }, 'quiet', 'normal')).toEqual({ level: 'loud', source: 'session' });
    expect(describeAlertLevel({}, 'quiet', 'normal')).toEqual({ level: 'quiet', source: 'room' });
    expect(describeAlertLevel({}, undefined, 'normal')).toEqual({ level: 'normal', source: 'default' });
  });

  it('finds the room level of the room that holds the session', () => {
    const rooms = [
      { sessionIds: ['a'], alertLevel: 'urgent' as const },
      { sessionIds: ['b'] },
    ];
    expect(roomAlertLevelOf('a', rooms)).toBe('urgent');
    expect(roomAlertLevelOf('b', rooms)).toBeUndefined();
    expect(roomAlertLevelOf('c', rooms)).toBeUndefined();
  });
});

describe('the older Mute and Alert switches', () => {
  it('mirror a level: Silent is muted, Loud and Urgent are alerted', () => {
    expect(legacyFlags('silent')).toEqual({ muted: true, alerted: false });
    expect(legacyFlags('quiet')).toEqual({ muted: false, alerted: false });
    expect(legacyFlags('normal')).toEqual({ muted: false, alerted: false });
    expect(legacyFlags('loud')).toEqual({ muted: false, alerted: true });
    expect(legacyFlags('urgent')).toEqual({ muted: false, alerted: true });
    expect(legacyFlags(null)).toEqual({ muted: false, alerted: false });
  });

  it('map Mute onto a level: on is Silent; off lets the session follow its room, unless that is Silent too', () => {
    expect(levelAfterMute('normal', 'normal', true)).toBe('silent');
    expect(levelAfterMute(undefined, 'normal', true)).toBe('silent');
    expect(levelAfterMute('silent', 'normal', false)).toBeNull();
    expect(levelAfterMute('silent', 'silent', false)).toBe('normal');
    expect(levelAfterMute(undefined, 'silent', false)).toBe('normal');
    expect(levelAfterMute('loud', 'normal', false)).toBeUndefined();
  });

  it('map Alert onto a level: on is Loud (Urgent stays Urgent); off lets the session follow its room, unless that is loud too', () => {
    expect(levelAfterAlert('normal', 'normal', true)).toBe('loud');
    expect(levelAfterAlert('urgent', 'normal', true)).toBeUndefined();
    expect(levelAfterAlert('loud', 'normal', false)).toBeNull();
    expect(levelAfterAlert('urgent', 'quiet', false)).toBeNull();
    expect(levelAfterAlert('loud', 'loud', false)).toBe('normal');
    expect(levelAfterAlert(undefined, 'urgent', false)).toBe('normal');
    expect(levelAfterAlert('silent', 'normal', false)).toBeUndefined();
  });
});

describe('the level table', () => {
  it('fills anything missing or wrong in a saved table from the defaults', () => {
    const cfg = parseAlertConfig({
      defaultLevel: 'quiet',
      levels: { loud: { sound: 'normal', repeatMin: 'often' }, urgent: 'nope' },
    });
    expect(cfg.defaultLevel).toBe('quiet');
    expect(cfg.levels.loud).toEqual({ ...DEFAULT_ALERT_CONFIG.levels.loud, sound: 'normal' });
    expect(cfg.levels.urgent).toEqual(DEFAULT_ALERT_CONFIG.levels.urgent);
    expect(parseAlertConfig(null)).toEqual(DEFAULT_ALERT_CONFIG);
    expect(parseAlertConfig({ defaultLevel: 'deafening' }).defaultLevel).toBe('normal');
  });

  it('keeps Silent silent whatever was saved for it', () => {
    const cfg = parseAlertConfig({ levels: { silent: { sound: 'loud', notify: 'all', push: true, glow: true, hint: true, repeatMin: 5 } } });
    expect(cfg.levels.silent).toEqual(DEFAULT_ALERT_CONFIG.levels.silent);
  });

  it('takes a whole table from a request, or nothing', () => {
    const good = { ...DEFAULT_ALERT_CONFIG, levels: { ...DEFAULT_ALERT_CONFIG.levels, normal: { ...DEFAULT_ALERT_CONFIG.levels.normal, repeatMin: 10 } } };
    expect(readAlertConfigBody(good)?.levels.normal.repeatMin).toBe(10);
    expect(readAlertConfigBody({ ...good, defaultLevel: 'deafening' })).toBeNull();
    expect(readAlertConfigBody({ ...good, levels: { ...good.levels, loud: { ...good.levels.loud, repeatMin: 61 } } })).toBeNull();
    expect(readAlertConfigBody({ ...good, levels: { ...good.levels, quiet: undefined } })).toBeNull();
    expect(readAlertConfigBody('table')).toBeNull();
  });

  it('a request cannot make Silent make a sound', () => {
    const body = { ...DEFAULT_ALERT_CONFIG, levels: { ...DEFAULT_ALERT_CONFIG.levels, silent: { ...DEFAULT_ALERT_CONFIG.levels.loud } } };
    expect(readAlertConfigBody(body)?.levels.silent).toEqual(DEFAULT_ALERT_CONFIG.levels.silent);
  });

  it('reads a table from before card effects: the new default, unless its glow had been switched', () => {
    const before = (level: 'normal' | 'loud' | 'urgent', over = {}) =>
      Object.fromEntries(Object.entries({ ...DEFAULT_ALERT_CONFIG.levels[level], ...over }).filter(([key]) => key !== 'card'));
    const oldNormal = before('normal', { glow: false });
    const oldLoud = before('loud', { glow: true });
    const never = parseAlertConfig({ levels: { normal: oldNormal, loud: oldLoud } }).levels;
    expect([never.normal.card, never.loud.card, never.urgent.card]).toEqual(['shake', 'robot', 'robot']);
    const switched = parseAlertConfig({ levels: { normal: { ...oldNormal, glow: true }, loud: { ...oldLoud, glow: false } } }).levels;
    expect([switched.normal.card, switched.loud.card]).toEqual(['shake', 'off']);
    const bare = before('urgent');
    expect(readAlertConfigBody({ ...DEFAULT_ALERT_CONFIG, levels: { ...DEFAULT_ALERT_CONFIG.levels, urgent: bare } })?.levels.urgent.card).toBe('robot');
  });

  it('a page from before card effects keeps the effect chosen since, while its glow says the same', () => {
    const levels = DEFAULT_ALERT_CONFIG.levels;
    const chosen = {
      ...DEFAULT_ALERT_CONFIG,
      levels: { ...levels, normal: { ...levels.normal, card: 'off' as const, glow: false }, loud: { ...levels.loud, card: 'shake' as const, glow: true } },
    };
    const old: unknown = JSON.parse(JSON.stringify(chosen, (key, value: unknown) => (key === 'card' ? undefined : value)));
    const saved = readAlertConfigBody(old, chosen)?.levels;
    expect([saved?.normal.card, saved?.loud.card]).toEqual(['off', 'shake']);
  });

  it('writes glow in step with the card effect, for builds that only know glow', () => {
    const body = { ...DEFAULT_ALERT_CONFIG, levels: { ...DEFAULT_ALERT_CONFIG.levels, loud: { ...DEFAULT_ALERT_CONFIG.levels.loud, card: 'off', glow: true } } };
    expect(readAlertConfigBody(body)?.levels.loud).toMatchObject({ card: 'off', glow: false });
    expect(parseAlertConfig({ levels: { quiet: { card: 'robot' } } }).levels.quiet).toMatchObject({ card: 'robot', glow: true });
  });

  it('sums a level up in a few words, for the picker', () => {
    const { levels } = DEFAULT_ALERT_CONFIG;
    expect(alertLevelSummary(levels.silent)).toBe('No sound, notification or push');
    expect(alertLevelSummary(levels.quiet)).toBe('No sound, notification or push');
    expect(alertLevelSummary(levels.normal)).toBe('Sounds · notification · phone push · card shakes');
    expect(alertLevelSummary({ ...levels.normal, notify: 'proceed' })).toBe('Sounds · notification for proceed asks · phone push · card shakes');
    expect(alertLevelSummary(levels.loud)).toBe('Loud sound · notification · phone push · card shakes, robot jumps out');
    expect(alertLevelSummary(levels.urgent)).toBe('Loud sound · notification · phone push · card shakes, robot jumps out · again every 5 min');
  });
});

describe('roomAlertLevelOf: sub-rooms (Dec 14 2026)', () => {
  it('a sub-room with no level follows its parent; its own level wins', async () => {
    const { roomAlertLevelOf } = await import('./attention');
    const rooms = [
      { id: 'p', sessionIds: ['a'], alertLevel: 'loud' as const },
      { id: 'c', sessionIds: ['b'], parentId: 'p' },
      { id: 'd', sessionIds: ['c'], parentId: 'p', alertLevel: 'quiet' as const },
      { id: 'o', sessionIds: ['d'] },
    ];
    expect(roomAlertLevelOf('b', rooms)).toBe('loud');
    expect(roomAlertLevelOf('c', rooms)).toBe('quiet');
    expect(roomAlertLevelOf('d', rooms)).toBeUndefined();
    expect(roomAlertLevelOf('x', rooms)).toBeUndefined();
  });
});
