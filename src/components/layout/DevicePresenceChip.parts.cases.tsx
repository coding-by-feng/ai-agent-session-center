// DevicePresenceChip.parts.cases.tsx — the devices panel on this computer's own window (one list since Dec 28 2026), in
// Full AND Lite. Shared by DevicePresenceChip.parts.test.tsx (Full) and DevicePresenceChip.parts.lite.test.tsx
// (IS_LITE mocked true). Its old second part, This computer, is the User Center (UserCenter.test.tsx).
import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DevicePresenceChip from './DevicePresenceChip';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import type { DevicePresence } from '@/types';
import type { AccountDirectory } from '@/types/electron';
import { HERE, directoryOf, installWorld, linked, machine, type World } from './DevicesSwitcher.fixtures';

const SIGNED_OUT = 'Sign in to see your computers.';
const LITE_SIGNED_OUT = 'Sign in to AASC Cloud in the full AASC app to list your computers.';

function device(overrides: Partial<DevicePresence>): DevicePresence {
  return { clientId: 'me', label: 'MacBook Pro', address: '::1', isLocal: true, connections: 1, connectedAt: Date.now(), lastSeenAt: Date.now(), ...overrides };
}
const phone = (id: string, over: object = {}) => ({
  id, label: id, platform: 'ios', status: 'active', confirmCode: null, createdAt: 0, approvedAt: 1, lastSeenAt: 1, online: false, ...over,
});

// The panel is a lazy chunk: loaded once up front, so no test's wait is spent on it.
beforeAll(async () => { await import('./DevicesPanel'); }, 30_000);

