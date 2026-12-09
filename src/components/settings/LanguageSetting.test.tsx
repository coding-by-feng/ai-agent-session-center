// LanguageSetting.test.tsx — picking a language re-renders the shell in it, and the way back
// stays readable (the heading keeps "Language", each option is named in its own language).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('@/lib/deviceIdentity', () => ({
  getClientId: () => 'me',
  getClientLabel: () => 'Test Device',
}));

import LanguageSetting from './LanguageSetting';
import NavBar from '@/components/layout/NavBar';
import { useLanguageStore } from '@/stores/languageStore';

function renderBoth() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <NavBar />
      <LanguageSetting />
    </MemoryRouter>,
  );
}

describe('LanguageSetting', () => {
  beforeEach(async () => {
    await act(() => useLanguageStore.getState().setChoice('system'));
  });
  afterEach(async () => {
    await act(() => useLanguageStore.getState().setChoice('system'));
  });

  it('offers System plus each language in its own name', () => {
    renderBoth();
    const select = screen.getByRole('combobox', { name: 'Language' });
    const labels = [...(select as HTMLSelectElement).options].map((o) => o.text);
    expect(labels).toEqual(['Follow system (English)', 'English', '简体中文']);
  });

  it('switching to 简体中文 translates the nav and keeps "Language" in the heading', async () => {
    renderBoth();
    expect(screen.getByRole('link', { name: 'LIVE' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'zh-CN' } });
    await waitFor(() => expect(screen.getByRole('link', { name: '实时' })).toBeTruthy());
    expect(screen.getByRole('link', { name: '日程' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '语言 · Language' })).toBeTruthy();
    expect(document.documentElement.lang).toBe('zh-CN');

    fireEvent.change(screen.getByRole('combobox', { name: '语言 · Language' }), { target: { value: 'en' } });
    await waitFor(() => expect(screen.getByRole('link', { name: 'LIVE' })).toBeTruthy());
  });
});
