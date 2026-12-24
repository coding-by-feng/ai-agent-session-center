// Many calls (Dec 24 2026: no cap, one live and any number paused). The focus panel's In a call group must stay
// readable with ten: cards keep their own height (a tall live card with its tree no longer stretches its row of
// short paused cards), and a narrow window shows two cards a row, a card with a tree taking the whole row.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'src/styles/modules/CallFocus.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (src: string, selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...src.matchAll(new RegExp(`(?:^|[}{])\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};
const narrow = /@media \(max-width: 560px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

describe('the focus panel with many calls', () => {
  it('cards keep their own height in a row', () => {
    expect(rule(css, '.avatars')).toMatch(/align-items:\s*start/);
  });
  it('a narrow window: two cards a row; a card with a tree takes the whole row', () => {
    expect(rule(narrow, '.avatars')).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(rule(narrow, '.avatarCell[data-has-tree]')).toMatch(/grid-column:\s*1\s*\/\s*-1/);
  });
});
