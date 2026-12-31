import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_WINDOW_COLOURS, parseWindowColours } from '../electron/windowColourRules.js';

const root = join(import.meta.dirname, '..');
const read = (file: string): string => readFileSync(join(root, file), 'utf8');

describe('window colours', () => {
  it('takes plain hex only: they reach BrowserWindow and a file:// page', () => {
    expect(parseWindowColours({ background: '#fff', text: '#14161A', accent: '#0a5fd6', extra: 1 })).toEqual({ background: '#fff', text: '#14161A', accent: '#0a5fd6' });
    for (const bad of ['red', '#12', '#ffff', 'url(x)', '#fff;}', 7, null, undefined]) {
      expect(parseWindowColours({ background: bad, text: '#000', accent: '#000' })).toBeNull();
    }
    expect(parseWindowColours(null)).toBeNull();
    expect(parseWindowColours('#fff')).toBeNull();
  });

  it('defaults to the default theme’s own colours', () => {
    const xp = read('src/styles/themes/windows-xp.css');
    expect(xp).toContain(`--bg-primary: ${DEFAULT_WINDOW_COLOURS.background};`);
    expect(xp).toContain(`--text-primary: ${DEFAULT_WINDOW_COLOURS.text};`);
    expect(xp).toContain(`--accent-cyan: ${DEFAULT_WINDOW_COLOURS.accent};`);
    expect(read('index.html')).toContain('<body data-theme="windows-xp">');
  });

  it('every theme writes the three as hex, or the app would refuse them', () => {
    const settings = read('src/stores/settingsStore.ts');
    const names = [...settings.matchAll(/\{ name: '([a-z-]+)', label:/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const css = read(name === 'command-center' ? 'src/styles/base.css' : `src/styles/themes/${name}.css`);
      const value = (token: string): string | undefined => new RegExp(`${token}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
      expect(parseWindowColours({ background: value('--bg-primary'), text: value('--text-primary'), accent: value('--accent-cyan') }), name).not.toBeNull();
    }
  });

  it('no window opens in a colour of its own', () => {
    for (const file of ['electron/main.ts', 'electron/remote/remoteWindow.ts']) {
      expect(read(file)).not.toMatch(/backgroundColor: '#/);
      expect(read(file)).toContain('backgroundColor: windowColours().background');
    }
  });

  it('the page puts the saved theme on before it paints, from a file its CSP allows', () => {
    const html = read('index.html');
    expect(html.indexOf('/theme-boot.js')).toBeGreaterThan(html.indexOf('<body'));
    expect(html.indexOf('/theme-boot.js')).toBeLessThan(html.indexOf('data-boot-mark'));
    expect(read('static/theme-boot.js')).toContain("'aasc.theme'");
    expect(read('src/lib/themeSync.ts')).toContain("'aasc.theme'");
  });
});
