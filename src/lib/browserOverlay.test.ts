import { afterEach, describe, expect, it } from 'vitest';
import { overlayOpen, sameRect, stageRect } from './browserOverlay';

afterEach(() => { document.body.innerHTML = ''; });

describe('overlayOpen', () => {
  it('sees a modal, menu or list open elsewhere in the window', () => {
    const own = document.createElement('section');
    document.body.append(own);
    expect(overlayOpen(document, own)).toBe(false);
    for (const html of ['<div aria-modal="true"></div>', '<div role="menu"></div>', '<ul role="listbox"></ul>', '<dialog open></dialog>']) {
      document.body.insertAdjacentHTML('beforeend', html);
      expect(overlayOpen(document, own), html).toBe(true);
      document.body.lastElementChild?.remove();
    }
  });

  it('ignores tooltips, hidden overlays and anything inside the BROWSER tab itself', () => {
    const own = document.createElement('section');
    own.innerHTML = '<div role="listbox"></div>';
    document.body.append(own);
    document.body.insertAdjacentHTML('beforeend', '<div role="tooltip"></div><div role="menu" hidden></div>');
    expect(overlayOpen(document, own)).toBe(false);
  });
});

describe('stageRect', () => {
  it('is null for a missing, detached or empty stage, and rounds a real one', () => {
    expect(stageRect(null)).toBeNull();
    const el = document.createElement('div');
    expect(stageRect(el)).toBeNull();
    document.body.append(el);
    expect(stageRect(el)).toBeNull(); // jsdom: no layout, zero size
    el.getBoundingClientRect = () => ({ left: 10.4, top: 20.6, width: 300.2, height: 200, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });
    expect(stageRect(el)).toEqual({ x: 10, y: 21, width: 300, height: 200 });
    expect(sameRect(stageRect(el), { x: 10, y: 21, width: 300, height: 200 })).toBe(true);
    expect(sameRect(null, { x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });
});
