// firstRunGuide.test.ts — the "Getting started" card on the LIVE board: its
// steps (Full and Lite), who gets it, how its record is read back, and which
// step it shows next.
import { describe, it, expect } from 'vitest';
import {
  BASE_GUIDE_STEP_IDS,
  GUIDE_STEP_IDS,
  activeGuideStepIds,
  GUIDE_STORAGE_KEY,
  guideSteps,
  isGuideComplete,
  nextGuideStep,
  readGuideRecord,
  ringsEveryTarget,
  shouldShowGuide,
  writeGuideRecord,
  type GuideStepId,
} from './firstRunGuide';

describe('guideSteps', () => {
  it('walks the main features in order: start, open, queue, rooms, the other tabs', () => {
    expect(guideSteps(false).map((s) => s.id)).toEqual(['start', 'open', 'queue', 'room', 'tabs']);
    expect(BASE_GUIDE_STEP_IDS).toEqual(['start', 'open', 'queue', 'room', 'tabs']);
    expect(GUIDE_STEP_IDS).toEqual(['skills', ...BASE_GUIDE_STEP_IDS]);
  });

  it('points each step at a real control', () => {
    expect(guideSteps(false).map((s) => s.target)).toEqual(['new', 'card', 'queue', 'rooms', 'tab']);
  });

  it('gives each step a short chip and one line of text', () => {
    for (const step of guideSteps(false)) {
      expect(step.chip.length).toBeLessThanOrEqual(6);
      expect(step.lead.length).toBeGreaterThan(0);
      expect(step.text.length).toBeLessThanOrEqual(110);
      expect(step.text).not.toMatch(/\n/);
    }
  });

  it('Lite has the same five steps, but names only what Lite has', () => {
    const lite = guideSteps(true);
    expect(lite.map((s) => s.id)).toEqual(['start', 'open', 'queue', 'room', 'tabs']);
    const tabs = lite.find((s) => s.id === 'tabs')!;
    expect(tabs.text).toMatch(/HISTORY/);
    for (const name of ['PROMPTS', 'AGENDA', 'REVIEW', 'RESOURCES', 'QUEUE tab']) expect(tabs.text).not.toContain(name);
    // Lite's session panel has no CONVERSATION tab for a terminal session.
    expect(lite.find((s) => s.id === 'open')!.text).not.toMatch(/conversation/i);
  });
});

describe('readGuideRecord', () => {
  it('gives a device that has never used AASC a fresh guide, to be saved at once', () => {
    expect(readGuideRecord(null, false)).toEqual({ record: { closed: false, done: [] }, isNew: true });
  });

  it('gives a device that has used AASC before none, also saved, so the choice never flips later', () => {
    expect(readGuideRecord(null, true)).toEqual({ record: { closed: true, done: [] }, isNew: true });
  });

  it('reads a saved record back, whatever the device has done since', () => {
    const raw = writeGuideRecord({ closed: false, done: ['start', 'room'] });
    expect(readGuideRecord(raw, true)).toEqual({ record: { closed: false, done: ['start', 'room'] }, isNew: false });
  });

  it('drops step names it does not know and repeats', () => {
    const raw = JSON.stringify({ v: 1, closed: false, done: ['start', 'bogus', 'start', 7] });
    expect(readGuideRecord(raw, false).record.done).toEqual(['start']);
  });

  it.each([
    ['not JSON', '{oops'],
    ['not an object', '"x"'],
    ['the wrong version', JSON.stringify({ v: 2, closed: false, done: [] })],
    ['no closed flag', JSON.stringify({ v: 1, done: [] })],
  ])('treats an unreadable record (%s) as closed: it never nags', (_why, raw) => {
    expect(readGuideRecord(raw, false)).toEqual({ record: { closed: true, done: [] }, isNew: false });
  });

  it('keeps its record under one key', () => {
    expect(GUIDE_STORAGE_KEY).toBe('first-run-guide');
  });
});

describe('nextGuideStep / isGuideComplete', () => {
  const steps = guideSteps(false);
  const done = (...ids: GuideStepId[]) => new Set<GuideStepId>(ids);

  it('shows the first step not done yet, in any order the user did them', () => {
    expect(nextGuideStep(steps, done())?.id).toBe('start');
    expect(nextGuideStep(steps, done('start'))?.id).toBe('open');
    expect(nextGuideStep(steps, done('start', 'open', 'room'))?.id).toBe('queue');
    expect(nextGuideStep(steps, done('start', 'open', 'queue', 'room'))?.id).toBe('tabs');
  });

  it('is complete only when all five are done', () => {
    expect(isGuideComplete(done('start', 'open', 'queue', 'room'))).toBe(false);
    expect(nextGuideStep(steps, done(...GUIDE_STEP_IDS))).toBeNull();
    expect(isGuideComplete(done(...GUIDE_STEP_IDS))).toBe(true);
  });
});

describe('shouldShowGuide', () => {
  it('shows until closed, while no session panel covers the board', () => {
    expect(shouldShowGuide({ closed: false, panelOpen: false, nativeApp: false })).toBe(true);
    expect(shouldShowGuide({ closed: true, panelOpen: false, nativeApp: false })).toBe(false);
    expect(shouldShowGuide({ closed: false, panelOpen: true, nativeApp: false })).toBe(false);
  });

  it('never shows in the phone app, which has its own screens', () => {
    expect(shouldShowGuide({ closed: false, panelOpen: false, nativeApp: true })).toBe(false);
  });
});

describe('ringsEveryTarget', () => {
  it('rings every top tab, but only the first card', () => {
    expect(ringsEveryTarget('tab')).toBe(true);
    expect(ringsEveryTarget('card')).toBe(false);
  });
});

// Dec 8 2026: a sixth step, Skills, once AASC ships a skill suite (lib/skillSuites.ts).
describe('the Skills step', () => {
  const done = (...ids: Parameters<typeof isGuideComplete>[0] extends ReadonlySet<infer T> ? T[] : never) => new Set(ids);
  // Dec 23 2026: first, so a new install is offered skills for its work before anything else.
  it('is shown only when asked for, first, and opens the suites', () => {
    expect(guideSteps(false).some((s) => s.id === 'skills')).toBe(false);
    const steps = guideSteps(false, { skills: true });
    expect(steps[0]).toMatchObject({ id: 'skills', chip: 'Skills', target: 'skills', lead: 'Skills for your work' });
    expect(steps[0].text).toMatch(/by industry/);
    expect(activeGuideStepIds(true)).toEqual(['skills', ...BASE_GUIDE_STEP_IDS]);
  });

  it('a hidden Skills step never holds the guide open; a shown one must be done', () => {
    const five = done('start', 'open', 'queue', 'room', 'tabs');
    expect(isGuideComplete(five)).toBe(true);
    expect(isGuideComplete(five, activeGuideStepIds(false))).toBe(true);
    expect(isGuideComplete(five, activeGuideStepIds(true))).toBe(false);
    expect(isGuideComplete(new Set([...five, 'skills' as const]), activeGuideStepIds(true))).toBe(true);
  });
});

