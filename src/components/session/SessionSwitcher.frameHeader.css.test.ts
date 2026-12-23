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

// Dec 23 2026: a room's name sat on its own line above its controls, and empty sub-rooms were dashed boxes in another
// font, so rooms and sub-rooms read as one jumble.
describe('rail room rows', () => {
  it('keeps a room name in the row with its controls', () => {
    expect(panel).toMatch(/\.switcherBarVertical \.roomHeaderRow > \.sessionTabRoomGroupLabel\s*\{\s*position:\s*static;/);
  });
  it('sets a sub-room and an empty sub-room in by the same step', () => {
    expect(panel).toMatch(
      /\.switcherBarVertical :is\(\.subRoomGroup, \.emptySubRoom\)\s*\{\s*margin-left:\s*calc\(16px \* var\(--room-depth, 1\)\);/,
    );
  });
  it('hides resting controls by width, so the keyboard still reaches them', () => {
    const rule = /> \.roomHeaderActions\s*\{\s*width:\s*0;[^}]*\}/.exec(panel)?.[0];
    expect(rule).toBeTruthy();
    expect(rule).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
