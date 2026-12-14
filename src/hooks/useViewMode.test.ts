import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useViewMode, VIEW_MODE_KEY } from './useViewMode';

beforeEach(() => localStorage.clear());

describe('useViewMode', () => {
  it('starts on the surface default, and remembers a pick per surface', () => {
    const prompts = renderHook(() => useViewMode('prompts', 'card'));
    expect(prompts.result.current[0]).toBe('card');
    act(() => prompts.result.current[1]('list'));
    expect(prompts.result.current[0]).toBe('list');
    expect(localStorage.getItem(VIEW_MODE_KEY('prompts'))).toBe('list');
    expect(renderHook(() => useViewMode('prompts', 'card')).result.current[0]).toBe('list');
    expect(renderHook(() => useViewMode('history', 'list')).result.current[0]).toBe('list');
  });

  it('ignores a stored value that is not a mode', () => {
    localStorage.setItem(VIEW_MODE_KEY('history'), 'grid');
    expect(renderHook(() => useViewMode('history', 'card')).result.current[0]).toBe('card');
  });
});
