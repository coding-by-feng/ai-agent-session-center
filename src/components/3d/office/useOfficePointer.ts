/** Mouse, trackpad and touch on the office: drag moves, wheel and pinch zoom, a click picks a robot or a room. */
import { useEffect, type RefObject } from 'react';
import { groundAt, panBy, pickRobot, zoomAt } from '@/lib/office/view';
import type { OfficeLayout } from '@/lib/office/layout';
import { aim, type OfficeStage } from './stage';

/** Further than this and a press is a drag, not a click. */
const DRAG_PX = 5;
const WHEEL_SPEED = 0.0014;
const PINCH_SPEED = 0.01;
/** One wheel step never jumps further than this. */
const WHEEL_MAX = 180;

export interface OfficeHover { sessionId: string | null; roomId: string | null }
interface Handlers { onRobot: (id: string) => void; onRoom: (id: string) => void; onHover: (hover: OfficeHover) => void; onMoved: () => void }

const roomAt = (layout: OfficeLayout, x: number, z: number): string | null =>
  layout.rooms.find((r) => Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2)?.id ?? null;

export function useOfficePointer(ref: RefObject<HTMLElement | null>, stage: OfficeStage, latest: RefObject<Handlers & { layout: OfficeLayout | null }>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const pointers = new Map<number, { x: number; y: number }>();
    let travelled = 0;
    const at = (e: MouseEvent) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const under = (p: { x: number; y: number }): OfficeHover => {
      const sessionId = pickRobot(stage.spots.values(), stage.view, stage.size, p.x, p.y);
      const { layout } = latest.current;
      if (sessionId || !layout) return { sessionId, roomId: null };
      const g = groundAt(stage.view, stage.size, p.x, p.y);
      return { sessionId: null, roomId: roomAt(layout, g.x, g.z) };
    };
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return { gap: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const show = (hover: OfficeHover) => {
      el.dataset.over = hover.sessionId ? 'robot' : hover.roomId ? 'room' : '';
      latest.current.onHover(hover);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (pointers.size === 0) travelled = 0;
      pointers.set(e.pointerId, at(e));
    };
    const move = (e: PointerEvent) => {
      const p = at(e);
      // Released where this page was not told (a menu opened by Ctrl+click, another window): the drag is over.
      if (e.buttons === 0) pointers.delete(e.pointerId);
      const from = pointers.get(e.pointerId);
      if (!from) {
        if (e.pointerType === 'mouse') show(under(p));
        return;
      }
      const before = pointers.size === 2 ? spread() : null;
      pointers.set(e.pointerId, p);
      travelled += Math.hypot(p.x - from.x, p.y - from.y);
      if (travelled < DRAG_PX) return;
      // Captured only once it is a drag, so a plain click still ends on what was pressed.
      if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
      const after = before && spread();
      const moved = before && after
        ? zoomAt(panBy(stage.view, stage.size, after.x - before.x, after.y - before.y), stage.size, after.x, after.y, after.gap / Math.max(1, before.gap))
        : panBy(stage.view, stage.size, p.x - from.x, p.y - from.y);
      aim(stage, { ...moved, az: stage.target.az });
      stage.view = { ...moved, az: stage.view.az };
      el.dataset.over = 'drag';
      latest.current.onMoved();
    };
    const up = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      const hover = under(at(e));
      if (pointers.size === 0) show(e.pointerType === 'mouse' ? hover : { sessionId: null, roomId: null });
      if (e.type !== 'pointerup' || travelled >= DRAG_PX) return;
      if (hover.sessionId) latest.current.onRobot(hover.sessionId);
      else if (hover.roomId) latest.current.onRoom(hover.roomId);
    };
    const leave = () => { if (pointers.size === 0) show({ sessionId: null, roomId: null }); };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = at(e);
      const by = Math.max(-WHEEL_MAX, Math.min(WHEEL_MAX, e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY));
      aim(stage, zoomAt(stage.target, stage.size, p.x, p.y, Math.exp(-by * (e.ctrlKey ? PINCH_SPEED : WHEEL_SPEED))));
      latest.current.onMoved();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('wheel', wheel);
    };
  }, [ref, stage, latest]);
}
