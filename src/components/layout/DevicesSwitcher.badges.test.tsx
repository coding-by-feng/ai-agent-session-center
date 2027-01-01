// DevicesSwitcher.badges.test.tsx — the Switch part as a quick switcher (Nov 27 2026): each row's state, connection
// and counts as pills.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { buildBindings } from '@/lib/shortcutKeys';
import { useShortcutStore } from '@/stores/shortcutStore';
import { HERE, directoryOf, installWorld, linked, machine, offline, online, record, renderSwitcher, type World } from './DevicesSwitcher.fixtures';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

let world: World;

beforeEach(() => {
  world = installWorld();
  useShortcutStore.setState({ bindings: buildBindings() });
});

afterEach(() => {
  delete window.electronAPI;
  vi.clearAllMocks();
});

const tones = (row: HTMLElement) =>
  [...row.querySelectorAll('[data-tone]')].map((p) => `${p.getAttribute('data-tone')}:${p.textContent}`);
const rowOf = (name: string) => screen.getByText(name, { selector: 'span[title]' }).closest('li') as HTMLElement;

describe('DevicesSwitcher — row badges', () => {
  it('an account computer and a computer paired by link draw their state, connection and counts as pills', async () => {
    world.directory = directoryOf(HERE, machine({}), machine({ deviceId: 'd-vps', name: 'VPS' }));
    world.stored = [record({}), record({ id: 'r-vps', name: 'VPS', backendDeviceId: 'd-vps' }), linked()];
    world.answers = {
      'r-mini': online({ needsYou: 2 }),
      'r-vps': offline('no address answered'),
      'r-nuc': online({ via: 'public', sharedSessions: 0 }),
    };
    renderSwitcher();
    await screen.findByText('Online · Tailscale · 4 shared · 2 need you');
    expect(tones(rowOf('Mac mini'))).toEqual(['online:Online', 'neutral:Tailscale', 'neutral:4 shared', 'warn:2 need you']);
    await waitFor(() => expect(tones(rowOf('VPS'))).toEqual(['offline:Offline']));
    expect(within(rowOf('VPS')).queryByText('No address answered')).toBeNull();
    const link = rowOf(world.stored[2].name);
    expect(tones(link)).toEqual(['online:Online', 'neutral:Public IP', 'neutral:0 shared']);
  });

  it('an account computer never connected to says so in one grey pill', async () => {
    world.directory = directoryOf(HERE, machine({ deviceId: 'd-imac', name: 'Studio iMac' }));
    world.stored = [];
    renderSwitcher();
    await waitFor(() => expect(tones(rowOf('Studio iMac'))).toEqual(['checking:Not connected yet']));
  });
});

describe('DevicesSwitcher — its keys', () => {
  it('draws no line listing them', async () => {
    world.directory = directoryOf(HERE, machine({}));
    renderSwitcher();
    await screen.findByRole('region', { name: 'This computer' });
    expect(screen.queryByText(/closes$|show here/)).toBeNull();
  });
});
