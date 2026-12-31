// cardEffect.test.ts — what a session's card does when it needs you or finishes (Dec 29 2026).
import { describe, expect, it } from 'vitest';
import { DEFAULT_ALERT_CONFIG } from './attention';
import { cardEffectOf, cardToneOf, flashOf, keepStopped, mergeRobot, robotSpot, stillStopped, ROBOT_HEIGHT, ROBOT_SHOW_MS, ROBOT_WIDTH, toneOfMoment } from './cardEffect';

const { levels } = DEFAULT_ALERT_CONFIG;

describe('cardEffectOf', () => {
  it('is the level’s: none for Silent and Quiet, a shake for Normal, the robot for Loud and Urgent', () => {
    expect(Object.values(levels).map((l) => cardEffectOf({}, l, true, false))).toEqual(['off', 'off', 'shake', 'robot', 'robot']);
  });

  it('is off when this device’s switch or the session’s own is off', () => {
    expect(cardEffectOf({}, levels.urgent, false, false)).toBe('off');
    expect(cardEffectOf({ cardEffectOff: true }, levels.urgent, true, false)).toBe('off');
  });

  it('leaves Lite as it was: only a Loud or Urgent card rings, whatever the switches say', () => {
    expect(cardEffectOf({}, levels.normal, true, true)).toBe('off');
    expect(cardEffectOf({}, levels.loud, false, true)).toBe('shake');
  });
});

describe('cardToneOf', () => {
  it('is orange for what needs you, a proceed ask included, and green for a finished turn', () => {
    expect(['approval', 'input'].map((status) => cardToneOf({ status }))).toEqual(['needs', 'needs']);
    expect(cardToneOf({ status: 'waiting', pendingProceedAt: 5 })).toBe('needs');
    expect(cardToneOf({ status: 'waiting' })).toBe('finished');
    expect(toneOfMoment('done', {})).toBe('finished');
    expect(toneOfMoment('done', { pendingProceedAt: 5 })).toBe('needs');
    expect(toneOfMoment('input', {})).toBe('needs');
  });
});

describe('mergeRobot', () => {
  const needs = (sessionId: string) => ({ sessionId, tone: 'needs' as const });
  const done = (sessionId: string) => ({ sessionId, tone: 'finished' as const });

  it('names what needs you before what finished, and counts the rest', () => {
    expect(mergeRobot(null, [needs('a'), done('b'), done('c')], 10)).toEqual({ sessionId: 'a', tone: 'needs', more: 2, shownAt: 10 });
    expect(mergeRobot(null, [], 10)).toBeNull();
  });

  it('folds a new moment into the robot that is out, and starts over once it has gone', () => {
    const first = mergeRobot(null, [done('a')], 0);
    const second = mergeRobot(first, [done('b')], 1000);
    expect(second).toEqual({ sessionId: 'b', tone: 'finished', more: 1, shownAt: 1000 });
    expect(mergeRobot(second, [done('b')], 2000)?.more).toBe(1);
    expect(mergeRobot(second, [done('c')], 1000 + ROBOT_SHOW_MS)).toEqual({ sessionId: 'c', tone: 'finished', more: 0, shownAt: 1000 + ROBOT_SHOW_MS });
  });

  it('keeps naming the one that waits on you when another only finishes', () => {
    expect(mergeRobot({ ...needs('a'), more: 0, shownAt: 0 }, [done('b')], 500)).toEqual({ sessionId: 'a', tone: 'needs', more: 1, shownAt: 500 });
  });
});

describe('robotSpot', () => {
  const view = { width: 1200, height: 800 };
  const list = { left: 0, top: 100, right: 260, bottom: 700 };

  it('stands on the card when it is in view', () => {
    const spot = robotSpot({ left: 10, top: 300, right: 250, bottom: 330 }, list, view);
    expect(spot.onCard).toBe(true);
    expect(spot.top + ROBOT_HEIGHT).toBeGreaterThan(300);
    expect(spot.left + ROBOT_WIDTH).toBeLessThanOrEqual(250);
  });

  it('waits at the bottom of the list when the card is folded away or scrolled out', () => {
    for (const card of [null, { left: 10, top: 900, right: 250, bottom: 930 }, { left: 10, top: 20, right: 250, bottom: 50 }]) {
      expect(robotSpot(card, list, view)).toMatchObject({ onCard: false, top: 700 - ROBOT_HEIGHT - 8 });
    }
  });

  it('never leaves the window, even beside a folded rail', () => {
    const spot = robotSpot(null, { left: 0, top: 0, right: 40, bottom: 900 }, view);
    expect(spot.left).toBe(8);
    expect(spot.top + ROBOT_HEIGHT).toBeLessThanOrEqual(view.height - 8);
  });
});

describe('stopped flashes (Dec 30 2026)', () => {
  const ask = (raisedAt?: number, over = {}) => ({
    sessionId: 'a', status: 'approval', pendingRequest: raisedAt === undefined ? null : { kind: 'permission' as const, tool: 'Bash', raisedAt }, ...over,
  });
  const done = (status = 'waiting', pendingProceedAt: number | null = null) => ({ sessionId: 'a', status, pendingProceedAt });

  it('covers a wait until it asks something new', () => {
    const stopped = flashOf(ask(5));
    expect(stopped).toEqual({ kind: 'approval', askedAt: 5 });
    expect(stillStopped(stopped, ask(5))).toBe(true);
    expect(stillStopped(stopped, ask(9))).toBe(false);
    expect(stillStopped(stopped, { sessionId: 'a', status: 'input' })).toBe(false);
    expect(stillStopped(stopped, done('working'))).toBe(false);
    expect(stillStopped(undefined, ask(5))).toBe(false);
  });

  it('covers a finished turn until it works again, or asks to proceed', () => {
    const stopped = flashOf(done());
    expect(stopped).toEqual({ kind: 'finished', askedAt: null });
    expect(stillStopped(stopped, done('idle'))).toBe(true);
    expect(stillStopped(stopped, done('prompting'))).toBe(false);
    expect(stillStopped(stopped, done('waiting', 7))).toBe(false);
    expect(flashOf(done('waiting', 7))).toEqual({ kind: 'proceed', askedAt: 7 });
  });

  it('a finish of a later prompt is a new moment, though the turn between was never seen', () => {
    const turn = (timestamp: number) => ({ ...done(), promptHistory: [{ timestamp: 1 }, { timestamp }] });
    expect(stillStopped(flashOf(turn(5)), turn(5))).toBe(true);
    expect(stillStopped(flashOf(turn(5)), turn(9))).toBe(false);
  });

  it('stays while an answered question waits for its session to move on', () => {
    const question = { sessionId: 'a', status: 'approval', pendingRequest: { kind: 'question' as const, tool: 'AskUserQuestion', raisedAt: 5 } };
    const stopped = flashOf(question);
    expect(stillStopped(stopped, { ...question, pendingRequest: null })).toBe(true);
    expect(stillStopped(stopped, ask(9))).toBe(false);
  });

  it('dates a guessed approval once its request comes, so the next one flashes', () => {
    const first = new Map([['a', flashOf(ask())]]);
    const dated = keepStopped(first, new Map([['a', ask(5)]]));
    expect(dated.get('a')).toEqual({ kind: 'approval', askedAt: 5 });
    expect(keepStopped(dated, new Map([['a', ask(5)]]))).toBe(dated);
    expect(keepStopped(dated, new Map([['a', ask(9)]])).size).toBe(0);
    expect(keepStopped(dated, new Map()).size).toBe(0);
  });
});
