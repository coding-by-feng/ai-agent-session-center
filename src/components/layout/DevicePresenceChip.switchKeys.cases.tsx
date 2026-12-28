// DevicePresenceChip.switchKeys.cases.tsx — the devices panel's Switch part from the keyboard (plan 18 §5.4), in
// Full AND Lite: where focus lands when the panel opens, Escape, and the `switchDevice` key (⇧⌘S / Ctrl+Shift+S),
// with the chip on screen and without it (a session panel hides the header, and the chip with it).
// Shared by DevicePresenceChip.switchKeys.test.tsx (Full) and DevicePresenceChip.switchKeys.lite.test.tsx.
// The panel without the Switch part is in DevicePresenceChip.keys.test.tsx.
import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import DevicePresenceChip from './DevicePresenceChip';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { DEVICES_SWITCH_EVENT } from '@/lib/devicesSwitcher';
import { buildBindings, isMac } from '@/lib/shortcutKeys';
import { usePresenceStore } from '@/stores/presenceStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { useUiStore } from '@/stores/uiStore';
import type { DevicePresence } from '@/types';
import { HERE, directoryOf, fleet, installWorld, linked, machine, type World } from './DevicesSwitcher.fixtures';

/** The `switchDevice` key as each platform reports it. */
const SWITCH_KEY = isMac ? { key: 's', shiftKey: true, metaKey: true } : { key: 'S', shiftKey: true, ctrlKey: true };

function device(overrides: Partial<DevicePresence>): DevicePresence {
  return { clientId: 'me', label: 'MacBook Pro', address: '::1', isLocal: true, connections: 1, connectedAt: Date.now(), lastSeenAt: Date.now(), ...overrides };
}

// The panel is a lazy chunk: loaded once up front, so no test's wait is spent on it.
beforeAll(async () => { await import('./DevicesPanel'); }, 30_000);

