// The one-line quick add: `!priority`, `#tag` and `^date` come out of the text; anything else stays in the title.
import { describe, it, expect } from 'vitest';
import { parseQuickAdd } from './agendaQuickAdd';

const NOW = new Date(2026, 11, 1, 12); // Tue 1 Dec 2026, local
const parse = (s: string) => parseQuickAdd(s, NOW);

describe('parseQuickAdd', () => {
  it('reads every token and leaves the title', () => {
    expect(parse('Renew cert !high #ops ^fri')).toEqual({ title: 'Renew cert', priority: 'high', tags: ['ops'], dueDate: '2026-12-04' });
  });
  it('defaults to medium, no tags, no date', () => {
    expect(parse('  Buy milk ')).toEqual({ title: 'Buy milk', priority: 'medium', tags: [], dueDate: undefined });
  });
  it.each([['^today', '2026-12-01'], ['^tomorrow', '2026-12-02'], ['^tue', '2026-12-01'], ['^monday', '2026-12-07'], ['^+3d', '2026-12-04'], ['^+2w', '2026-12-15'], ['^2027-01-31', '2027-01-31']])('%s is %s', (token, date) => {
    expect(parse(`x ${token}`).dueDate).toBe(date);
  });
  it.each(['Fix issue #42', 'Wow !important', 'x ^2026-02-30', 'x ^someday', 'C# and 50!', 'see https://a.b/#frag', '2^10'])('keeps %s whole', (text) => {
    expect(parse(text)).toMatchObject({ title: text, priority: 'medium', tags: [], dueDate: undefined });
  });
  it('takes CJK tags, drops repeats in any case, and a backslash keeps a token as text', () => {
    expect(parse('整理 #工作 #Ops #ops \\#literal')).toMatchObject({ title: '整理 #literal', tags: ['工作', 'Ops'] });
  });
  it('a line of tokens alone has no title', () => {
    expect(parse('#ops !low').title).toBe('');
  });
  it('keeps tags past the server limit in the title', () => {
    const line = Array.from({ length: 21 }, (_, i) => `#t${i}a`).join(' ');
    expect(parse(line).tags).toHaveLength(20);
    expect(parse(line).title).toBe('#t20a');
  });
});
