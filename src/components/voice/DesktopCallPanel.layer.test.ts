import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = (name: string) => readFileSync(join(process.cwd(), 'src/styles/modules', name), 'utf8');
const zOf = (sheet: string, selector: string): number => {
  const m = new RegExp(`\\n${selector.replace('.', '\\.')}\\s*\\{[^}]*?z-index:\\s*(\\d+)`).exec(sheet);
  if (!m) throw new Error(`no z-index for ${selector}`);
  return Number(m[1]);
};

// Dec 5 2026: the call panel sat at z-index 30, under the header, the floating terminal and a full-screen terminal.
describe('the desktop call panel stays on top', () => {
  const call = css('DesktopCallPanel.module.css');
  const highestCovering = Math.max(
    ...[...css('FloatingTerminalPanel.module.css').matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])),
    ...[...css('Terminal.module.css').matchAll(/z-index:\s*(1000\d|10000)\b/g)].map((m) => Number(m[1])),
    ...[...css('BottomSheet.module.css').matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])),
    10001, // RestorePickerModal / workspace overlays
  );

  it.each(['.panel', '.bot'])('%s is above every panel and full-screen layer', (sel) => {
    expect(zOf(call, sel)).toBeGreaterThan(highestCovering);
  });

  it('leaves short-lived menus and pickers above it', () => {
    expect(zOf(call, '.panel')).toBeLessThan(10050);
  });
});
