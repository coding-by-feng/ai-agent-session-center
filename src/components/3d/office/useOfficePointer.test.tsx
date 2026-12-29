import { fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStage, resize, type OfficeStage } from './stage';
import { useOfficePointer } from './useOfficePointer';

let el: HTMLElement;
let stage: OfficeStage;
const on = { onRobot: vi.fn(), onRoom: vi.fn(), onHover: vi.fn(), onMoved: vi.fn(), layout: null };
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
