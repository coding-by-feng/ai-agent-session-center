// computerScope.test.ts — which computers the session strip shows, stepped from the keyboard (plan Part B, Dec 19 2026).
import { describe, it, expect } from 'vitest';
import { digitScope, scopeChoices, stepScope } from './computerScope';

const pc = (id: string, name: string, status: 'active' | 'pending' | 'revoked' = 'active') => ({ id, name, status });
const COMPUTERS = [pc('mini', 'Mac mini'), pc('wait', 'Pending Mac', 'pending'), pc('air', 'MacBook Air')];

describe('scopeChoices', () => {
  it('is All, This Mac, then each allowed computer in the listed order, with its needs-you count', () => {
    expect(scopeChoices(COMPUTERS, { mini: { needsYou: 2 }, air: { needsYou: null } })).toEqual([
      { filter: 'all', label: 'All', needsYou: 0 },
      { filter: 'local', label: 'This Mac', needsYou: 0 },
      { filter: 'computer:mini', label: 'Mac mini', needsYou: 2 },
      { filter: 'computer:air', label: 'MacBook Air', needsYou: 0 },
    ]);
  });
});

describe('stepScope', () => {
  it('steps forward and back through the choices, wrapping at both ends', () => {
    expect(stepScope('all', COMPUTERS, 1)).toBe('local');
    expect(stepScope('local', COMPUTERS, 1)).toBe('computer:mini');
    expect(stepScope('computer:air', COMPUTERS, 1)).toBe('all');
    expect(stepScope('all', COMPUTERS, -1)).toBe('computer:air');
  });

  it('starts from All when the filter names a computer no longer held', () => {
    expect(stepScope('computer:gone', COMPUTERS, 1)).toBe('local');
  });

  it('stays on All with no other computer', () => {
    expect(stepScope('all', [], 1)).toBe('all');
  });
});

describe('digitScope', () => {
  it('numbers the allowed computers from 1, skipping ones waiting for Allow', () => {
    expect(digitScope(1, COMPUTERS)).toBe('computer:mini');
    expect(digitScope(2, COMPUTERS)).toBe('computer:air');
    expect(digitScope(3, COMPUTERS)).toBeNull();
    expect(digitScope(0, COMPUTERS)).toBeNull();
  });
});