export function describeParts(edition: 'Full' | 'Lite'): void {
  let world: World;
  let phones: unknown[];
  let posted: string[];

  beforeEach(() => {
    localStorage.clear();
    usePresenceStore.setState({ devices: [device({})], controllers: new Map() });
    useUiStore.setState({ activeModal: null });
    phones = [];
    posted = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST') posted.push(url);
      if (url === '/api/mobile/devices') return json(200, { success: true, data: { devices: phones, pairingOffered: true } });
      if (url.startsWith('/api/mobile/devices/')) return json(200, { success: true, data: {} });
      return json(404, { error: 'Not found' });
    }));
    world = installWorld();
    world.directory = directoryOf(HERE, machine({}));
    world.stored = [linked()];
  });

  afterEach(() => {
    delete window.electronAPI;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const closed = () => expect(screen.queryByRole('dialog', { name: 'Connected devices' })).toBeNull();
  const fetched = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0] as string);
  async function openPanel(): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole('button', { name: /devices? connected/ }));
    const panel = await screen.findByRole('dialog', { name: 'Connected devices' });
    await within(panel).findByRole('button', { name: '+ Add a device' });
    return panel;
  }

  describe(`DevicePresenceChip — the panel on this computer (${edition})`, () => {
    it('is one list: the computers, then the phones, then its two buttons, and no tabs or settings', async () => {
      phones = [phone('Pocket phone', { online: true, fullControl: true }), phone('Sofa tablet')];
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      expect(panel.style.width).toBe('360px');
      const order = [
        await within(panel).findByRole('region', { name: 'My computers' }),
        await within(panel).findByRole('region', { name: 'Paired by link' }),
        await within(panel).findByRole('region', { name: 'Phones' }),
        within(panel).getByRole('button', { name: '+ Add a device' }),
        within(panel).getByRole('button', { name: 'Manage devices…' }),
      ];
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(within(order[2]).getByText('1 of 2 online')).toBeTruthy();
      expect(within(order[2]).getByText('Online now · Full control')).toBeTruthy();
      expect(within(panel).queryByRole('tab')).toBeNull();
      expect(within(panel).queryByRole('switch')).toBeNull();
      expect(fetched()).not.toContain('/api/sharing-default');
      expect(fetched()).not.toContain('/api/config');
    });

    it('"Manage devices…" opens the User Center and closes the panel', async () => {
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      fireEvent.click(within(panel).getByRole('button', { name: 'Manage devices…' }));
      expect(useUiStore.getState()).toMatchObject({ activeModal: 'settings', settingsTab: 'account', userCenterView: 'home' });
      closed();
    });

    it('"+ Add a device" takes the lists’ place, and Back returns to its button', async () => {
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      fireEvent.click(within(panel).getByRole('button', { name: '+ Add a device' }));
      expect(await within(panel).findByRole('button', { name: 'Show a code' })).toBeTruthy();
      expect(within(panel).getByRole('textbox', { name: /pairing link/i })).toBeTruthy();
      expect(within(panel).queryByRole('region', { name: 'My computers' })).toBeNull();
      fireEvent.click(within(panel).getByRole('button', { name: 'Devices' }));
      const add = await within(panel).findByRole('button', { name: '+ Add a device' });
      await waitFor(() => expect(document.activeElement).toBe(add));
    });

    it('XClaude’s sign-in is under "+ Add a device"; signed in, its servers are in the list', async () => {
      const ask = vi.fn(async (action: string) => ({
        ok: true as const,
        data: action === 'status' ? { state: 'out' as const } : { state: 'ready' as const, workspaces: [{ id: 'abcdef12-0000-4000-8000-000000000000', name: 'VPS' }] },
      }));
      (window.electronAPI!.remotes as unknown as { xclaude: typeof ask }).xclaude = ask;
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      await waitFor(() => expect(ask).toHaveBeenCalledWith('status', undefined));
      expect(panel.textContent).not.toContain('XClaude');
      fireEvent.click(within(panel).getByRole('button', { name: '+ Add a device' }));
      ask.mockImplementation(async () => ({ ok: true as const, data: { state: 'ready' as const, workspaces: [{ id: 'abcdef12-0000-4000-8000-000000000000', name: 'VPS' }] } }));
      const signIn = await within(panel).findByRole('button', { name: 'Sign in with XClaude' });
      await waitFor(() => expect((signIn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(signIn);
      expect(await within(panel).findByRole('button', { name: 'Sign out of XClaude' })).toBeTruthy();
      fireEvent.click(within(panel).getByRole('button', { name: 'Devices' }));
      fireEvent.click(await within(panel).findByRole('button', { name: 'Open VPS abcdef12' }));
      await waitFor(() => expect(ask).toHaveBeenCalledWith('connect', 'abcdef12-0000-4000-8000-000000000000'));
      expect(within(panel).queryByRole('button', { name: /XClaude/ })).toBeNull();
    });

    it('a device waiting for Allow is first, with its code', async () => {
      phones = [phone('Kitchen phone', { status: 'pending', confirmCode: '482913', approvedAt: null, lastSeenAt: null, createdAt: Date.now() })];
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      const allow = await within(panel).findByRole('button', { name: /^Allow/ });
      expect(panel.textContent).toContain('482 913');
      const mine = await within(panel).findByRole('region', { name: 'My computers' });
      expect(allow.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(allow);
      await waitFor(() => expect(posted.some((url) => url.includes('Kitchen'))).toBe(true));
    });

    it('a press inside a row’s portaled ⋯ menu keeps the panel open', async () => {
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      fireEvent.click(await within(panel).findByRole('button', { name: 'More for Old NUC' }));
      const item = screen.getByRole('menuitem', { name: 'Rename' });
      fireEvent.mouseDown(item);
      fireEvent.click(item);
      expect(screen.getByRole('dialog', { name: 'Connected devices' })).toBeTruthy();
      expect(screen.getByRole('textbox', { name: 'Computer name' })).toBeTruthy();
    });

    it(edition === 'Full' ? 'signed out: "Sign in to AASC Cloud" opens the User Center' : 'signed out: says to use the full app, with no action', async () => {
      world.directory = { state: 'signed-out', machines: [] } satisfies AccountDirectory;
      render(<DevicePresenceChip />);
      const panel = await openPanel();
      expect(await within(panel).findByText(edition === 'Full' ? SIGNED_OUT : LITE_SIGNED_OUT)).toBeTruthy();
      const open = within(panel).queryByRole('button', { name: 'Sign in to AASC Cloud' });
      if (edition === 'Lite') {
        expect(open).toBeNull();
        return;
      }
      fireEvent.click(open!);
      expect(useUiStore.getState()).toMatchObject({ activeModal: 'settings', settingsTab: 'account' });
      closed();
    });
  });
}
