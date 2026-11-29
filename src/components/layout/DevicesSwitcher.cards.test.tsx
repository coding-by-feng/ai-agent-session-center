// DevicesSwitcher.cards.test.tsx — the Switch part in the session strip's language (Nov 29 2026): computers are
// cards that open on a click, sections are frames that fold, and the search says how many match.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { SWITCHER_COLLAPSE_KEY } from '@/hooks/useSwitcherCollapse';
import { fleet, installWorld, linked, machine, directoryOf, HERE, offline, renderSwitcher, type World } from './DevicesSwitcher.fixtures';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

let world: World;

beforeEach(() => {
  localStorage.removeItem(SWITCHER_COLLAPSE_KEY);
  world = installWorld();
});

afterEach(() => {
  delete window.electronAPI;
  localStorage.removeItem(SWITCHER_COLLAPSE_KEY);
  vi.clearAllMocks();
});

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const region = (name: string) => screen.queryByRole('region', { name });
const cardOf = (name: string) => screen.getByTitle(name).closest('li') as HTMLLIElement;

async function ready(name: string): Promise<void> {
  await waitFor(() => expect(button(`Open ${name}`).disabled).toBe(false));
}

describe('DevicesSwitcher — cards', () => {
  it('opens a computer from a click anywhere on its card', async () => {
    fleet(world, ['Mac mini'], ['Old NUC']);
    renderSwitcher();
    await ready('Mac mini');
    await ready('Old NUC');
    fireEvent.click(cardOf('Mac mini'));
    expect(world.api.open).toHaveBeenCalledWith('r-0');
    fireEvent.click(screen.getByTitle('Old NUC'));
    expect(world.api.open).toHaveBeenCalledWith('l-0');
  });

  it('keeps Open as the card’s keyboard control, an icon with the full name', async () => {
    fleet(world, ['Mac mini']);
    renderSwitcher();
    await ready('Mac mini');
    expect(button('Open Mac mini').textContent).toBe('');
    fireEvent.click(button('Open Mac mini'));
    expect(world.api.open).toHaveBeenCalledTimes(1);
  });

  it('leaves a click on the ⋯ button to the menu', async () => {
    fleet(world, ['Mac mini']);
    renderSwitcher();
    await ready('Mac mini');
    fireEvent.click(button('More for Mac mini'));
    expect(world.api.open).not.toHaveBeenCalled();
  });

  it('does nothing on a click while the computer can’t be opened', async () => {
    world.stored = [linked({ status: 'revoked' })];
    renderSwitcher();
    await waitFor(() => expect(button('Open Old NUC').disabled).toBe(true));
    fireEvent.click(cardOf('Old NUC'));
    expect(world.api.open).not.toHaveBeenCalled();
  });

  it('holds an offline card back, and still tries it on a click, as Open does', async () => {
    fleet(world, ['Mac mini']);
    world.answers['r-0'] = offline();
    renderSwitcher();
    await waitFor(() => expect(cardOf('Mac mini').textContent).toContain('Offline'));
    expect(cardOf('Mac mini').className).toMatch(/cardDim/);
    fireEvent.click(cardOf('Mac mini'));
    expect(world.api.open).toHaveBeenCalledWith('r-0');
  });

  it('never connects on a stray click: Connect stays its own button', async () => {
    world.directory = directoryOf(HERE, machine({ deviceId: 'd-new', name: 'Studio iMac' }));
    renderSwitcher();
    await screen.findByRole('button', { name: 'Connect Studio iMac' });
    fireEvent.click(cardOf('Studio iMac'));
    expect(world.api.accountConnect).not.toHaveBeenCalled();
  });
});

describe('DevicesSwitcher — frames', () => {
  it('folds a frame from its toggle, keeps its count, and remembers the fold', async () => {
    fleet(world, ['Mac mini'], ['Old NUC']);
    const first = renderSwitcher();
    await ready('Mac mini');
    const mine = region('My computers')!;
    fireEvent.click(within(mine).getByRole('button', { name: 'Collapse My computers' }));
    expect(screen.queryByTitle('Mac mini')).toBeNull();
    expect(within(mine).getByText('1 of 1 online')).toBeTruthy();
    expect(within(mine).getByRole('button', { name: 'Expand My computers' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTitle('Old NUC')).toBeTruthy();

    first.unmount();
    renderSwitcher();
    await ready('Old NUC');
    expect(screen.queryByTitle('Mac mini')).toBeNull();
  });

  it('has no toggle on this computer’s frame', async () => {
    renderSwitcher();
    const here = await screen.findByRole('region', { name: 'This computer' });
    expect(within(here).queryByRole('button')).toBeNull();
  });

  it('unfolds a folded frame while a search matches in it, and counts the matches', async () => {
    localStorage.setItem(SWITCHER_COLLAPSE_KEY, JSON.stringify(['mine']));
    fleet(world, ['Mac mini', 'Studio iMac', 'Office NUC', 'Build box', 'VPS Sydney', 'MacBook Air'], ['Lab PC', 'Garage Pi']);
    renderSwitcher();
    await ready('Lab PC');
    expect(screen.queryByTitle('Mac mini')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search computers' }), { target: { value: 'mac' } });
    expect(screen.getByTitle('Mac mini')).toBeTruthy();
    expect(screen.getByTitle('MacBook Air')).toBeTruthy();
    expect(screen.queryByTitle('Lab PC')).toBeNull();
    // Mac mini, Studio iMac, MacBook Air.
    expect(screen.getByText('3/8')).toBeTruthy();
    expect(screen.getByText('3 of 8 computers match')).toBeTruthy();
  });
});
