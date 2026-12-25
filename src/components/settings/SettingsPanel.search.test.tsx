// SettingsPanel.search.test.tsx — the Settings search (Dec 15 2026): every tab's matching sections, the rest hidden.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const { section } = vi.hoisted(() => ({
  // The panel finds sections by Settings.module.css's `section` class: the mocks use the same class.
  section: (title: string, body: string) => async () => {
    const styles = (await import('@/styles/modules/Settings.module.css')).default;
    return { default: () => <div className={styles.section}><h4>{title}</h4><p>{body}</p></div> };
  },
}));
vi.mock('@/components/ui/Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('./LanguageSetting', section('Language', 'English or 中文'));
vi.mock('./ThemeSettings', section('Theme', 'Pick a colour theme'));
vi.mock('./SoundSettings', section('Master Sound', 'Volume and alarms'));
vi.mock('./HookSettings', section('Queue', 'Send queued prompts when a session waits'));
vi.mock('./CentralSessionsSetting', section('Central sessions', 'Reach and grants'));
vi.mock('./TranslationSettings', section('Translation', 'Select text to translate'));
vi.mock('./ShortcutSettings', section('Shortcuts', 'Keyboard shortcuts for the queue'));

import SettingsPanel from './SettingsPanel';

const search = () => screen.getByRole('searchbox', { name: 'Search settings' });
const shown = (title: string) => {
  const h = screen.queryByText(title);
  return !!h && !h.closest('[hidden]');
};

beforeEach(() => { localStorage.clear(); });

describe('Settings search', () => {
  it('shows the tabs until something is typed', () => {
    render(<SettingsPanel />);
    expect(screen.getByText('Theme')).toBeTruthy();
    expect(screen.queryByText('Queue')).toBeNull();
  });

  it('lists every tab’s matching sections, hides the rest, and says how many', async () => {
    render(<SettingsPanel />);
    await act(async () => { fireEvent.change(search(), { target: { value: 'queue' } }); });
    expect(shown('Queue')).toBe(true);
    expect(shown('Shortcuts')).toBe(true);
    expect(shown('Theme')).toBe(false);
    expect(shown('Master Sound')).toBe(false);
    expect(screen.getByText('2 found')).toBeTruthy();
    // A tab with no match is hidden whole, its name included.
    expect(document.querySelector('[data-settings-tab="sound"]')).toHaveAttribute('hidden');
    expect(document.querySelector('[data-settings-tab="hooks"]')).not.toHaveAttribute('hidden');
  });

  it('says when nothing matches, and Esc clears the search back to the tabs', async () => {
    render(<SettingsPanel />);
    await act(async () => { fireEvent.change(search(), { target: { value: 'google tts' } }); });
    expect(screen.getByText('No settings match')).toBeTruthy();
    await act(async () => { fireEvent.keyDown(search(), { key: 'Escape' }); });
    expect(search()).toHaveValue('');
    expect(shown('Theme')).toBe(true);
  });
});
