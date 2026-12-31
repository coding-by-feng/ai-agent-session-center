// themeColours.test.ts — a style that writes a theme's colour as a number stays the same in every other theme
// (Dec 31 2026: over 400 cyan, orange and white literals from the first dark theme were left in Windows XP, Warm…).
// Use the variables: `color-mix(in srgb, var(--accent-cyan) 12%, transparent)`.
import { describe, it, expect } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

/** Surfaces with their own fixed palette: the phone's tokens, the office and the effects drawn over it. */
const OWN_PALETTE = /themes\/|animations\.css|phoneTokens\.css|PhoneProject|LiveBoard|OfficeScene|OfficeStylePicker|NewRoomPads/;

/** The first theme's accents, and the neon greens and reds beside them. */
const LITERALS = [
  [0, 229, 255], [0, 212, 255], [0, 255, 255], [255, 145, 0], [255, 184, 108], [255, 51, 85], [255, 68, 68],
  [255, 82, 82], [0, 255, 136], [80, 250, 123], [170, 102, 255], [255, 204, 0],
];
const hex = (rgb: number[]): string => `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`;

/** Without comments, and without `var(--x, fallback)`, whose fallback never shows once base.css is loaded. */
function plain(css: string): string {
  let out = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, 'VAR');
  }
  return out;
}

const files = globSync('src/styles/**/*.css', { cwd: root }).map((f) => f.replace(/\\/g, '/')).filter((f) => !OWN_PALETTE.test(f));

describe('styles follow the selected theme', () => {
  it('reads the style sheets', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it.each(files)('%s writes no theme colour as a number', (file) => {
    const found = plain(readFileSync(join(root, file), 'utf8')).split('\n').flatMap((line, i) => {
      // The palette itself, and the usage gauge's fills on its own fixed track (DetailPanel .planUsageChip).
      if (/^\s*--(?!.*rgba?\()/.test(line) && (file.endsWith('base.css') || line.includes('--usage-fill'))) return [];
      if (file.endsWith('base.css') && /^\s*--/.test(line)) return [];
      const colours = line.toLowerCase().replace(/\s+/g, '');
      return LITERALS.some((c) => colours.includes(hex(c)) || new RegExp(`rgba?\\(${c.join(',')}[,)]`).test(colours))
        ? [`${file}:${i + 1} ${line.trim()}`]
        : [];
    });
    expect(found).toEqual([]);
  });
});
