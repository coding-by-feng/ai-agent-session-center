// DevicesSwitcher.digits.test.tsx — 1–9 in the Switch panel (plan Part B, Dec 19 2026): each allowed computer has a
// number; pressing it shows that computer's sessions in this window's strip and closes the panel, instead of
// opening a window. Never while a text field has the key.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { useComputerFilterStore } from '@/stores/remoteChecksStore';
import { HERE, directoryOf, installWorld, linked, machine, record, renderSwitcher, type World } from './DevicesSwitcher.fixtures';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

let world: World;

beforeEach(() => {
  world = installWorld();
  useComputerFilterStore.setState({ filter: 'all' });
  world.directory = directoryOf(HERE, machine({}), machine({ deviceId: 'd-vps', name: 'VPS' }));
  world.stored = [record({ id: 'r-vps', name: 'VPS', backendDeviceId: 'd-vps' }), linked()];
});

afterEach(() => {
  delete window.electronAPI;
  vi.clearAllMocks();
});

const openButton = (name: string) => screen.getByRole('button', { name: `Open ${name}` }) as HTMLButtonElement;

describe('DevicesSwitcher — numbered computers', () => {
  it('numbers the allowed computers in the drawn order; one not connected gets none', async () => {
    renderSwitcher();
    await waitFor(() => expect(openButton('VPS').disabled).toBe(false));
    const digits = [...document.querySelectorAll('li kbd')].map((k) => [k.textContent, k.closest('li')?.textContent?.includes('VPS') ? 'VPS' : k.closest('li')?.textContent?.includes('Old NUC') ? 'Old NUC' : '?']);
    expect(digits).toEqual([['1', 'VPS'], ['2', 'Old NUC']]);
  });

  it('pressing a number shows that computer here and closes the panel', async () => {
    const onLeave = vi.fn();
    renderSwitcher(onLeave);
    await waitFor(() => expect(openButton('VPS').disabled).toBe(false));
    openButton('VPS').focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: '2' });
    expect(useComputerFilterStore.getState().filter).toBe('computer:r-nuc');
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(world.api.open).not.toHaveBeenCalled();
  });

  it('a number with no computer, or one with a modifier, does nothing', async () => {
    const onLeave = vi.fn();
    renderSwitcher(onLeave);
    await waitFor(() => expect(openButton('VPS').disabled).toBe(false));
    openButton('VPS').focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: '3' });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: '1', metaKey: true });
    expect(useComputerFilterStore.getState().filter).toBe('all');
    expect(onLeave).not.toHaveBeenCalled();
  });
});
