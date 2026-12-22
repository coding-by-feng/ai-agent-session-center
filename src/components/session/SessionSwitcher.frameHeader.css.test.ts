// The rail's built-in frame header (Dec 22 2026, found on screen): every header icon (view, order, 10 ↔ 20) reuses
// `.roomCollapseToggle`, whose rail rule is `margin-right: auto` so the fold chevron pushes the rest right. Without
// resetting it on the later ones, the free space was split between all of them: the icons spread across the row
// and the first sat on the RECENT label. No unit test lays out CSS, so the stylesheet is read here.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const panel = readFileSync(resolve(process.cwd(), 'src/styles/modules/DetailPanel.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

describe('rail frame header icons', () => {
  it('lets only the fold chevron push the other icons to the end', () => {
    expect(panel).toMatch(/\.switcherBarVertical \.roomCollapseToggle\s*\{\s*margin-right:\s*auto;\s*\}/);
    expect(panel).toMatch(
      /\.switcherBarVertical \.roomHeaderRow > \.roomCollapseToggle ~ \.roomCollapseToggle\s*\{\s*margin-right:\s*0;\s*\}/,
    );
  });
});
