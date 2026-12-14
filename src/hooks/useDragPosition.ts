/**
 * useDragPosition — move a fixed, corner-anchored control by dragging it (Dec 8 2026: the minimized call's bot).
 *
 * The control keeps its CSS corner (right / bottom); the hook adds an offset from that corner, written to two CSS
 * variables (`--drag-x`, `--drag-y`, used as `translate`), never through a re-render while dragging. A press that
 * moves less than DRAG_CLICK_PX is a click: `onClickCapture` lets it through, and a real drag's click is swallowed.
 * The spot is saved under `storageKey` and kept at least EDGE_PX inside the window, also after a resize. Arrow keys
 * move the focused control ARROW_STEP_PX at a time.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';

export const DRAG_CLICK_PX = 4;
export const EDGE_PX = 8;
export const ARROW_STEP_PX = 16;
const ARROW_STEPS: Readonly<Record<string, readonly [number, number] | undefined>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

export interface Offset {
  /** px left of the CSS corner (negative = further left). */
  x: number;
  /** px above the CSS corner (negative = further up). */
  y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Pure: the offset that keeps `box` (where it is drawn at `current`) inside the window when moved to `next`.
 * Offsets only ever pull the control up and left of its bottom-right corner, so the right/bottom limit is 0.
 */
export function clampOffset(next: Offset, current: Offset, box: Box, viewport: { width: number; height: number }): Offset {
  // Where the box would sit with no offset at all.
  const baseLeft = box.left - current.x;
  const baseTop = box.top - current.y;
  const minX = EDGE_PX - baseLeft;
  const maxX = viewport.width - EDGE_PX - (baseLeft + box.width);
  const minY = EDGE_PX - baseTop;
  const maxY = viewport.height - EDGE_PX - (baseTop + box.height);
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(Math.max(v, lo), Math.max(lo, hi)));
  return { x: clamp(next.x, minX, Math.min(0, maxX)), y: clamp(next.y, minY, Math.min(0, maxY)) };
}

/** Pure: the saved offset, or none for anything unreadable. */
export function readOffset(raw: string | null): Offset {
  try {
    const v = JSON.parse(raw ?? 'null') as { x?: unknown; y?: unknown } | null;
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: Number(v.x), y: Number(v.y) };
  } catch {
    /* none */
  }
  return { x: 0, y: 0 };
}

export interface DragPosition<T extends HTMLElement> {
  /** Pass as the dragged element's `ref` (a callback). */
  attach: (el: T | null) => void;
  handlers: {
    onPointerDown: (e: PointerEvent<T>) => void;
    onPointerMove: (e: PointerEvent<T>) => void;
    onPointerUp: (e: PointerEvent<T>) => void;
    onPointerCancel: (e: PointerEvent<T>) => void;
    onClickCapture: (e: MouseEvent<T>) => void;
    onKeyDown: (e: KeyboardEvent<T>) => void;
  };
}

export function useDragPosition<T extends HTMLElement>(storageKey: string): DragPosition<T> {
  const ref = useRef<T | null>(null);
  // The element as state too, so the saved spot is applied once it exists.
  const [node, setNode] = useState<T | null>(null);
  const setRef = useCallback((el: T | null) => {
    ref.current = el;
    setNode(el);
  }, []);
  const offset = useRef<Offset>({ x: 0, y: 0 });
  const press = useRef<{ id: number; startX: number; startY: number; from: Offset; moved: boolean } | null>(null);
  const swallowClick = useRef(false);

  const apply = useCallback((next: Offset, save: boolean) => {
    const el = ref.current;
    if (!el) return;
    const fitted = clampOffset(next, offset.current, el.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    offset.current = fitted;
    el.style.setProperty('--drag-x', `${fitted.x}px`);
    el.style.setProperty('--drag-y', `${fitted.y}px`);
    if (save) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(fitted));
      } catch {
        /* the spot is still used this time */
      }
    }
  }, [storageKey]);

  // The saved spot on mount, and back inside the window on every resize.
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(storageKey);
    } catch {
      /* none */
    }
    if (!node) return undefined;
    apply(readOffset(saved), false);
    const onResize = () => apply(offset.current, false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [apply, storageKey, node]);

  const handlers = useMemo(() => ({
    onPointerDown: (e: PointerEvent<T>) => {
      if (e.button !== 0) return;
      press.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, from: offset.current, moved: false };
      swallowClick.current = false;
    },
    onPointerMove: (e: PointerEvent<T>) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (!p.moved && Math.hypot(dx, dy) < DRAG_CLICK_PX) return;
      if (!p.moved) {
        p.moved = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      apply({ x: p.from.x + dx, y: p.from.y + dy }, false);
    },
    onPointerUp: (e: PointerEvent<T>) => {
      const p = press.current;
      press.current = null;
      if (!p || p.id !== e.pointerId || !p.moved) return;
      swallowClick.current = true;
      apply(offset.current, true);
    },
    onPointerCancel: () => {
      press.current = null;
    },
    onClickCapture: (e: MouseEvent<T>) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onKeyDown: (e: KeyboardEvent<T>) => {
      const step = ARROW_STEPS[e.key];
      if (!step) return;
      e.preventDefault();
      apply({ x: offset.current.x + step[0] * ARROW_STEP_PX, y: offset.current.y + step[1] * ARROW_STEP_PX }, true);
    },
  }), [apply]);

  return { attach: setRef, handlers };
}
