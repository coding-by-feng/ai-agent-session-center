// @vitest-environment jsdom
// guideHighlight.test.ts — "Show me" rings the real control (data-guide) for a
// moment, waiting a little for one that is still rendering (a panel just opened).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GUIDE_RING_MS, GUIDE_WAIT_MS, highlightGuideTarget } from './guideHighlight';

const visible = () => true;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
});

function add(target: string, tag = 'button'): HTMLElement {
  const el = document.createElement(tag);
  el.setAttribute('data-guide', target);
  el.scrollIntoView = vi.fn();
  document.body.appendChild(el);
  return el;
}

describe('highlightGuideTarget', () => {
  it('rings the first matching control, scrolls it into view, focuses it, then lets go', () => {
    const first = add('card');
    const second = add('card');
    highlightGuideTarget('card', { isVisible: visible });
    expect(first.hasAttribute('data-guide-ring')).toBe(true);
    expect(second.hasAttribute('data-guide-ring')).toBe(false);
    expect(first.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(document.activeElement).toBe(first);
    vi.advanceTimersByTime(GUIDE_RING_MS);
    expect(first.hasAttribute('data-guide-ring')).toBe(false);
  });

  it('rings every top tab at once', () => {
    const tabs = [add('tab', 'a'), add('tab', 'a'), add('tab', 'a')];
    highlightGuideTarget('tab', { isVisible: visible });
    expect(tabs.every((t) => t.hasAttribute('data-guide-ring'))).toBe(true);
  });

  it('skips a control that is not on screen', () => {
    const hidden = add('rooms');
    const shown = add('rooms');
    highlightGuideTarget('rooms', { isVisible: (el) => el === shown });
    expect(hidden.hasAttribute('data-guide-ring')).toBe(false);
    expect(shown.hasAttribute('data-guide-ring')).toBe(true);
  });

  it('waits for a control that is still rendering, such as a panel just opened', () => {
    highlightGuideTarget('queue', { isVisible: visible });
    vi.advanceTimersByTime(300);
    const queue = add('queue', 'div');
    vi.advanceTimersByTime(100);
    expect(queue.hasAttribute('data-guide-ring')).toBe(true);
    // A div is not focusable: focus stays where it was.
    expect(document.activeElement).not.toBe(queue);
  });

  it('gives up quietly when the control never appears', () => {
    highlightGuideTarget('queue', { isVisible: visible });
    vi.advanceTimersByTime(GUIDE_WAIT_MS + 200);
    const late = add('queue', 'div');
    vi.advanceTimersByTime(500);
    expect(late.hasAttribute('data-guide-ring')).toBe(false);
  });

  it('a second press restarts the ring instead of cutting it short', () => {
    const card = add('card');
    highlightGuideTarget('card', { isVisible: visible });
    vi.advanceTimersByTime(GUIDE_RING_MS - 100);
    highlightGuideTarget('card', { isVisible: visible });
    vi.advanceTimersByTime(200);
    expect(card.hasAttribute('data-guide-ring')).toBe(true);
    vi.advanceTimersByTime(GUIDE_RING_MS);
    expect(card.hasAttribute('data-guide-ring')).toBe(false);
  });
});
