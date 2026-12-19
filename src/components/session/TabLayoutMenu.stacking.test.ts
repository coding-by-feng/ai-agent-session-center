/**
 * The PROJECT tab's layout menu must paint above the session panel it opens from (Dec 19 2026).
 *
 * TabLayoutMenu portals its menu to <body> with `position: fixed`. The panel it lives in sits in
 * `.detailOverlay` (`position: absolute`, z-index 100) in the root stacking context, so a menu
 * at z-index 60 opened behind the panel: the icon lit up, the menu was in the DOM, and nothing
 * showed, so the button looked dead. Portaled menus share one layer, `--z-portal-menu`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const STYLES = join(__dirname, '..', '..', 'styles');
const detailCss = readFileSync(join(STYLES, 'modules', 'DetailPanel.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const baseCss = readFileSync(join(STYLES, 'base.css'), 'utf8');

function ruleBody(css: string, selector: string): string {
  const m = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no ${selector} rule`);
  return m[1];
}

/** A rule's z-index as a number, resolving `var(--token, fallback)` through base.css. */
function zIndexOf(body: string): number {
  const raw = /z-index:\s*([^;]+);/.exec(body)?.[1].trim();
  if (!raw) throw new Error('no z-index');
  const v = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/.exec(raw);
  if (!v) return Number(raw);
  const declared = new RegExp(`${v[1]}:\\s*([^;]+);`).exec(baseCss)?.[1].trim();
  return Number(declared ?? v[2]);
}

describe('TabLayoutMenu stacking', () => {
  it('draws the menu above the session panel overlay', () => {
    const overlay = zIndexOf(ruleBody(detailCss, '.detailOverlay'));
    const menu = zIndexOf(ruleBody(detailCss, '.tabLayoutMenu'));
    expect(overlay).toBeGreaterThan(0);
    expect(menu).toBeGreaterThan(overlay);
  });

  it('uses the shared portal-menu layer, like the Menu primitive', () => {
    expect(ruleBody(detailCss, '.tabLayoutMenu')).toMatch(/z-index:\s*var\(--z-portal-menu/);
  });
});
