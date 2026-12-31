import { describe, it, expect } from 'vitest';
import { placeSelectionPopup } from './selectionPopupPlacement';

const view = { width: 1000, height: 800 };
const popup = { width: 328, height: 240 };

describe('placeSelectionPopup', () => {
  it('goes under the selection when it fits', () => {
    expect(placeSelectionPopup({ left: 100, top: 80, bottom: 100 }, popup, view)).toEqual({ left: 100, top: 106, side: 'below' });
  });
  it('goes above it, without covering it, when only there is room', () => {
    const at = placeSelectionPopup({ left: 100, top: 700, bottom: 720 }, popup, view);
    expect(at.side).toBe('above');
    expect(at.top + popup.height).toBeLessThanOrEqual(700);
  });
  it('keeps its side as it grows, and stays in the window', () => {
    const at = placeSelectionPopup({ left: 100, top: 400, bottom: 420 }, { width: 328, height: 500 }, view, 'below');
    expect(at).toEqual({ left: 100, top: 292, side: 'below' });
  });
  it('never leaves the window, however narrow or tall', () => {
    const at = placeSelectionPopup({ left: 390, top: 300, bottom: 320 }, { width: 344, height: 2000 }, { width: 360, height: 640 });
    expect(at.left).toBe(8);
    expect(at.top).toBe(8);
  });
});
