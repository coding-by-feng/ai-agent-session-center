// bootMark.test.ts — the page is never blank while the app starts (Dec 3 2026). index.html carries a static copy of
// the boot mark inside #root (shown until React's first render replaces it); it must stay there, and stay in step with
// src/components/ui/BootMark.tsx and BotLogo.tsx.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const logo = readFileSync(join(root, 'src/components/ui/BotLogo.tsx'), 'utf8');

describe('index.html boot mark', () => {
  it('sits inside #root, so the first paint is the mark and not an empty page', () => {
    const rootStart = html.indexOf('<div id="root">');
    expect(rootStart).toBeGreaterThan(-1);
    const mark = html.indexOf('data-boot-mark', rootStart);
    expect(mark).toBeGreaterThan(rootStart);
    expect(mark).toBeLessThan(html.indexOf('<script type="module"', rootStart));
    expect(html).toContain('role="status"');
    expect(html).toContain('Starting AASC…');
  });

  it('draws the same bot as BotLogo, and stills its ring for reduced motion', () => {
    expect(logo).toContain('viewBox="1.5 1 29 27.6"');
    expect(html).toContain('viewBox="1.5 1 29 27.6"');
    for (const shape of ['M13.4 20Q16 22.3 18.6 20', 'cx="16" cy="4.6"', 'x="4.8" y="8" width="22.4" height="19.4"']) {
      expect(html).toContain(shape);
      expect(logo).toContain(shape);
    }
    expect(html).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.aasc-boot-ring::before\s*\{\s*animation: none;/);
  });
});
