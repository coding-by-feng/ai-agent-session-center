// shortcutKeys.computerStep.test.ts — ⇧⌘[ / ⇧⌘] (Ctrl+Shift elsewhere) step the strip through All · This Mac · each
// other computer (plan Part B, Dec 19 2026), offered only where the devices switcher is.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { buildBindings, comboMatchesEvent, isMac, isTerminalPassThrough } from './shortcutKeys';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useShortcutStore } from '@/stores/shortcutStore';
import { useComputerFilterStore, useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useUiStore } from '@/stores/uiStore';
import type { RemoteComputer } from '@/types/electron';

function withAccountChannels(): void {
  window.electronAPI = { remotes: { accountMachines: () => Promise.resolve({ ok: true, data: { state: 'signed-out' } }) } } as unknown as typeof window.electronAPI;
}
const binding = (id: string) => buildBindings().find((b) => (b.actionId as string) === id);
const mod = isMac ? { metaKey: true } : { ctrlKey: true };
// What the browser reports for Shift+[ and Shift+]: the typed character changes, the physical key does not.
const press = (code: 'BracketLeft' | 'BracketRight') =>
  new KeyboardEvent('keydown', { key: code === 'BracketLeft' ? '{' : '}', code, shiftKey: true, bubbles: true, ...mod });

afterEach(() => {
  delete window.electronAPI;
  useShortcutStore.setState({ bindings: buildBindings() } as never);
});

describe('the computer step keys', () => {
  it('exist only where the devices switcher does', () => {
    expect(binding('nextComputer')).toBeUndefined();
    withAccountChannels();
    expect(binding('prevComputer')).toMatchObject({ label: 'Previous computer', section: 'Session Switch' });
    expect(binding('nextComputer')!.combo).toEqual({ key: ']', shiftKey: true, ...mod });
  });

  it('match the physical bracket with Shift held, and reach the app from a focused terminal', () => {
    withAccountChannels();
    expect(comboMatchesEvent(binding('nextComputer')!.combo, press('BracketRight'))).toBe(true);
    expect(comboMatchesEvent(binding('prevComputer')!.combo, press('BracketLeft'))).toBe(true);
    expect(comboMatchesEvent(binding('nextComputer')!.combo, press('BracketLeft'))).toBe(false);
    expect(isTerminalPassThrough(press('BracketRight'))).toBe(true);
  });
});

describe('pressing them', () => {
  const computer = (id: string, name: string): RemoteComputer => ({ id, name, status: 'active' } as RemoteComputer);

  beforeEach(() => {
    withAccountChannels();
    useShortcutStore.setState({ bindings: buildBindings() } as never);
    useUiStore.setState({ activeModal: null });
    useRemoteChecksStore.setState({ computers: [computer('mini', 'Mac mini'), computer('air', 'MacBook Air')] });
    useComputerFilterStore.setState({ filter: 'all' });
  });

  it('moves the strip forward and back through the computers, wrapping', () => {
    renderHook(() => useKeyboardShortcuts());
    document.dispatchEvent(press('BracketRight'));
    expect(useComputerFilterStore.getState().filter).toBe('local');
    document.dispatchEvent(press('BracketRight'));
    expect(useComputerFilterStore.getState().filter).toBe('computer:mini');
    document.dispatchEvent(press('BracketLeft'));
    document.dispatchEvent(press('BracketLeft'));
    document.dispatchEvent(press('BracketLeft'));
    expect(useComputerFilterStore.getState().filter).toBe('computer:air');
  });

  it('does nothing behind a dialog', () => {
    useUiStore.setState({ activeModal: 'settings' } as never);
    renderHook(() => useKeyboardShortcuts());
    document.dispatchEvent(press('BracketRight'));
    expect(useComputerFilterStore.getState().filter).toBe('all');
  });
});
