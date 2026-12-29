import { describe, expect, it } from 'vitest';
import { FESTIVAL_TABLE_YEARS, festivalStyleOn, resolveOfficeStyle } from './festivals';
import { OFFICE_STYLE_IDS } from './styles';

const on = (y: number, m: number, d: number, h = 12) => festivalStyleOn(new Date(y, m - 1, d, h));

describe('festivalStyleOn', () => {
  it('knows the moon festivals from the table', () => {
    expect(on(2026, 2, 17)).toBe('lunar');
    expect(on(2027, 2, 6)).toBe('lunar');
    expect(on(2026, 3, 20)).toBe('eid');
    expect(on(2026, 11, 8)).toBe('diwali');
    expect(on(2026, 9, 25)).toBe('midautumn');
    expect(on(2035, 9, 16)).toBe('midautumn');
  });
  it('knows the fixed ones in any year, first and last minute included', () => {
    expect(on(2026, 10, 31)).toBe('halloween');
    expect(on(2050, 12, 25)).toBe('christmas');
    expect(festivalStyleOn(new Date(2026, 11, 26, 23, 59))).toBe('christmas');
    expect(festivalStyleOn(new Date(2026, 11, 27, 0, 0))).toBeNull();
  });
  it('is quiet between festivals', () => {
    expect(on(2026, 7, 1)).toBeNull();
  });
  it('covers every year it says it covers', () => {
    const [from, to] = FESTIVAL_TABLE_YEARS;
    for (let y = from; y <= to; y += 1) {
      const seen = new Set<string | null>();
      for (let d = 1; d <= 366; d += 1) seen.add(festivalStyleOn(new Date(y, 0, d, 12)));
      for (const id of ['lunar', 'eid', 'diwali', 'midautumn', 'halloween', 'christmas']) expect(seen, `${id} ${y}`).toContain(id);
    }
    expect(on(to + 1, 9, 25)).toBeNull();
  });
});

describe('resolveOfficeStyle', () => {
  const day = new Date(2026, 11, 25, 12);
  it('keeps the chosen style while the switch is off', () => {
    expect(resolveOfficeStyle('japan', false, day)).toBe('japan');
  });
  it('changes for the festival and back again with the switch on', () => {
    expect(resolveOfficeStyle('japan', true, day)).toBe('christmas');
    expect(resolveOfficeStyle('japan', true, new Date(2026, 6, 1))).toBe('japan');
  });
  it('falls back to the first style for a stored value it does not know', () => {
    expect(resolveOfficeStyle('gone', false, day)).toBe(OFFICE_STYLE_IDS[0]);
  });
});
