/**
 * @module firstRunGuide
 * The "Getting started" card on the LIVE board (Dec 2026): five steps through
 * the main features — start a session, open it, queue a prompt, make a room,
 * find the other tabs. Each step ticks itself off when the user actually does
 * it (stores/firstRunGuideStore.ts tracks that), and each has a Show me that
 * rings the real control, marked `data-guide="<target>"` (lib/guideHighlight.ts).
 *
 * Only a device that has never used AASC gets it: one that already retired the
 * LIVE tip, or has rooms, is an existing install and is left alone. The choice
 * is saved the first time it is made, so it never flips later. Closed for good
 * by its ✕ or when all five are done; the `?` panel can bring it back.
 *
 * It waits for the board: with no session the empty card (+ NEW · DIRS) is
 * already step 1, so the guide arrives with Start ticked. Import-free.
 */

export const GUIDE_STORAGE_KEY = 'first-run-guide';
const RECORD_VERSION = 1;

export const GUIDE_STEP_IDS = ['skills', 'start', 'open', 'queue', 'room', 'tabs'] as const;
export type GuideStepId = (typeof GUIDE_STEP_IDS)[number];

/**
 * The steps every guide has. `skills` (Dec 8 2026) is a sixth, shown only in the Full edition and only once AASC
 * ships a skill suite (lib/skillSuites.ts): `guideSteps(lite, { skills })`, `isGuideComplete(done, ids)`.
 */
export const BASE_GUIDE_STEP_IDS: readonly GuideStepId[] = ['start', 'open', 'queue', 'room', 'tabs'];

/** The step ids a guide shows. */
export function activeGuideStepIds(skills: boolean): readonly GuideStepId[] {
  return skills ? ['skills', ...BASE_GUIDE_STEP_IDS] : BASE_GUIDE_STEP_IDS;
}

/** The `data-guide` value Show me looks for; `skills` opens the Skill suites dialog instead of ringing a control. */
export type GuideTarget = 'new' | 'card' | 'queue' | 'rooms' | 'tab' | 'skills';

export interface GuideStep {
  id: GuideStepId;
  /** The chip's word. */
  chip: string;
  /** The line's bold start. */
  lead: string;
  /** The rest of the one line. */
  text: string;
  target: GuideTarget;
}

/** The five steps. Lite says only what Lite has: HISTORY is its one other tab, and a terminal session has no CONVERSATION tab there. */
export function guideSteps(lite: boolean, opts: { skills?: boolean } = {}): readonly GuideStep[] {
  const skills: GuideStep[] = opts.skills
    ? [{
        id: 'skills',
        chip: 'Skills',
        lead: 'Skills for your work',
        text: 'add a set of skills by industry. An agent installs them while you watch.',
        target: 'skills',
      }]
    : [];
  // Dec 23 2026: Skills first, so a new install is offered skills for its work before anything else.
  return [
    ...skills,
    {
      id: 'start',
      chip: 'Start',
      lead: 'Start a session',
      text: '+ New starts one in any folder. A claude run in any terminal shows up here too.',
      target: 'new',
    },
    {
      id: 'open',
      chip: 'Open',
      lead: 'Open a session',
      text: lite ? 'click its card to work in its terminal.' : 'click its card to see its terminal and conversation.',
      target: 'card',
    },
    {
      id: 'queue',
      chip: 'Queue',
      lead: 'Queue prompts',
      text: 'line up your next prompts under its terminal. Each one sends when the session is free.',
      target: 'queue',
    },
    {
      id: 'room',
      chip: 'Room',
      lead: 'Rooms',
      text: 'group related sessions, so each project keeps its work together.',
      target: 'rooms',
    },
    {
      id: 'tabs',
      chip: 'Tabs',
      lead: lite ? 'History' : 'Tabs',
      text: lite
        ? 'the HISTORY tab above reopens a past session.'
        : 'the tabs above hold your history, prompts, queues, tasks and agent resources.',
      target: 'tab',
    },
  ];
}

export interface GuideRecord {
  closed: boolean;
  done: GuideStepId[];
}

const isStepId = (v: unknown): v is GuideStepId =>
  typeof v === 'string' && (GUIDE_STEP_IDS as readonly string[]).includes(v);

/**
 * The saved record, or the first decision when there is none: a fresh guide
 * for a device that has never used AASC, a closed one for an existing install.
 * `isNew` asks the caller to save it at once. An unreadable record reads as
 * closed: a broken guide must never nag.
 */
export function readGuideRecord(raw: string | null, usedBefore: boolean): { record: GuideRecord; isNew: boolean } {
  if (raw === null) return { record: { closed: usedBefore, done: [] }, isNew: true };
  const closedRecord = { record: { closed: true, done: [] }, isNew: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return closedRecord;
  }
  if (typeof parsed !== 'object' || parsed === null) return closedRecord;
  const { v, closed, done } = parsed as { v?: unknown; closed?: unknown; done?: unknown };
  if (v !== RECORD_VERSION || typeof closed !== 'boolean') return closedRecord;
  const steps = Array.isArray(done) ? [...new Set(done.filter(isStepId))] : [];
  return { record: { closed, done: steps }, isNew: false };
}

export function writeGuideRecord(record: GuideRecord): string {
  return JSON.stringify({ v: RECORD_VERSION, closed: record.closed, done: record.done });
}

/** The first step not done yet, in the guide's order; null once all are done. */
export function nextGuideStep(steps: readonly GuideStep[], done: ReadonlySet<GuideStepId>): GuideStep | null {
  return steps.find((s) => !done.has(s.id)) ?? null;
}

/** Every step the guide shows is done (`ids`: the shown ones; a hidden Skills step never holds it open). */
export function isGuideComplete(done: ReadonlySet<GuideStepId>, ids: readonly GuideStepId[] = BASE_GUIDE_STEP_IDS): boolean {
  return ids.every((id) => done.has(id));
}

export interface GuideVisibilityInputs {
  closed: boolean;
  /** A session panel covers the page (selected and not minimized). */
  panelOpen: boolean;
  /** The phone app, which has its own screens. */
  nativeApp: boolean;
}

/** Shown on the LIVE board (the caller renders it only there) until closed, while no panel covers it. */
export function shouldShowGuide(i: GuideVisibilityInputs): boolean {
  return !i.closed && !i.panelOpen && !i.nativeApp;
}

/** Show me rings every match for these targets (all the top tabs), only the first for the rest (one card). */
export function ringsEveryTarget(target: GuideTarget): boolean {
  return target === 'tab';
}
