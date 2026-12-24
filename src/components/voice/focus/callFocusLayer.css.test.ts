// The calls focus panel over the detail panel (Dec 24 2026, code review): `.detailOverlay` is absolute, inset 0,
// z-index 100 in <main>'s stacking context, above the panel's --z-overlay (30), so the panel sat under it and the app
// looked frozen. While the panel is open App.tsx makes the detail panel's layer inert; this hides that layer and all
// of it (a descendant with its own `visibility: visible` included), the way terminal fullscreen hides `.detailOverlay`,
// without unmounting it (its terminals keep their size). No unit test lays out CSS, so the stylesheet is read here;
// the rendered check measures document.elementFromPoint.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'src/styles/modules/AppLayout.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

describe('the detail panel under the calls focus panel', () => {
  it('is hidden, every descendant too, while its layer is inert', () => {
    const rule = /\.mainLayer\[inert\],\s*\.mainLayer\[inert\] \*\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/visibility:\s*hidden\s*!important/);
  });
  it('the layer is inert exactly while the panel shows', () => {
    expect(app).toMatch(/className=\{appLayout\.mainLayer\} inert=\{callFocus\}/);
  });
});
