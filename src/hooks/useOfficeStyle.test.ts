import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settingsStore';
import { useOfficeStyle } from './useOfficeStyle';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); useSettingsStore.setState({ officeFestivals: false }); });

describe('useOfficeStyle', () => {
  it('reads the date when the festival switch is turned on, not at the next look ten minutes later', () => {
    vi.setSystemTime(new Date(2026, 5, 10, 12));
    useSettingsStore.setState({ officeStyle: 'studio', officeFestivals: false });
    const { result } = renderHook(() => useOfficeStyle());
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    act(() => useSettingsStore.setState({ officeFestivals: true }));
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toBe('christmas');
  });
});
