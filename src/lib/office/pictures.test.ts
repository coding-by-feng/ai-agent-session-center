// @vitest-environment node
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OFFICE_STYLE_IDS, officeStylePicture } from './styles';

describe('the style menu pictures', () => {
  const files = OFFICE_STYLE_IDS.map((id) => join(process.cwd(), 'static', officeStylePicture(id)));
  it('there is one for every style, and together they stay small', () => {
    for (const file of files) expect(existsSync(file), file).toBe(true);
    expect(files.reduce((sum, file) => sum + statSync(file).size, 0)).toBeLessThan(300_000);
  });
});
