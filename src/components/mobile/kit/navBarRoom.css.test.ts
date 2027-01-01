// On a real iPhone (Jan 2 2027) a long session title left the 📞 and ⋯ buttons 21px each, pressed against the title
// and the screen edge. jsdom has no layout, so this pins the rules; the rendered check is by eye at 320 and 390px.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');
const css = read('src/styles/modules/mobile/NavBar.module.css').replace(/\/\*[\s\S]*?\*\//g, '');

describe('the phone bar keeps its buttons whole beside a long title', () => {
  it('never shrinks a button on either side', () => {
    expect(css).toMatch(/\.leading > \*,\s*\.trailing > \* \{[^}]*flex-shrink: 0/);
    expect(css).toMatch(/grid-template-columns: minmax\(max-content, 1fr\) minmax\(0, auto\) minmax\(max-content, 1fr\)/);
  });

  it('cuts the title instead', () => {
    expect(css).toMatch(/\.title \{[^}]*text-overflow: ellipsis/);
  });

  it('starts a session title at the left, where it gets the room that is left', () => {
    expect(css).toMatch(/\.bar\[data-title-start\] \{\s*grid-template-columns: auto minmax\(0, 1fr\) auto/);
    expect(read('src/components/mobile/screens/SessionScreen.tsx')).toMatch(/^\s*titleAtStart$/m);
  });
});
