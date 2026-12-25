// Settings ▸ ADVANCED ▸ Terminal history: two dropdowns, each with a box behind Custom…. Each value is clamped by the store and saved;
// a typed value survives the panel closing with Esc (Modal unmounts, no blur).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

import SettingsPanel from './SettingsPanel';
import { useUiStore } from '@/stores/uiStore';
import { useSettingsStore } from '@/stores/settingsStore';

vi.mock('./ThemeSettings', () => ({ default: () => null }));
vi.mock('./SoundSettings', () => ({ default: () => null }));
vi.mock('./HookSettings', () => ({ default: () => null }));
vi.mock('./AgentsSection', () => ({ default: () => null }));
vi.mock('./PowerMemorySection', () => ({ default: () => null }));
vi.mock('@/components/ui/Modal', () => ({
  default: ({ modalId, children }: { modalId: string; children: React.ReactNode }) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const activeModal = useUiStore((s) => s.activeModal);
    return activeModal === modalId ? <div role="dialog">{children}</div> : null;
  },
}));

const MB = 1024 * 1024;
const mbBox = () => screen.getByRole('spinbutton', { name: 'Restored after a reload, in megabytes' }) as HTMLInputElement;
const linesBox = () => screen.getByRole('spinbutton', { name: 'Kept while open, in lines' }) as HTMLInputElement;
const state = () => useSettingsStore.getState();

function openAdvanced() {
  useUiStore.setState({ activeModal: 'settings' });
  const view = render(<SettingsPanel />);
  fireEvent.click(screen.getByText('ADVANCED'));
  return view;
}

const pick = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: new RegExp(label) }));
  fireEvent.mouseDown(screen.getByRole('option', { name: option })); // Select picks on mousedown
};
const custom = () => { pick('Restored after a reload', 'Custom…'); pick('Kept while open', 'Custom…'); };

describe('Settings ▸ Terminal history', () => {
  let persist: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    persist = vi.fn(async () => {});
    useSettingsStore.setState({ terminalReplayBufferBytes: MB, terminalScrollbackLines: 5000, persistSetting: persist } as never);
  });

  it('the MB box commits on Enter, clamps to 0.25–32 and reverts junk', () => {
    openAdvanced();
    custom();
    fireEvent.change(mbBox(), { target: { value: '7.5' } });
    fireEvent.keyDown(mbBox(), { key: 'Enter' });
    fireEvent.blur(mbBox());
    expect(state().terminalReplayBufferBytes).toBe(7.5 * MB);
    expect(persist).toHaveBeenCalledWith('terminalReplayBufferBytes', 7.5 * MB);

    fireEvent.change(mbBox(), { target: { value: '500' } });
    fireEvent.blur(mbBox());
    expect(state().terminalReplayBufferBytes).toBe(32 * MB);
    expect(mbBox().value).toBe('32');

    fireEvent.change(mbBox(), { target: { value: '0' } });
    fireEvent.blur(mbBox());
    expect(state().terminalReplayBufferBytes).toBe(0.25 * MB);

    fireEvent.change(mbBox(), { target: { value: '' } });
    fireEvent.blur(mbBox());
    expect(state().terminalReplayBufferBytes).toBe(0.25 * MB);
    expect(mbBox().value).toBe('0.25');
  });

  it('each preset sets its amount, and its dropdown shows it with no box', () => {
    openAdvanced();
    for (const mb of [2, 5, 10, 20, 1]) {
      pick('Restored after a reload', `${mb} MB`);
      expect(state().terminalReplayBufferBytes).toBe(mb * MB);
      expect(screen.getByRole('combobox', { name: /Restored after a reload/ })).toHaveTextContent(`${mb} MB`);
    }
    for (const lines of [20000, 50000, 100000, 5000]) {
      pick('Kept while open', `${lines.toLocaleString()} lines`);
      expect(state().terminalScrollbackLines).toBe(lines);
    }
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });

  it('an amount that is no preset opens as Custom, with its box', () => {
    useSettingsStore.setState({ terminalReplayBufferBytes: 7.5 * MB });
    openAdvanced();
    expect(screen.getByRole('combobox', { name: /Restored after a reload/ })).toHaveTextContent('Custom…');
    expect(mbBox().value).toBe('7.5');
  });

  it('a preset picked over a half-typed box wins', () => {
    openAdvanced();
    custom();
    fireEvent.change(mbBox(), { target: { value: '9' } });
    fireEvent.blur(mbBox());
    pick('Restored after a reload', '5 MB');
    expect(state().terminalReplayBufferBytes).toBe(5 * MB);
  });

  it('the lines box commits, clamps to 1,000–200,000 and reverts junk', () => {
    openAdvanced();
    custom();
    fireEvent.change(linesBox(), { target: { value: '30000' } });
    fireEvent.blur(linesBox());
    expect(state().terminalScrollbackLines).toBe(30000);
    expect(persist).toHaveBeenCalledWith('terminalScrollbackLines', 30000);

    fireEvent.change(linesBox(), { target: { value: '10' } });
    fireEvent.blur(linesBox());
    expect(state().terminalScrollbackLines).toBe(1000);
    expect(linesBox().value).toBe('1000');

    fireEvent.change(linesBox(), { target: { value: '9999999' } });
    fireEvent.blur(linesBox());
    expect(state().terminalScrollbackLines).toBe(200000);

    fireEvent.change(linesBox(), { target: { value: 'abc' } });
    fireEvent.blur(linesBox());
    expect(state().terminalScrollbackLines).toBe(200000);
    expect(linesBox().value).toBe('200000');
  });

  it('a value typed but never blurred is kept when the panel closes (Esc unmounts it)', () => {
    openAdvanced();
    custom();
    fireEvent.change(mbBox(), { target: { value: '3' } });
    fireEvent.change(linesBox(), { target: { value: '40000' } });
    // Esc: the Modal closes by rendering nothing; the inputs never blur.
    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => useUiStore.setState({ activeModal: null }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state().terminalReplayBufferBytes).toBe(3 * MB);
    expect(state().terminalScrollbackLines).toBe(40000);
  });

  it('closing without typing writes nothing', () => {
    openAdvanced();
    act(() => useUiStore.setState({ activeModal: null }));
    expect(persist).not.toHaveBeenCalled();
  });
});