export function describeSwitchKeys(edition: 'Full' | 'Lite'): void {
  let world: World;

  beforeEach(() => {
    usePresenceStore.setState({ devices: [device({})], controllers: new Map() });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (url === '/api/mobile/devices') return json(200, { success: true, data: { devices: [], pairingOffered: true } });
      if (url === '/api/mobile/cloud-phones') return json(200, { success: true, data: { cloud: false } });
      return json(404, { error: 'Not found' });
    }));
    world = installWorld();
    world.directory = directoryOf(HERE, machine({}));
    world.stored = [linked()];
    // The bindings are built for the window: this one has the account channels, so it has the key.
    useShortcutStore.setState({ bindings: buildBindings() } as never);
    useUiStore.setState({ activeModal: null });
  });

  afterEach(() => {
    delete window.electronAPI;
    useShortcutStore.setState({ bindings: buildBindings() } as never);
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const chip = () => screen.getByRole('button', { name: /devices? connected/ });
  const fetched = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0] as string);

  async function openPanel(): Promise<HTMLElement> {
    fireEvent.click(chip());
    return screen.findByRole('dialog', { name: 'Connected devices' });
  }

  describe(`DevicePresenceChip — the Switch part from the keyboard (${edition})`, () => {
    const focused = () => document.activeElement as HTMLElement;
    const dialog = () => screen.queryByRole('dialog', { name: 'Connected devices' });
    const connect = () => screen.getByRole('button', { name: 'Connect Mac mini' });

    /** The chip beside something else that can hold focus, with the app's shortcut handler mounted as AppLayout mounts it. */
    function renderApp(chip = <DevicePresenceChip />) {
      renderHook(() => useKeyboardShortcuts());
      render(
        <MemoryRouter>
          <button type="button">Elsewhere</button>
          {chip}
        </MemoryRouter>,
      );
      const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
      elsewhere.focus();
      return elsewhere;
    }

    it('the chip’s tooltip names the key as bound now; its accessible name stays the device count (Nov 27 2026)', () => {
      renderApp();
      expect(chip().getAttribute('title')).toBe(`1 device connected · Switch computer ${isMac ? '⇧⌘S' : 'Ctrl+Shift+S'}`);
      expect(chip().getAttribute('aria-label')).toBe('1 device connected');
    });

    it('opening the panel moves focus into the switcher: the first row’s primary action', async () => {
      render(<MemoryRouter><DevicePresenceChip /></MemoryRouter>);
      chip().focus();
      await openPanel();
      await waitFor(() => expect(focused()).toBe(connect()));
    });

    it('Escape closes the panel and returns focus to the chip', async () => {
      render(<MemoryRouter><DevicePresenceChip /></MemoryRouter>);
      chip().focus();
      await openPanel();
      await waitFor(() => expect(focused()).toBe(connect()));
      fireEvent.keyDown(focused(), { key: 'Escape' });
      expect(dialog()).toBeNull();
      expect(focused()).toBe(chip());
    });

    it('an Escape the panel takes is the panel’s alone: the session panel behind it, listening on the window, never hears it', async () => {
      const heard: string[] = [];
      const listen = (e: KeyboardEvent) => heard.push(e.key);
      window.addEventListener('keydown', listen);
      try {
        render(<MemoryRouter><DevicePresenceChip /></MemoryRouter>);
        await openPanel();
        await waitFor(() => expect(focused()).toBe(connect()));
        fireEvent.keyDown(focused(), { key: 'ArrowDown' });
        fireEvent.keyDown(focused(), { key: 'Escape' });
        expect(dialog()).toBeNull();
        // With the panel closed, Escape is the page's again.
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(heard).toEqual(['ArrowDown', 'Escape']);
      } finally {
        window.removeEventListener('keydown', listen);
      }
    });

    it('the switchDevice key opens the panel with focus in it, and pressed again closes it, back where focus was', async () => {
      const elsewhere = renderApp();
      expect(fireEvent.keyDown(elsewhere, SWITCH_KEY)).toBe(false);
      expect(dialog()).toBeTruthy();
      await waitFor(() => expect(focused()).toBe(connect()));
      expect(fireEvent.keyDown(focused(), SWITCH_KEY)).toBe(false);
      expect(dialog()).toBeNull();
      expect(focused()).toBe(elsewhere);
    });

    it('takes focus out of what was typed in at once, before any row is drawn', async () => {
      const elsewhere = renderApp();
      fireEvent.keyDown(elsewhere, SWITCH_KEY);
      // The rows are not read yet: focus is on the panel itself, so the next key is the panel's, not a terminal's.
      expect(focused()).toBe(dialog());
      await waitFor(() => expect(focused()).toBe(connect()));
    });

    it('Escape after the key returns focus to where it was, not to the chip', async () => {
      const elsewhere = renderApp();
      fireEvent.keyDown(elsewhere, SWITCH_KEY);
      await waitFor(() => expect(focused()).toBe(connect()));
      fireEvent.keyDown(focused(), { key: 'Escape' });
      expect(dialog()).toBeNull();
      expect(focused()).toBe(elsewhere);
    });

    it('with the search field shown, focus goes to it, and the key pressed there closes the panel', async () => {
      fleet(world, ['Mac mini', 'Studio iMac', 'Office NUC', 'Build box', 'VPS Sydney', 'MacBook Air', 'Render node'], ['Lab PC', 'Garage Pi']);
      const elsewhere = renderApp();
      fireEvent.keyDown(elsewhere, SWITCH_KEY);
      const field = await screen.findByRole('textbox', { name: 'Search computers' });
      await waitFor(() => expect(focused()).toBe(field));
      expect(fireEvent.keyDown(field, SWITCH_KEY)).toBe(false);
      expect(dialog()).toBeNull();
      expect(focused()).toBe(elsewhere);
    });

    it('does nothing behind a dialog', () => {
      const elsewhere = renderApp();
      useUiStore.setState({ activeModal: 'settings' });
      fireEvent.keyDown(elsewhere, SWITCH_KEY);
      expect(dialog()).toBeNull();
      expect(focused()).toBe(elsewhere);
    });

    describe('with no chip on screen (a session panel hides the header)', () => {
      it('draws nothing and reads nothing until the key is pressed', async () => {
        renderApp(<DevicePresenceChip chipless />);
        expect(screen.queryByRole('button', { name: /devices? connected/ })).toBeNull();
        expect(dialog()).toBeNull();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fetched()).toEqual([]);
        expect(world.api.list).not.toHaveBeenCalled();
      });

      it('the key opens the panel under the window’s top right corner, with focus in it', async () => {
        const elsewhere = renderApp(<DevicePresenceChip chipless />);
        fireEvent.keyDown(elsewhere, SWITCH_KEY);
        const panel = dialog()!;
        expect(panel.style.width).toBe('360px');
        expect(panel.style.left).toBe(`${window.innerWidth - 360 - 8}px`);
        expect(panel.style.top).toBe('8px');
        await waitFor(() => expect(focused()).toBe(connect()));
      });

      it('Escape, or the key again, closes it and returns focus to where it was', async () => {
        const elsewhere = renderApp(<DevicePresenceChip chipless />);
        fireEvent.keyDown(elsewhere, SWITCH_KEY);
        await waitFor(() => expect(focused()).toBe(connect()));
        fireEvent.keyDown(focused(), { key: 'Escape' });
        expect(dialog()).toBeNull();
        expect(focused()).toBe(elsewhere);
        fireEvent.keyDown(elsewhere, SWITCH_KEY);
        await waitFor(() => expect(focused()).toBe(connect()));
        fireEvent.keyDown(focused(), SWITCH_KEY);
        expect(dialog()).toBeNull();
        expect(focused()).toBe(elsewhere);
      });

      it('a press outside closes it', async () => {
        const elsewhere = renderApp(<DevicePresenceChip chipless />);
        fireEvent.keyDown(elsewhere, SWITCH_KEY);
        expect(dialog()).toBeTruthy();
        fireEvent.mouseDown(elsewhere);
        expect(dialog()).toBeNull();
      });
    });

    it('the event alone is enough: whatever asks, the chip answers', async () => {
      render(<MemoryRouter><DevicePresenceChip /></MemoryRouter>);
      fireEvent(document, new CustomEvent(DEVICES_SWITCH_EVENT));
      expect(dialog()).toBeTruthy();
      fireEvent(document, new CustomEvent(DEVICES_SWITCH_EVENT));
      expect(dialog()).toBeNull();
    });
  });
}
