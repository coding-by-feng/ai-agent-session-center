// DevicePresenceChip.test.tsx — the two behavior changes from this pass:
//  1. The chip no longer hides at devices.length <= 1 (it used to `return null`
//     there, which was the ONLY thing standing between a solo user and any way
//     to check what's connected or learn their own address for a phone to use).
//  2. Each device row now shows its address, normalized for display —
//     `req.socket.remoteAddress` is frequently an IPv4-mapped IPv6 form
//     (`::ffff:192.168.6.42`) or bare `::1`, neither of which reads as an IP.
import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import DevicePresenceChip from './DevicePresenceChip';
import { usePresenceStore } from '@/stores/presenceStore';
import type { DevicePresence } from '@/types';

vi.mock('@/lib/deviceIdentity', () => ({
  getClientId: () => 'me',
}));
vi.mock('@/components/ui/ToastContainer', () => ({
  showToast: vi.fn(),
}));

function device(overrides: Partial<DevicePresence>): DevicePresence {
  return {
    clientId: 'me',
    label: 'MacBook Pro',
    address: '::1',
    isLocal: true,
    connections: 1,
    connectedAt: Date.now(),
    lastSeenAt: Date.now(),
    ...overrides,
  };
}

function seed(devices: DevicePresence[]): void {
  usePresenceStore.setState({ devices, controllers: new Map() });
}

