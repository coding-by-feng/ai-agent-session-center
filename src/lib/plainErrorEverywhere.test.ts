// "Failed to fetch" is the browser talking, not AASC: 40 places printed it as it was (Jan 2 2027). Text that goes
// on a page passes through plainError; a toast does that by itself when the message is all it says.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
  f.isDirectory() ? files(join(dir, f.name)) : /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) ? [join(dir, f.name)] : []);

it('no page prints an error’s own words without plainError', () => {
  const raw = ['src/components', 'src/hooks', 'src/routes'].flatMap(files).flatMap((file) =>
    readFileSync(file, 'utf8').split('\n').flatMap((line, i) =>
      /(\w+) instanceof Error \? \1\.message/.test(line) && !/plainError\(|showToast\(\w+ instanceof|instanceof TypeError|\blog\.|console\./.test(line)
        ? [`${file}:${i + 1}`] : []));
  expect(raw).toEqual([]);
});
