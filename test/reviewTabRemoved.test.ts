// reviewTabRemoved.test.ts — the REVIEW tab (every saved AI popup on one page, on the desktop and under a phone's More)
// was removed on Dec 30 2026. This fails if its page, route or links come back. The popups themselves stay, in each
// session's AI POPUPS tab: that tab and its storage are checked here too, so the removal can't take them along.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LIBRARY_PAGES } from '../src/lib/chat/morePages';
import { MORE_PAGES } from '../src/lib/chat/phoneRoutes';
import { editionProfile } from '../src/lib/edition';

const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the REVIEW tab stays removed', () => {
  const code = ['src', 'electron', 'mobile/shell/src'].flatMap((d) => sources(join(ROOT, d))).map((p) => [p.replace(`${ROOT}/`, ''), readFileSync(p, 'utf8')] as const);

  it('its files are gone', () => {
    for (const gone of [
      'src/routes/ReviewView.tsx', 'src/styles/modules/ReviewView.module.css', 'src/components/review',
      'src/components/mobile/views/PhoneReview.tsx', 'src/hooks/useReviewLog.ts', 'src/lib/reviewEntry.ts',
    ]) {
      expect(existsSync(join(ROOT, gone)), gone).toBe(false);
    }
  });

  it('no code names its modules, its route (written plainly or as a regex) or its nav label', () => {
    const re = /(?<!Daily)ReviewView|PhoneReview|useReviewLog|lib\/reviewEntry|components\/review\/|['"`]\/review(\?|['"`])|\\\/review\b|nav\.review/;
    expect(code.length).toBeGreaterThan(500);
    expect(code.filter(([, text]) => re.test(text)).map(([p]) => p)).toEqual([]);
  });

  it('no phone page and no edition lists it', () => {
    expect(MORE_PAGES as readonly string[]).not.toContain('review');
    expect(LIBRARY_PAGES.map((p) => p.title)).not.toContain('Review');
    for (const edition of ['full', 'lite', 'liteplus']) expect(editionProfile(edition).navRoutes).not.toContain('/review');
  });

  it('saved AI popups keep their tab and their storage', () => {
    expect(readFileSync(join(ROOT, 'src/components/session/DetailTabs.tsx'), 'utf8')).toContain("id: 'aiPopups'");
    expect(readFileSync(join(ROOT, 'src/lib/db.ts'), 'utf8')).toContain('translationLogs');
  });
});
