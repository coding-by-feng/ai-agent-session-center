import { describe, it, expect } from 'vitest';
import {
  EXTRA_IMAGE_ENTER_DELAY_MS, IMAGE_SUBMIT_ENTER_DELAY_MS, LONG_PASTE_CHARS, PASTE_DELAY_PER_1000_MS,
  SUBMIT_ENTER_DELAY_MS, SUBMIT_GIVE_UP_AFTER_MS, SUBMIT_GIVE_UP_GRACE_MS, SUBMIT_RETRY_AFTER_MS,
  retriesElapsed, submitDelayFor, submitRetryDecision,
} from './submitTiming';
import { NO_WORK_FALLBACK_MS } from './queueScheduler';

describe('submitDelayFor', () => {
  it('keeps the plain pause for text, and waits longer when image paths follow it', () => {
    expect(submitDelayFor(0)).toBe(SUBMIT_ENTER_DELAY_MS);
    // Claude Code took ~1.3 s to take in one pasted image path on an idle CLI; an Enter at 1 s was swallowed.
    expect(submitDelayFor(1)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS);
    expect(IMAGE_SUBMIT_ENTER_DELAY_MS).toBeGreaterThan(SUBMIT_ENTER_DELAY_MS);
  });

  // Oct 21 2026: up to 10 photos a prompt; each pasted path takes the CLI a moment more.
  it('waits a little longer for each further image', () => {
    expect(submitDelayFor(3)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS + 2 * EXTRA_IMAGE_ENTER_DELAY_MS);
    expect(submitDelayFor(10)).toBe(5200);
  });

  // Dec 18 2026: a 13.8k-character prompt lost ~900 characters: the CLI was still taking the paste in when Enter landed
  // 1 s later, and the rest sat in its input box until the next prompt carried it.
  it('waits longer the longer the text, from the first character past LONG_PASTE_CHARS', () => {
    expect(submitDelayFor(0, LONG_PASTE_CHARS)).toBe(SUBMIT_ENTER_DELAY_MS);
    expect(submitDelayFor(0, LONG_PASTE_CHARS + 1)).toBe(SUBMIT_ENTER_DELAY_MS + PASTE_DELAY_PER_1000_MS);
    expect(submitDelayFor(0, 13_841)).toBe(SUBMIT_ENTER_DELAY_MS + 13 * PASTE_DELAY_PER_1000_MS);
    expect(submitDelayFor(2, 13_841)).toBe(IMAGE_SUBMIT_ENTER_DELAY_MS + EXTRA_IMAGE_ENTER_DELAY_MS + 13 * PASTE_DELAY_PER_1000_MS);
  });
});

describe('submitRetryDecision', () => {
  const tries = SUBMIT_RETRY_AFTER_MS.length;

  it('presses Enter again when each repeat is due, measured from the first Enter', () => {
    SUBMIT_RETRY_AFTER_MS.forEach((after, attempts) => {
      expect(submitRetryDecision(attempts, after - 1)).toBe('wait');
      expect(submitRetryDecision(attempts, after)).toBe('retry');
    });
  });

  it('gives the last Enter its grace, then gives up', () => {
    expect(submitRetryDecision(tries, SUBMIT_GIVE_UP_AFTER_MS - 1)).toBe('wait');
    expect(submitRetryDecision(tries, SUBMIT_GIVE_UP_AFTER_MS)).toBe('give-up');
  });

  it('counts the repeats already passed, so a late one presses Enter once instead of catching up', () => {
    expect(retriesElapsed(0)).toBe(0);
    expect(retriesElapsed(SUBMIT_RETRY_AFTER_MS[1] + 1)).toBe(2);
    expect(retriesElapsed(10 * 60_000)).toBe(tries);
    // A Mac that wakes 65 s after the Enter: one press, then it only waits out the grace.
    expect(submitRetryDecision(0, 65_000)).toBe('retry');
    expect(submitRetryDecision(retriesElapsed(65_000), 66_000)).toBe('wait');
  });

  it('is over before the no-work fallback that would send the next item', () => {
    // The REAL constant, not a local copy: a test with its own value once passed against the buggy build.
    expect(SUBMIT_GIVE_UP_AFTER_MS).toBe(SUBMIT_RETRY_AFTER_MS[tries - 1] + SUBMIT_GIVE_UP_GRACE_MS);
    expect(SUBMIT_GIVE_UP_AFTER_MS).toBeLessThan(NO_WORK_FALLBACK_MS);
    expect([...SUBMIT_RETRY_AFTER_MS].sort((a, b) => a - b)).toEqual([...SUBMIT_RETRY_AFTER_MS]);
  });
});
