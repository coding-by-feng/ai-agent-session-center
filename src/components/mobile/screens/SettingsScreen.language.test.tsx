// The phone's Language rows (More → Settings → Appearance): a tap switches this phone's UI.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import SettingsScreen from './SettingsScreen';
import { useLanguageStore } from '@/stores/languageStore';

describe('phone Settings → Language', () => {
  afterEach(async () => {
    await act(() => useLanguageStore.getState().setChoice('system'));
  });

  it('lists System and each language, and a tap translates the screen', async () => {
    render(<SettingsScreen page="appearance" />);
    expect(screen.getByRole('button', { name: 'Follow system (English), Selected' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '简体中文' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: '外观' })).toBeTruthy());
    expect(screen.getByRole('button', { name: '简体中文, 已选' })).toBeTruthy();
    expect(screen.getByText('语言 · Language')).toBeTruthy();
  });
});
