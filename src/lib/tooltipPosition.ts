/**
 * Where a themed tooltip goes: the preferred side, flipped or capped so it stays inside the window. Shared by `Tooltip`
 * and the 3D office's robot card, whose trigger is a spot on a canvas and not an element.
 */
import type { CSSProperties } from 'react';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';
/** The trigger's box in the window; a DOMRect is one. */
export type TriggerBox = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

const VIEWPORT_PAD = 8;
const GAP = 8;

/** The arrow keeps this far from the tooltip's ends (its half width and the rounded corner). */
const ARROW_INSET = 10;
/** An interactive tooltip takes a side that leaves it at least this tall (top/bottom) or wide (left/right). */
const MIN_FIT_HEIGHT = 160;
const MIN_FIT_WIDTH = 280;

export interface TooltipSize { width: number; height: number }

export interface TooltipPos {
  left: number;
  top: number;
  placement: TooltipPlacement;
  /** Where the arrow sits along its edge (px from the tooltip's left or top). */
  arrow?: number;
  /** The room an interactive tooltip is capped to on its side (px): a height above or
   *  below its trigger, a width (`--tooltip-room`) beside it. */
  maxHeight?: number;
  maxWidth?: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const isVertical = (p: TooltipPlacement) => p === 'top' || p === 'bottom';

/**
 * Where an interactive tooltip goes: never over its trigger, since the pointer may move into
 * it. The first side in `order` with room enough, else the roomiest, capped to the room there
 * (its body scrolls the rest); never taller than the window, as `.tooltipInteractive` says.
 */
function fitInteractive(trigger: TriggerBox, tooltip: TooltipSize, order: TooltipPlacement[]) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const room = (p: TooltipPlacement) => {
    if (p === 'top') return trigger.top - GAP - VIEWPORT_PAD;
    if (p === 'bottom') return vh - VIEWPORT_PAD - trigger.bottom - GAP;
    if (p === 'left') return trigger.left - GAP - VIEWPORT_PAD;
    return vw - VIEWPORT_PAD - trigger.right - GAP;
  };
  const height = Math.min(tooltip.height, vh - 2 * VIEWPORT_PAD);
  const enough = (p: TooltipPlacement) =>
    room(p) >= (isVertical(p) ? Math.min(height, MIN_FIT_HEIGHT) : Math.min(tooltip.width, MIN_FIT_WIDTH));
  const placement = order.find(enough) ?? order.reduce((best, p) => (room(p) > room(best) ? p : best));
  const cap = Math.max(0, Math.floor(room(placement)));
  return isVertical(placement)
    ? { placement, size: { width: tooltip.width, height: Math.min(height, cap) }, maxHeight: cap }
    : { placement, size: { width: Math.min(tooltip.width, cap), height }, maxWidth: cap };
}

export function computePosition(
  trigger: TriggerBox,
  tooltip: TooltipSize,
  preferred: TooltipPlacement,
  interactive = false,
): TooltipPos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const fits = (p: TooltipPlacement): boolean => {
    if (p === 'top')    return trigger.top - tooltip.height - GAP >= VIEWPORT_PAD;
    if (p === 'bottom') return trigger.bottom + tooltip.height + GAP <= vh - VIEWPORT_PAD;
    if (p === 'left')   return trigger.left - tooltip.width - GAP >= VIEWPORT_PAD;
    return trigger.right + tooltip.width + GAP <= vw - VIEWPORT_PAD;
  };

  // Pick first side that fits, in this order: preferred, opposite, then perpendicular.
  const opposite: Record<TooltipPlacement, TooltipPlacement> = {
    top: 'bottom', bottom: 'top', left: 'right', right: 'left',
  };
  const perpendicular: Record<TooltipPlacement, TooltipPlacement[]> = {
    top: ['right', 'left'],
    bottom: ['right', 'left'],
    left: ['top', 'bottom'],
    right: ['top', 'bottom'],
  };
  const order: TooltipPlacement[] = [preferred, opposite[preferred], ...perpendicular[preferred]];
  const fit = interactive ? fitInteractive(trigger, tooltip, order) : undefined;
  const placement = fit?.placement ?? order.find(fits) ?? preferred;
  const size = fit?.size ?? tooltip;

  let left = 0;
  let top = 0;
  if (placement === 'top') {
    left = trigger.left + trigger.width / 2 - size.width / 2;
    top = trigger.top - size.height - GAP;
  } else if (placement === 'bottom') {
    left = trigger.left + trigger.width / 2 - size.width / 2;
    top = trigger.bottom + GAP;
  } else if (placement === 'left') {
    left = trigger.left - size.width - GAP;
    top = trigger.top + trigger.height / 2 - size.height / 2;
  } else {
    left = trigger.right + GAP;
    top = trigger.top + trigger.height / 2 - size.height / 2;
  }

  // Clamp into viewport.
  left = Math.max(VIEWPORT_PAD, Math.min(vw - size.width - VIEWPORT_PAD, left));
  top = Math.max(VIEWPORT_PAD, Math.min(vh - size.height - VIEWPORT_PAD, top));

  // The arrow on the trigger's centre, wherever the clamp left the tooltip.
  const arrow = isVertical(placement)
    ? clamp(trigger.left + trigger.width / 2 - left, ARROW_INSET, size.width - ARROW_INSET)
    : clamp(trigger.top + trigger.height / 2 - top, ARROW_INSET, size.height - ARROW_INSET);

  return { left, top, placement, arrow, maxHeight: fit?.maxHeight, maxWidth: fit?.maxWidth };
}

/** The arrow's offset along the edge it sits on; before the first measure, the CSS's 50%. */
export function arrowStyle({ placement, arrow }: TooltipPos): CSSProperties | undefined {
  if (arrow === undefined) return undefined;
  return isVertical(placement) ? { left: arrow } : { top: arrow };
}
