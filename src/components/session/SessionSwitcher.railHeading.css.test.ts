// The rail heading `☑N « −  [List|Card] 📞N 🔔 View +` stays on one line down to the narrowest rail (Dec 24 2026): the user chose
// the compact + so this row never wraps, and the 📞N added that day wrapped VIEW and + below ~330px. The controls are the bell's 28px squares, 📞's count a corner badge like the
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
  // Dec 29 2026: the panel's Agenda, « and − took the place of the word "Sessions" in the wide layout.
  it('puts the panel buttons at the left end, the list\'s own at the right', () => {
    expect(rule(panel, '.railHeading')).toMatch(/justify-content:\s*flex-end/);
    expect(rule(panel, '.railHeading > .switcherPanelButtons')).toMatch(/margin:\s*0 auto 0 0/);
  });
  it('moves the open count to the Agenda icon\'s corner when the list is narrow', () => {
    const from = panel.search(/@container \(max-width: 265px\)/);
    expect(from).toBeGreaterThan(0);
    expect(rule(containerBlock(panel.slice(from))!.body, '.railHeading .switcherAgendaCount')).toMatch(/position:\s*absolute/);
  });
  it('moves the buttons exactly where the stylesheet gives the list its own column', () => {
    const query = /WIDE_RAIL_QUERY = '([^']+)'/.exec(read('src/components/session/DetailPanel.tsx'))![1];
    expect(panel).toContain(`@media ${query} {\n  .panelInnerLeft:has(> .switcherBarVertical > .sessionRail)`);
  });
  it('keeps every control at its own size', () => {
    expect(rule(panel, '.railHeading > *')).toMatch(/flex:\s*none/);
  });
  it('makes 📞 a 28px square like the bell, its count a corner badge', () => {
    // Outranks .headerIconBtn's 32px (another module, which may load later).
    const btn = rule(voice, 'button.railCalls[data-tone]');
    expect(btn).toMatch(/width:\s*28px/);
    expect(btn).toMatch(/height:\s*28px/);
    expect(btn).toMatch(/padding:\s*0/);
    expect(rule(voice, '.railCallsCount')).toMatch(/position:\s*absolute/);
  });

  // Dec 27 2026: List | Card joined the row. View is always its icon
  // alone (28px, 44px on touch), and a narrow rail draws only the look you can switch to.
  it('keeps View an icon, and draws one half of List | Card in a narrow rail', () => {
    expect(rule(panel, '.railHeading')).toMatch(/container-type:\s*inline-size/);
    const square = rule(viewMenu, '.railView > button[aria-haspopup]');
    expect(square).toMatch(/width:\s*28px/);
    expect(square).toMatch(/height:\s*28px/);
    expect(square).toMatch(/padding:\s*0/);
    expect(viewMenu).toMatch(/@media \(pointer: coarse\)\s*\{[^}]*\.railView > button\[aria-haspopup\][^}]*width:\s*44px/);
    const narrow = containerBlock(panel.slice(panel.indexOf('.railViewSwitch {')));
    expect(narrow).not.toBeNull();
    expect(narrow!.max).toBeGreaterThanOrEqual(264 - 16);
    expect(narrow!.max).toBeLessThan(300 - 16);
    expect(rule(narrow!.body, ".railViewSwitch [role='group'] > :has([aria-pressed='true'])")).toMatch(/display:\s*none/);
  });

  // The pin, Kill and Put down show on hover; were they to take space, a row would move under the pointer.
  it('shows a row\'s buttons without moving it: always placed, never display: none with a mouse', () => {
    const at = panel.indexOf('.switcherBarVertical .sessionTabPin:not(.pinned)');
    expect(panel.slice(at, panel.indexOf('}', at))).toMatch(/opacity:\s*0/);
    expect(panel).toMatch(/\.sessionTabPutDownHost:has\(\.sessionTabKillSlot, \.sessionTabPutDownSlot\):is\(:hover, :has\(:focus-visible\)\) \.railTime\s*\{\s*visibility:\s*hidden/);
  });
});
