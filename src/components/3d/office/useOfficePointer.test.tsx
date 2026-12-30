import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStage, resize, type OfficeStage } from './stage';
import { project } from '@/lib/office/view';
import { HOLD_MS, useOfficePointer } from './useOfficePointer';

let el: HTMLElement;
let stage: OfficeStage;
const on = { onRobot: vi.fn(), onRoom: vi.fn(), onHover: vi.fn(), onMoved: vi.fn(), onLift: vi.fn((): 'carry' | 'stay' | 'map' => 'carry'), onRelease: vi.fn(), layout: null };
const at = (clientX: number, buttons: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX, clientY: 50 });

beforeEach(() => {
  vi.clearAllMocks();
  el = document.body.appendChild(document.createElement('div'));
  Object.assign(el, { setPointerCapture: vi.fn(), hasPointerCapture: () => true });
  stage = createStage();
  resize(stage, { width: 400, height: 300 });
  renderHook(() => useOfficePointer({ current: el }, stage, { current: on }));
});
afterEach(() => el.remove());

describe('useOfficePointer', () => {
  it('drags the office while the button is down', () => {
    fireEvent.pointerDown(el, at(50, 1));
    fireEvent.pointerMove(el, at(90, 1));
    expect(on.onMoved).toHaveBeenCalled();
    expect(stage.view.x).not.toBe(0);
  });

  it('stops when the button was let go where this page was not told', () => {
    fireEvent.pointerDown(el, at(50, 1));
    fireEvent.pointerMove(el, at(90, 0));
    expect(on.onMoved).not.toHaveBeenCalled();
    expect(on.onHover).toHaveBeenCalled();
    expect(stage.view.x).toBe(0);
  });
});

describe('useOfficePointer on a robot', () => {
  const press = (dx = 0, over: object = {}) => {
    const p = project(stage.view, stage.size, [0, 0.8, 0]);
    return { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: p.x + dx, clientY: p.y, ...over };
  };
  const touch = (dx = 0, over: object = {}) => press(dx, { pointerType: 'touch', ...over });
  beforeEach(() => {
    vi.useFakeTimers();
    on.onLift.mockReturnValue('carry');
    stage.spots.set('s1', { id: 's1', x: 0, y: 0.3, z: 0, grow: 1 });
  });
  afterEach(() => vi.useRealTimers());

  it('carries it with the mouse and lets go of it, and the map stays', () => {
    fireEvent.pointerDown(el, press());
    fireEvent.pointerMove(el, press(3));
    expect(on.onLift).not.toHaveBeenCalled();
    fireEvent.pointerMove(el, press(40));
    expect(on.onLift).toHaveBeenCalledWith('s1');
    fireEvent.pointerMove(el, press(90));
    // Taken where it was pressed, however far the first move went.
    expect(stage.carried).toMatchObject({ id: 's1', x: press(90).clientX, from: { x: press().clientX }, moved: true });
    on.onHover.mockClear();
    expect(stage.view.x).toBe(0);
    on.onRelease.mockImplementationOnce(() => expect(stage.carried).not.toBeNull());
    fireEvent.pointerUp(el, press(90, { buttons: 0 }));
    expect(on.onRelease.mock.calls).toEqual([[true]]);
    expect(stage.carried).toBeNull();
    expect(on.onRobot).not.toHaveBeenCalled();
    expect(on.onHover).toHaveBeenLastCalledWith({ sessionId: null, roomId: null });
  });

  it('still opens it on a click', () => {
    fireEvent.pointerDown(el, press());
    fireEvent.pointerUp(el, press(1, { buttons: 0 }));
    expect(on.onRobot).toHaveBeenCalledWith('s1');
    expect(on.onLift).not.toHaveBeenCalled();
  });

  it('leaves a central where it is, and moves the map for one nobody can take', () => {
    on.onLift.mockReturnValue('stay');
    fireEvent.pointerDown(el, press());
    fireEvent.pointerMove(el, press(40));
    expect([stage.carried, stage.view.x]).toEqual([null, 0]);
    fireEvent.pointerUp(el, press(40, { buttons: 0 }));
    on.onLift.mockReturnValue('map');
    fireEvent.pointerDown(el, press());
    fireEvent.pointerMove(el, press(40));
    expect(stage.view.x).not.toBe(0);
  });

  it('is carried by a finger only after a short hold, so a swipe over it moves the map', () => {
    fireEvent.pointerDown(el, touch());
    fireEvent.pointerMove(el, touch(40));
    vi.advanceTimersByTime(HOLD_MS + 10);
    expect(on.onLift).not.toHaveBeenCalled();
    expect(on.onMoved).toHaveBeenCalled();
    fireEvent.pointerUp(el, touch(40, { buttons: 0 }));

    fireEvent.pointerDown(el, touch());
    vi.advanceTimersByTime(HOLD_MS + 10);
    expect(stage.carried?.id).toBe('s1');
    expect(stage.carried?.moved).toBe(false);
    // Held and let go without moving: put down where it was, not opened.
    fireEvent.pointerUp(el, touch(0, { buttons: 0 }));
    expect(on.onRelease).toHaveBeenCalledWith(true);
    expect(on.onRobot).not.toHaveBeenCalled();
  });

  it('goes back when a second finger comes down, the gesture is taken away or the button was let go unseen', () => {
    fireEvent.pointerDown(el, touch());
    vi.advanceTimersByTime(HOLD_MS + 10);
    fireEvent.pointerDown(el, touch(80, { pointerId: 2 }));
    expect(on.onRelease).toHaveBeenLastCalledWith(false);
    // Both fingers lifted: no click on the robot.
    for (const id of [2, 1]) fireEvent.pointerUp(el, touch(0, { pointerId: id, buttons: 0 }));
    expect(on.onRobot).not.toHaveBeenCalled();
    for (const end of [() => fireEvent.pointerCancel(el, press(40)), () => fireEvent.pointerMove(el, press(40, { buttons: 0 }))]) {
      on.onRelease.mockClear();
      fireEvent.pointerDown(el, press());
      fireEvent.pointerMove(el, press(40));
      end();
      expect(on.onRelease.mock.calls).toEqual([[false]]);
      expect(stage.carried).toBeNull();
    }
  });
});
