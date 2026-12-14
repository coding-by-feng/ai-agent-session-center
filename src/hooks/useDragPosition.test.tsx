// Dragging a corner-anchored control (Dec 8 2026: the minimized call's bot): kept inside the window, saved, and a
// short press is still a click.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { clampOffset, DRAG_CLICK_PX, EDGE_PX, ARROW_STEP_PX, readOffset, useDragPosition } from './useDragPosition';

const VIEW = { width: 1000, height: 800 };
/** A 100×40 control drawn 16px from the bottom-right corner. */
const BOX = { left: 1000 - 16 - 100, top: 800 - 16 - 40, width: 100, height: 40 };

describe('clampOffset', () => {
  it('moves freely inside the window', () => {
    expect(clampOffset({ x: -300, y: -200 }, { x: 0, y: 0 }, BOX, VIEW)).toEqual({ x: -300, y: -200 });
  });

  it(`stops ${EDGE_PX}px from every edge`, () => {
    expect(clampOffset({ x: -5000, y: -5000 }, { x: 0, y: 0 }, BOX, VIEW)).toEqual({ x: EDGE_PX - BOX.left, y: EDGE_PX - BOX.top });
    // Right and bottom: never past its corner's own margin pulled in to the edge limit.
    expect(clampOffset({ x: 50, y: 50 }, { x: 0, y: 0 }, BOX, VIEW)).toEqual({ x: 0, y: 0 });
  });

  it('a spot saved on a bigger window comes back inside a smaller one', () => {
    const moved = { ...BOX, left: BOX.left - 900, top: BOX.top - 700 };
    const small = { width: 600, height: 500 };
    const out = clampOffset({ x: -900, y: -700 }, { x: -900, y: -700 }, moved, small);
    expect(BOX.left + out.x).toBeGreaterThanOrEqual(EDGE_PX);
    expect(BOX.top + out.y).toBeGreaterThanOrEqual(EDGE_PX);
  });
});

describe('readOffset', () => {
  it('reads a saved spot, and nothing for anything else', () => {
    expect(readOffset('{"x":-40,"y":-12}')).toEqual({ x: -40, y: -12 });
    for (const bad of [null, '', 'x', '{"x":"1","y":2}', '[1,2]']) expect(readOffset(bad)).toEqual({ x: 0, y: 0 });
  });
});

function Dragged({ onClick }: { onClick: () => void }) {
  const { attach, handlers } = useDragPosition<HTMLButtonElement>('test-drag');
  return <button type="button" ref={attach} onClick={onClick} {...handlers}>bot</button>;
}

describe('useDragPosition', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...BOX, right: BOX.left + 100, bottom: BOX.top + 40, x: BOX.left, y: BOX.top, toJSON: () => ({}) } as DOMRect);
    vi.stubGlobal('innerWidth', VIEW.width);
    vi.stubGlobal('innerHeight', VIEW.height);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it(`a press that moves under ${DRAG_CLICK_PX}px is a click`, () => {
    const onClick = vi.fn();
    render(<Dragged onClick={onClick} />);
    const bot = screen.getByRole('button');
    fireEvent.pointerDown(bot, { button: 0, pointerId: 1, clientX: 900, clientY: 760 });
    fireEvent.pointerMove(bot, { pointerId: 1, clientX: 902, clientY: 761 });
    fireEvent.pointerUp(bot, { pointerId: 1, clientX: 902, clientY: 761 });
    fireEvent.click(bot);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('test-drag')).toBeNull();
  });

  it('a drag moves it, saves the spot, and is not a click', () => {
    const onClick = vi.fn();
    render(<Dragged onClick={onClick} />);
    const bot = screen.getByRole('button');
    fireEvent.pointerDown(bot, { button: 0, pointerId: 1, clientX: 900, clientY: 760 });
    fireEvent.pointerMove(bot, { pointerId: 1, clientX: 700, clientY: 560 });
    fireEvent.pointerUp(bot, { pointerId: 1, clientX: 700, clientY: 560 });
    fireEvent.click(bot);
    expect(onClick).not.toHaveBeenCalled();
    expect(bot.style.getPropertyValue('--drag-x')).toBe('-200px');
    expect(JSON.parse(localStorage.getItem('test-drag')!)).toEqual({ x: -200, y: -200 });
  });

  it('starts where it was left, and the arrow keys move it too', () => {
    localStorage.setItem('test-drag', '{"x":-100,"y":-50}');
    render(<Dragged onClick={() => {}} />);
    const bot = screen.getByRole('button');
    expect(bot.style.getPropertyValue('--drag-x')).toBe('-100px');
    fireEvent.keyDown(bot, { key: 'ArrowLeft' });
    expect(JSON.parse(localStorage.getItem('test-drag')!)).toEqual({ x: -100 - ARROW_STEP_PX, y: -50 });
  });
});