/** The chip and the panel read a few routes; each test needs an answer, or jsdom's fetch throws. */
function stubConfigFetch(localIP: string | null = '192.168.6.42') {
  const fetchMock = vi.fn().mockResolvedValue({
    json: async () => ({ localIP }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// The panel is a lazy chunk: loaded once up front, so no test's wait is spent on it.
beforeAll(async () => { await import('./DevicesPanel'); }, 30_000);

beforeEach(() => {
  seed([]);
  stubConfigFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('DevicePresenceChip — visible at any device count', () => {
  it('renders with exactly one device (the solo case this pass fixes)', () => {
    seed([device({ clientId: 'me', label: 'MacBook Pro' })]);
    render(<DevicePresenceChip />);
    // Previously this returned null entirely — nothing to query for. The
    // button's accessible name comes from its text content (icon + count), not
    // `title`, so that's what a real query has to match; `.title` is checked
    // separately below.
    expect(screen.getByRole('button')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('renders with zero devices (before presence has registered)', () => {
    seed([]);
    render(<DevicePresenceChip />);
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('renders with two devices, as before', () => {
    seed([
      device({ clientId: 'me', label: 'MacBook Pro' }),
      device({ clientId: 'phone', label: "Kason's iPhone", address: '192.168.6.42', isLocal: false }),
    ]);
    render(<DevicePresenceChip />);
    expect(screen.getByRole('button').title).toBe('2 devices connected');
    expect(screen.getByText('2')).toBeInTheDocument();
  });
});

describe('DevicePresenceChip — address display', () => {
  // The list of who is connected is what another device's panel shows.
  it('shows a remote LAN address unchanged', async () => {
    seed([
      device({ clientId: 'me', isLocal: false }),
      device({ clientId: 'phone', label: "Kason's iPhone", address: '192.168.6.42', isLocal: false }),
    ]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByText('192.168.6.42')).toBeInTheDocument());
  });

  it('strips the IPv4-mapped IPv6 prefix', async () => {
    seed([device({ clientId: 'me', isLocal: false, address: '::ffff:127.0.0.1' })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByText('127.0.0.1')).toBeInTheDocument());
    expect(screen.queryByText('::ffff:127.0.0.1')).not.toBeInTheDocument();
  });

  it('shows bare ::1 loopback as 127.0.0.1', async () => {
    seed([device({ clientId: 'me', isLocal: false, address: '::1' })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByText('127.0.0.1')).toBeInTheDocument());
  });

  it('shows a placeholder rather than a blank line when the address is empty', async () => {
    seed([device({ clientId: 'me', isLocal: false, address: '' })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByText('—')).toBeInTheDocument());
  });
});

describe('DevicePresenceChip — title pluralization', () => {
  it('is singular at exactly one device', () => {
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    expect(screen.getByRole('button').title).toBe('1 device connected');
  });

  it('is plural at zero and at two+', () => {
    seed([]);
    const { unmount } = render(<DevicePresenceChip />);
    expect(screen.getByRole('button').title).toBe('0 devices connected');
    unmount();

    seed([device({ clientId: 'a' }), device({ clientId: 'b' })]);
    render(<DevicePresenceChip />);
    expect(screen.getByRole('button').title).toBe('2 devices connected');
  });
});

/** The device icons drawn in an element, in order. */
const kinds = (el: HTMLElement) => [...el.querySelectorAll('svg[data-kind]')].map((svg) => svg.getAttribute('data-kind'));

describe('DevicePresenceChip — paired phones (Oct 22 2026)', () => {
  function stubPhones(devices: unknown[]) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (
      url === '/api/mobile/devices'
        ? new Response(JSON.stringify({ success: true, data: { devices, pairingOffered: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ localIP: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    )));
  }
  const phone = (id: string, online: boolean, status = 'active') => ({
    id, label: id, platform: 'ios', status, confirmCode: null, createdAt: 0, approvedAt: 1, lastSeenAt: 1, online,
  });

  it('counts paired phones next to the live devices, with the online ones in the title', async () => {
    stubPhones([phone('iPhone 13', true), phone('Android', false), phone('new', false, 'pending')]);
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    const chip = screen.getByRole('button');
    await waitFor(() => expect(chip).toHaveAttribute('title', '1 device connected · 2 paired phones (1 online)'));
    expect(chip).toHaveTextContent('1·2');
    expect(kinds(chip)).toEqual(['computer', 'phone']);
  });

  it('counts a paired iPad apart, with a tablet icon (Nov 2 2026)', async () => {
    stubPhones([phone('iPhone 17', false), phone('iPhone 13', false), phone('iPad', true)]);
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    const chip = screen.getByRole('button');
    await waitFor(() => expect(chip).toHaveAttribute('title', '1 device connected · 2 paired phones, 1 paired iPad (1 online)'));
    expect(chip).toHaveTextContent('1·21');
    expect(kinds(chip)).toEqual(['computer', 'phone', 'tablet']);
  });

  it('shows only the tablet when every handheld is one', async () => {
    stubPhones([phone('iPad', false)]);
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    const chip = screen.getByRole('button');
    await waitFor(() => expect(kinds(chip)).toEqual(['computer', 'tablet']));
  });

  it('Connected devices rows pick their icon by kind: this Mac, an iPad, a phone, a browser', async () => {
    stubPhones([]);
    seed([
      device({ clientId: 'mac', label: 'Mac · Desktop App' }),
      device({ clientId: 'me', label: 'Linux · Chrome', isLocal: false, address: '192.168.6.49' }),
      device({ clientId: 'a', label: 'Mac · AASC App', isLocal: false, address: '192.168.6.50' }),
      device({ clientId: 'b', label: 'iPhone · AASC App', isLocal: false, address: '192.168.6.51' }),
      device({ clientId: 'c', label: 'Windows · Chrome', isLocal: false, address: '192.168.6.52' }),
    ]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    const row = async (label: string) => (await screen.findByText(label)).closest('li') as HTMLElement;
    expect(kinds(await row('Mac · Desktop App'))).toEqual(['computer']);
    expect(kinds(await row('Mac · AASC App'))).toEqual(['tablet']);
    expect(kinds(await row('iPhone · AASC App'))).toEqual(['phone']);
    expect(kinds(await row('Windows · Chrome'))).toEqual(['computer']);
  });

  it('shows no phone part when no phone is paired', async () => {
    stubPhones([]);
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.getByRole('button')).toHaveAttribute('title', '1 device connected');
    expect(kinds(screen.getByRole('button'))).toEqual(['computer']);
  });

  it('tells the owner when a phone joins through the AASC Cloud account, but not about ones already there (plan 17)', async () => {
    const { showToast } = await import('@/components/ui/ToastContainer');
    const account = (id: string) => ({ ...phone(id, true), origin: 'account', accountEmail: 'me@example.com' });
    let list: unknown[] = [account('Old Pixel')];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(
      JSON.stringify(url === '/api/mobile/devices' ? { success: true, data: { devices: list, pairingOffered: true } } : { localIP: null }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )));
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    await waitFor(() => expect(screen.getByRole('button').title).toContain('1 paired phone'));
    expect(showToast).not.toHaveBeenCalled();
    // The new phone opens its socket right after enrolling: a presence change re-reads the list.
    list = [account('Old Pixel'), account('New iPhone')];
    act(() => seed([device({ clientId: 'me' }), device({ clientId: 'new', label: 'iPhone · AASC App', isLocal: false })]));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'New iPhone connected through your AASC Cloud account (me@example.com)', 'info', expect.any(Number),
    ));
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('a remote device never asks for the Mac’s phones', () => {
    stubPhones([phone('iPhone 13', true)]);
    seed([device({ clientId: 'me', isLocal: false })]);
    render(<DevicePresenceChip />);
    expect(globalThis.fetch).not.toHaveBeenCalledWith('/api/mobile/devices', expect.anything());
    expect(kinds(screen.getByRole('button'))).toEqual(['computer']);
  });
});

describe('DevicePresenceChip — Remote computers (Oct 28 2026)', () => {
  const remotes = () => ({
    list: vi.fn().mockResolvedValue([]),
    check: vi.fn(),
    add: vi.fn(),
    open: vi.fn(),
    remove: vi.fn(),
    rename: vi.fn(),
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  it('shows the section in the desktop app on this machine', async () => {
    window.electronAPI = { remotes: remotes() } as unknown as typeof window.electronAPI;
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('region', { name: 'Remote computers' })).toBeInTheDocument();
  });

  it('leaves it out in a browser, in an app without the API, and on a remote device', async () => {
    seed([device({ clientId: 'me' })]);
    const { unmount } = render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('button', { name: '+ Add a device' });
    expect(screen.queryByRole('region', { name: 'Remote computers' })).toBeNull();
    unmount();

    window.electronAPI = {} as typeof window.electronAPI;
    const second = render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('region', { name: 'Remote computers' })).toBeNull();
    second.unmount();

    window.electronAPI = { remotes: remotes() } as unknown as typeof window.electronAPI;
    seed([device({ clientId: 'me', isLocal: false })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Connected devices')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Remote computers' })).toBeNull();
    // Nothing of this computer's is another device's to change.
    expect(screen.queryByRole('button', { name: /Add a device|Manage devices/ })).toBeNull();
  });

  it('a press inside a portaled row menu does not close the panel', async () => {
    seed([device({ clientId: 'me' })]);
    render(<DevicePresenceChip />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('dialog', { name: 'Connected devices' })).toBeInTheDocument();
    const popover = document.createElement('div');
    popover.setAttribute('data-menu-popover', '');
    const item = document.createElement('button');
    popover.appendChild(item);
    document.body.appendChild(popover);
    try {
      fireEvent.mouseDown(item);
      expect(screen.getByRole('dialog', { name: 'Connected devices' })).toBeInTheDocument();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole('dialog', { name: 'Connected devices' })).toBeNull();
    } finally {
      popover.remove();
    }
  });
});
