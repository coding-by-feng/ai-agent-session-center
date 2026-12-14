// The Formatted view's sheets must paint above the session panel (Dec 8 2026). The composer's ＋, /, @, P,
// model and usage sheets portal to <body>, where TerminalReader.module.css sets their z-index tokens. At 40
// they opened under `.detailOverlay` (100): created, unseen and unclickable, so "the buttons do nothing".
// CSS only, so jsdom can't see it: this reads the stylesheets. The rendered check is e2e/terminalReader.spec.ts.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const css = (name: string) => readFileSync(join(__dirname, '..', '..', 'styles', 'modules', name), 'utf8');

function token(source: string, name: string): number {
  const m = source.match(new RegExp(`${name}:\\s*(\\d+)`));
  if (!m) throw new Error(`${name} not declared`);
  return Number(m[1]);
}

const reader = css('TerminalReader.module.css');
const overlayZ = Number(css('DetailPanel.module.css').match(/\.detailOverlay\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
/** The full-screen terminal portal and the loading overlays (DetailPanel.module.css, DesktopCallPanel.module.css). */
const FULL_SCREEN_Z = 10000;

describe('Formatted view sheet layers', () => {
  it('reads the session panel overlay z-index', () => expect(overlayZ).toBeGreaterThan(0));

  for (const name of ['--ph-z-sheet', '--ph-z-menu', '--ph-z-toast']) {
    it(`${name} is above the session panel and a full-screen terminal`, () => {
      expect(token(reader, name)).toBeGreaterThan(overlayZ);
      expect(token(reader, name)).toBeGreaterThan(FULL_SCREEN_Z);
    });
  }

  it('a menu opened from a sheet stays above it', () =>
    expect(token(reader, '--ph-z-menu')).toBeGreaterThan(token(reader, '--ph-z-sheet')));
});
