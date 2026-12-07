/**
 * @module guideHighlight
 * The Getting started guide's Show me (lib/firstRunGuide.ts): rings the real
 * control marked `data-guide="<target>"` for a moment, scrolled into view and
 * focused when it can take focus. The ring is the global `[data-guide-ring]`
 * rule in FirstRunGuide.module.css, drawn inside the element so no parent's
 * overflow can clip it, and steady under reduced motion.
 *
 * A control still rendering (the panel Show me just opened for the queue) is
 * waited for, briefly. The timers live here, not in the card: the card is
 * gone once that panel covers it.
 */
import { ringsEveryTarget, type GuideTarget } from './firstRunGuide';

export const GUIDE_RING_MS = 2400;
export const GUIDE_WAIT_MS = 1500;
const RETRY_MS = 100;
const RING_ATTR = 'data-guide-ring';

interface HighlightOptions {
  /** Is this control on screen? jsdom lays nothing out, so tests pass their own. */
  isVisible?: (el: HTMLElement) => boolean;
}

const onScreen = (el: HTMLElement) => el.getClientRects().length > 0;

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

const ringTimers = new Map<HTMLElement, number>();

function ring(el: HTMLElement): void {
  const previous = ringTimers.get(el);
  if (previous !== undefined) window.clearTimeout(previous);
  el.setAttribute(RING_ATTR, '');
  ringTimers.set(
    el,
    window.setTimeout(() => {
      el.removeAttribute(RING_ATTR);
      ringTimers.delete(el);
    }, GUIDE_RING_MS),
  );
}

export function highlightGuideTarget(target: GuideTarget, opts: HighlightOptions = {}): void {
  const isVisible = opts.isVisible ?? onScreen;
  const startedAt = Date.now();
  const attempt = () => {
    const found = Array.from(document.querySelectorAll<HTMLElement>(`[data-guide="${target}"]`)).filter(isVisible);
    if (found.length === 0) {
      if (Date.now() - startedAt < GUIDE_WAIT_MS) window.setTimeout(attempt, RETRY_MS);
      return;
    }
    const chosen = ringsEveryTarget(target) ? found : found.slice(0, 1);
    const first = chosen[0];
    first.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    for (const el of chosen) ring(el);
    if (first.matches(FOCUSABLE) && !first.hasAttribute('disabled')) first.focus({ preventScroll: true });
  };
  attempt();
}
