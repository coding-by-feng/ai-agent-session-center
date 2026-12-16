/**
 * A floating box with a capped width must keep long unbroken text inside it (Dec 16 2026).
 *
 * A path, URL, id or hash has no break opportunity, so in a `max-width` box it runs past the
 * padding and the border: the project-path tooltip in the panel header painted
 * "/USERS/…/AGENT-" over its own right edge. Every `position: fixed | absolute` rule that sets
 * `max-width` must say what happens to such text: wrap it (`overflow-wrap` / `word-break`),
 * cut it (`text-overflow`, `overflow: hidden | auto`) or keep it on one line on purpose
 * (`white-space: nowrap`). `overflow-wrap: break-word` is the default choice: unlike `anywhere`
 * it does not shrink the box's min-content, so flex rows inside it keep their widths.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', 'src', 'styles');

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

const FLOATING = /position:\s*(fixed|absolute)/;
const CAPPED = /(^|[\s;])max-width\s*:/;
const HANDLED = /overflow-wrap|word-break|text-overflow|overflow(-x)?:\s*(hidden|auto|clip|scroll)|white-space:\s*nowrap/;

function unhandledRules(): string[] {
  const found: string[] = [];
  for (const file of cssFiles(ROOT)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = m[2];
      if (FLOATING.test(body) && CAPPED.test(body) && !HANDLED.test(body)) {
        found.push(`${relative(ROOT, file)} ${m[1].trim().split('\n').pop()}`);
      }
    }
  }
  return found;
}

describe('floating boxes keep long unbroken text inside their edges', () => {
  it('every fixed/absolute rule with a max-width says how long text wraps or is cut', () => {
    expect(unhandledRules()).toEqual([]);
  });

  it('the shared Tooltip wraps a long path rather than painting past its border', () => {
    const css = readFileSync(join(ROOT, 'modules', 'Tooltip.module.css'), 'utf8');
    const tooltip = /\.tooltip\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(tooltip).toMatch(/overflow-wrap:\s*break-word/);
  });
});
