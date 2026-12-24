// The rail heading `Sessions 📞N 🔔 VIEW +` stays on one line down to the narrowest rail (Dec 24 2026): the user chose
// the compact + so this row never wraps, and the 📞N added that day wrapped VIEW and + below ~330px. The label gives way
// (ellipsis) before any control moves; the controls are the bell's 28px squares, 📞's count a corner badge like the
// bell's. No unit test lays out CSS, so the stylesheets are read here; the rendered check measures it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const panel = read('src/styles/modules/DetailPanel.module.css');
const voice = read('src/styles/modules/VoiceCalls.module.css');
const viewMenu = read('src/styles/modules/SessionViewMenu.module.css');

/** The body of the first `@container (max-width: Npx)` block, and its N. */
function containerBlock(css: string): { max: number; body: string } | null {
  const at = /@container\s*\(max-width:\s*(\d+)px\)\s*\{/.exec(css);
  if (!at) return null;
  let depth = 1;
  let i = at.index + at[0].length;
  const start = i;
  for (; i < css.length && depth > 0; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') depth -= 1;
  }
  return { max: Number(at[1]), body: css.slice(start, i - 1) };
}

const rule = (css: string, selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};

describe('rail heading row', () => {
  it('never wraps', () => {
    expect(rule(panel, '.railHeading')).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule(panel, '.railHeading')).not.toMatch(/flex-wrap:\s*wrap/);
  });
  it('lets the Sessions label shrink to an ellipsis first', () => {
    const label = rule(panel, '.railHeading strong');
    expect(label).toMatch(/min-width:\s*0/);
    expect(label).toMatch(/overflow:\s*hidden/);
    expect(label).toMatch(/text-overflow:\s*ellipsis/);
    expect(label).toMatch(/white-space:\s*nowrap/);
  });
  it('keeps every control at its own size', () => {
    expect(rule(panel, '.railHeading > :not(strong)')).toMatch(/flex:\s*none/);
  });
  it('makes 📞 a 28px square like the bell, its count a corner badge', () => {
    // Outranks .headerIconBtn's 32px (another module, which may load later).
    const btn = rule(voice, 'button.railCalls[data-tone]');
    expect(btn).toMatch(/width:\s*28px/);
    expect(btn).toMatch(/height:\s*28px/);
    expect(btn).toMatch(/padding:\s*0/);
    expect(rule(voice, '.railCallsCount')).toMatch(/position:\s*absolute/);
  });

  // The lead's decision (Dec 24 2026): "S…" at the default 230px is not acceptable. Below ~300px of rail, the View
  // trigger is its icon alone (28px, 44px on touch), so "Sessions" shows whole at 230; the ellipsis stays the last resort.
  it('makes the heading a size container, and the rail View trigger icon-only below ~300px of rail', () => {
    expect(rule(panel, '.railHeading')).toMatch(/container-type:\s*inline-size/);
    expect(rule(viewMenu, '.railViewIcon')).toMatch(/display:\s*none/);
    const narrow = containerBlock(viewMenu);
    expect(narrow).not.toBeNull();
    // The heading's content box: a 300px rail less its 8px padding each side shows the word; 264px and less, the icon.
    expect(narrow!.max).toBeGreaterThanOrEqual(264 - 16);
    expect(narrow!.max).toBeLessThan(300 - 16);
    expect(rule(narrow!.body, '.railViewWord,\n  .railViewWord + *')).toMatch(/display:\s*none/);
    expect(rule(narrow!.body, '.railViewIcon')).toMatch(/display:\s*inline-flex/);
    const square = rule(narrow!.body, '.railView > button[aria-haspopup]');
    expect(square).toMatch(/width:\s*28px/);
    expect(square).toMatch(/height:\s*28px/);
    expect(square).toMatch(/padding:\s*0/);
    expect(narrow!.body).toMatch(/@media \(pointer: coarse\)\s*\{[^}]*\.railView > button\[aria-haspopup\][^}]*width:\s*44px/);
  });
});
