// SettingsFileSection.test.tsx — Settings ▸ ADVANCED ▸ Settings file (Dec 26 2026): export, import, reset.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: toast }));
import SettingsFileSection from './SettingsFileSection';
import { useSettingsStore } from '@/stores/settingsStore';

const persist = vi.fn(async () => {});
const initial = useSettingsStore.getState();
beforeEach(() => { toast.mockReset(); persist.mockClear(); useSettingsStore.setState({ persistSetting: persist, fontSize: 13 } as never); });
afterEach(() => { useSettingsStore.setState(initial, true); vi.unstubAllGlobals(); });

const choose = (text: string) =>
  fireEvent.change(screen.getByLabelText('Settings file to import'), { target: { files: [new File([text], 's.json', { type: 'application/json' })] } });

describe('SettingsFileSection', () => {
  it('imports a file without the settings that were removed: no old API key is saved again', async () => {
    render(<SettingsFileSection />);
    choose(JSON.stringify({ fontSize: 17, anthropicApiKey: 'sk-ant-x', openaiApiKey: 'sk-x', toastEnabled: false }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Settings imported', 'success'));
    expect(useSettingsStore.getState().fontSize).toBe(17);
    expect(persist.mock.calls.map((c) => (c as unknown[])[0])).toEqual(expect.arrayContaining(['fontSize']));
    expect(JSON.stringify(persist.mock.calls)).not.toMatch(/ApiKey|toastEnabled/);
  });

  it.each(['not json', '[1,2]', 'null'])('says so when the file is no settings file (%s)', async (text) => {
    render(<SettingsFileSection />);
    choose(text);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('Couldn’t read that file'), 'error'));
    expect(persist).not.toHaveBeenCalled();
  });

  it('exports settings only: no actions, no leftovers', async () => {
    let blob: Blob | null = null;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { blob = b; return 'blob:x'; }, revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<SettingsFileSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const text = await new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blob!); });
    const keys = Object.keys(JSON.parse(text) as object);
    expect(keys).toContain('themeName');
    expect(keys).not.toContain('autosaveVisible');
    expect(keys.some((k) => /ApiKey|^set[A-Z].*[a-z]$/.test(k) && k !== 'settingsSchemaVersion')).toBe(false);
    click.mockRestore();
  });

  it('asks before it resets; Cancel keeps everything', () => {
    const reset = vi.fn();
    useSettingsStore.setState({ resetDefaults: reset });
    render(<SettingsFileSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset…' }));
    expect(reset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset settings' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });
});
