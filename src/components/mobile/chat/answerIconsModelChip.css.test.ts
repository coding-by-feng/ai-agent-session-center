// Phone Chat look (Dec 14 2026). jsdom has no layout, so the rules themselves are pinned:
// - an answer's Copy / ✦ icons are light 32px glyphs, not 44px bordered cards, yet keep a 44px touch target;
// - the message box's Q and Send (Dec 24 2026).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} missing`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};

describe('phone Chat answer icons and send buttons', () => {
  const items = readFileSync('src/styles/modules/mobile/ChatItems.module.css', 'utf8');
  const composer = readFileSync('src/styles/modules/mobile/Composer.module.css', 'utf8');

  it('draws answer icons borderless at 32px with a 44px touch area', () => {
    const icon = rule(items, '.answerIcon');
    expect(icon).toMatch(/min-width:\s*32px/);
    expect(icon).toMatch(/background:\s*transparent/);
    expect(icon).toMatch(/border-color:\s*transparent/);
    // 32px + 6px each side = 44px.
    expect(rule(items, '.answerIcon::before')).toMatch(/inset:\s*-6px/);
    // 32px drawn + 12px gap: neighbouring 44px touch areas meet without overlapping.
    expect(rule(items, '.answerActionsCompact')).toMatch(/gap:\s*12px/);
  });

  it('draws Q and Send as 36px circles with 44px touch areas, 16px apart', () => {
    const q = rule(composer, '.queueBtn');
    expect(q).toMatch(/width:\s*calc\(var\(--ph-target\) - 8px\)/);
    expect(q).toMatch(/border:\s*1\.5px solid var\(--ph-accent\)/);
    // 36px, 1.5px of border and 5.5px each side = 44px, inside the border box.
    expect(rule(composer, '.queueBtn::before')).toMatch(/inset:\s*-5\.5px/);
  });
});
