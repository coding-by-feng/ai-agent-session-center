// shellComputers.counts.test.ts — Dec 19 2026: the phone app's list carries each computer's needs-you count, and
// the app hands a kept page the list again as an `aasc-computers` event.
import { describe, it, expect, afterEach } from 'vitest';
import { onShellComputers, parseShellComputers, SHELL_COMPUTERS_EVENT, type ShellComputer } from './shellComputers';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

afterEach(() => sessionStorage.clear());

describe('needs-you counts in the app’s list', () => {
  it('keeps a whole, non-negative count and caps it; drops anything else', () => {
    const list = parseShellComputers(JSON.stringify([
      { id: A, name: 'Mac', current: true, needsYou: 2 },
      { id: B, name: 'Mini', needsYou: 5000 },
    ]));
    expect(list?.map((c) => c.needsYou)).toEqual([2, 999]);
    for (const bad of [-1, 1.5, '3', null]) {
      const l = parseShellComputers(JSON.stringify([{ id: A, name: 'Mac', current: true, needsYou: bad }, { id: B, name: 'Mini' }]));
      expect(l?.[0]).toEqual({ id: A, name: 'Mac', current: true });
    }
  });

  it('follows the list sent again, stores it, and ignores a detail that isn’t one', () => {
    const got: ShellComputer[][] = [];
    const off = onShellComputers((l) => got.push(l));
    window.dispatchEvent(new CustomEvent(SHELL_COMPUTERS_EVENT, { detail: '{"not":"a list"}' }));
    window.dispatchEvent(new CustomEvent(SHELL_COMPUTERS_EVENT, { detail: { id: A } }));
    window.dispatchEvent(new CustomEvent(SHELL_COMPUTERS_EVENT, {
      detail: JSON.stringify([{ id: A, name: 'Mac', current: true }, { id: B, name: 'Mini', needsYou: 1 }]),
    }));
    off();
    window.dispatchEvent(new CustomEvent(SHELL_COMPUTERS_EVENT, { detail: JSON.stringify([{ id: A, name: 'X', current: true }, { id: B, name: 'Y' }]) }));
    expect(got).toHaveLength(1);
    expect(got[0][1]).toEqual({ id: B, name: 'Mini', current: false, needsYou: 1 });
    expect(JSON.parse(sessionStorage.getItem('aasc.shellComputers') ?? 'null')[1].needsYou).toBe(1);
  });
});
