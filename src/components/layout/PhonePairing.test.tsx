// PhonePairing.test.tsx — AASC-15: the desktop half of pairing a phone.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PhonePairing from './PhonePairing';
import type { PairedPhone } from '@/lib/mobilePairingApi';
import { qrSvg } from '@/lib/qrSvg';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

let phones: PairedPhone[] = [];
let offered = true;
let calls: Array<{ url: string; method: string }> = [];
/** What GET /api/mobile/cloud-phones answers (AASC-52), and what removing them leaves. */
let cloudPhones: { cloud: boolean; unlinked?: number };
let removal: { removed: number; failed: number };
/** What GET /api/mobile/pairing/addresses answers (Oct 28 2026); null = an older server (404). */
let addresses: { lan: string | null; tailnet: string | null; public: string | null } | null;
/** The bodies POST /api/mobile/pairing was sent. */
let pairingBodies: unknown[];
/** The bodies each approve was sent (undefined: none). */
let approveBodies: unknown[];
/** What GET /api/mobile/devices says a newer pairing replaced (Dec 20 2026), and the remove bodies sent. */
let replacedIds: string[];
let replacedRemoveBodies: unknown[];

function json(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: async () => body });
}

function phone(overrides: Partial<PairedPhone>): PairedPhone {
  return {
    id: 'p1', label: 'Kason iPhone', platform: 'ios', status: 'pending', confirmCode: '123456',
    createdAt: Date.now(), approvedAt: null, lastSeenAt: null, ...overrides,
  };
}

beforeEach(() => {
  phones = [];
  offered = true;
  calls = [];
  cloudPhones = { cloud: true, unlinked: 0 };
  removal = { removed: 0, failed: 0 };
  addresses = null;
  pairingBodies = [];
  approveBodies = [];
  replacedIds = [];
  replacedRemoveBodies = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (url === '/api/mobile/devices') {
      return json(200, { success: true, data: { devices: phones, pairingOffered: offered, replaced: replacedIds } });
    }
    if (url === '/api/mobile/devices/replaced/remove' && method === 'POST') {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      replacedRemoveBodies.push({ ids });
      phones = phones.filter((p) => !ids.includes(p.id));
      replacedIds = [];
      return json(200, { success: true, data: { removed: ids, kept: [] } });
    }
    if (url === '/api/mobile/cloud-phones') return json(200, { success: true, data: cloudPhones });
    if (url === '/api/mobile/cloud-phones/remove-unlinked' && method === 'POST') {
      cloudPhones = { cloud: true, unlinked: removal.failed };
      return json(200, { success: true, data: removal });
    }
    if (url === '/api/mobile/pairing/addresses') {
      return addresses ? json(200, { success: true, data: addresses }) : json(404, { error: 'Not found' });
    }
    if (url === '/api/mobile/pairing') {
      pairingBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return json(200, {
        success: true,
        data: { code: 'ABCDEFGHJK', expiresAt: Date.now() + 120_000, link: 'https://aasc.work/pair#v=2&mc=ABCDEFGHJK' },
      });
    }
    if (url.endsWith('/approve')) {
      const id = decodeURIComponent(url.split('/')[4] ?? '');
      const body = init?.body ? JSON.parse(String(init.body)) as { replaces?: string[] } : undefined;
      approveBodies.push(body);
      const replaced = body?.replaces ?? [];
      phones = phones
        .filter((p) => !replaced.includes(p.id))
        .map((p) => (p.id === id ? { ...p, status: 'active', confirmCode: null } : p));
      return json(200, { success: true, data: { device: phones.find((p) => p.id === id), replaced, skipped: [] } });
    }
    if (method === 'DELETE') { phones = []; return json(200, { success: true }); }
    if (method === 'PATCH') {
      const id = decodeURIComponent(url.split('/').pop() ?? '');
      const label = JSON.parse(String(init?.body)).label as string;
      phones = phones.map((p) => (p.id === id ? { ...p, label: label.trim() } : p));
      return json(200, { success: true, data: { device: phones.find((p) => p.id === id) } });
    }
    if (url.endsWith('/sign-out') && method === 'POST') return json(200, { success: true });
    return json(404, { error: 'Not found' });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PhonePairing', () => {
  it('starts with no phones and a Pair button', async () => {
    render(<PhonePairing />);
    expect(await screen.findByText('No phones or computers paired.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pair a phone or computer' })).toBeTruthy();
  });

  it('shows a QR, the code in two halves and a countdown after Pair', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
    expect(await screen.findByRole('img', { name: 'QR code to pair a phone' })).toBeTruthy();
    expect(screen.getByText('ABCDE-FGHJK')).toBeTruthy();
    expect(screen.getByText(/Expires in [12]:\d\d/)).toBeTruthy();
    // AASC-52: the QR never carries a backend code, so there is no "pair again for notifications" note.
    expect(screen.queryByText(/Notifications need the AASC backend/)).toBeNull();
    expect(calls.some((c) => c.url === '/api/mobile/pairing' && c.method === 'POST')).toBe(true);
  });

  it('names the section for phones and computers', async () => {
    render(<PhonePairing />);
    expect(await screen.findByRole('region', { name: 'Paired phones and computers' })).toBeTruthy();
    expect(screen.getByText('Phones & computers')).toBeTruthy();
  });

  it('copies the pairing link for a computer, and says "Copied" for 2 s', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
    expect(await screen.findByText(/paste this link into its AASC → Remote computers/)).toBeTruthy();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith('https://aasc.work/pair#v=2&mc=ABCDEFGHJK');
      await vi.advanceTimersByTimeAsync(1500);
      expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
      await vi.advanceTimersByTimeAsync(600);
      expect(await screen.findByRole('button', { name: 'Copy link' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so inline when the clipboard refuses the link', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
    expect(await screen.findByText(/Couldn’t copy the link/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });

  it('lists a paired computer with a computer icon, "Computer" and what a password sign-in may see', async () => {
    phones = [
      phone({ id: 'd1', label: 'Studio Mac', platform: 'desktop', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
    ];
    render(<PhonePairing />);
    const row = (await screen.findByText('Studio Mac')).closest('li') as HTMLElement;
    expect(row.querySelector('svg')?.getAttribute('data-kind')).toBe('computer');
    expect(screen.getByText('Computer · Shared sessions, like a password sign-in')).toBeTruthy();
    // The phone-only access paragraph is about phones.
    expect(screen.queryByText(/Paired phones and tablets can watch and drive/)).toBeNull();
  });

  it('asks before letting a pending computer in, with the same code check', async () => {
    phones = [phone({ id: 'd1', label: 'Studio Mac', platform: 'desktop', confirmCode: '654321' })];
    render(<PhonePairing />);
    expect((await screen.findByText(/^Allow .*\?$/)).textContent).toBe('Allow Studio Mac (Computer)?');
    expect(screen.getByText('654 321')).toBeTruthy();
    expect(screen.getByText(/Allow only if your computer shows the same code/)).toBeTruthy();
    // A computer gets a password sign-in's reach: the prompt says so before Allow.
    expect(screen.getByText(/can type into shared sessions’ terminals, like a password sign-in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices/d1/approve' && c.method === 'POST')).toBe(true));
  });

  it('always names a pending computer as one, whatever label it sent', async () => {
    // The redeemer picks both label and platform: a computer posing as a phone still reads "(Computer)".
    phones = [phone({ id: 'd2', label: 'Kason’s computer iPhone', platform: 'desktop', confirmCode: '111222' })];
    render(<PhonePairing />);
    expect((await screen.findByText(/^Allow .*\?$/)).textContent).toBe('Allow Kason’s computer iPhone (Computer)?');
  });

  it('a paired iPad gets a tablet icon, and a phone a phone icon (Nov 2 2026)', async () => {
    phones = [
      phone({ id: 't1', label: 'iPad', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
      phone({ id: 'p2', label: 'iPhone 17', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
      phone({ id: 't2', label: 'Kitchen tablet', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
    ];
    render(<PhonePairing />);
    const kind = async (name: string) => ((await screen.findByText(name)).closest('li') as HTMLElement).querySelector('svg')?.getAttribute('data-kind');
    expect(await kind('iPad')).toBe('tablet');
    expect(await kind('iPhone 17')).toBe('phone');
    expect(await kind('Kitchen tablet')).toBe('tablet');
    // An iOS tablet whose name doesn't say so is called an iPad, never an iPhone.
    expect(screen.getByText('iPad · shared sessions only')).toBeTruthy();
    expect(screen.getByText(/Paired phones and tablets can watch and drive/)).toBeTruthy();
  });

  it('asks about a pending iPad in iPad words', async () => {
    phones = [phone({ id: 't1', label: 'iPad', confirmCode: '654321' })];
    render(<PhonePairing />);
    expect((await screen.findByText(/^Allow .*\?$/)).textContent).toBe('Allow iPad?');
    expect(screen.getByText(/Code on the iPad/)).toBeTruthy();
    expect(screen.getByText(/Allow only if your iPad shows the same code/)).toBeTruthy();
  });

  it('shows no computer warning for a pending phone', async () => {
    phones = [phone({})];
    render(<PhonePairing />);
    await screen.findByText('123 456');
    expect(screen.queryByText(/like a password sign-in/)).toBeNull();
  });

  it('asks before letting a pending phone in, showing its confirmation code', async () => {
    phones = [phone({})];
    render(<PhonePairing />);
    expect(await screen.findByText('123 456')).toBeTruthy();
    expect(screen.getByText(/Allow only if your phone shows the same code/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices/p1/approve' && c.method === 'POST')).toBe(true));
    expect(await screen.findByText('Kason iPhone')).toBeTruthy();
  });

  describe('a phone pairing again (Nov 6 2026)', () => {
    const DAY = 86_400_000;
    const old = () => phone({
      id: 'old', label: 'iPhone 17', status: 'active', confirmCode: null,
      createdAt: Date.now() - 6 * DAY, approvedAt: Date.now() - 6 * DAY, lastSeenAt: Date.now() - 4 * DAY,
    });
    const fresh = () => phone({ id: 'new', label: 'iPhone 17' });

    it('offers to replace the older pairing, ticked, and Allow sends it', async () => {
      phones = [old(), fresh()];
      render(<PhonePairing />);
      const box = await screen.findByRole('checkbox', { name: /Replaces iPhone 17 · paired\s.* · last\sseen\s4d\sago/ });
      expect((box as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
      await waitFor(() => expect(approveBodies).toEqual([{ replaces: ['old'] }]));
      await waitFor(() => expect(screen.getAllByText('iPhone 17')).toHaveLength(1));
    });

    it('sends no replace when the box is unticked', async () => {
      phones = [old(), fresh()];
      render(<PhonePairing />);
      fireEvent.click(await screen.findByRole('checkbox', { name: /Replaces iPhone 17/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
      await waitFor(() => expect(approveBodies).toEqual([undefined]));
    });

    it('starts unticked when the older one is online: maybe a second phone with the same name', async () => {
      phones = [{ ...old(), online: true }, fresh()];
      render(<PhonePairing />);
      expect(((await screen.findByRole('checkbox', { name: /Replaces iPhone 17/ })) as HTMLInputElement).checked).toBe(false);
    });

    it('offers nothing when no paired phone has the same name', async () => {
      phones = [{ ...old(), label: 'iPad' }, fresh()];
      render(<PhonePairing />);
      await screen.findByText('123 456');
      expect(screen.queryByRole('checkbox', { name: /Replaces/ })).toBeNull();
    });
  });

  it('denies a pending phone', async () => {
    phones = [phone({})];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices/p1' && c.method === 'DELETE')).toBe(true));
  });

  it('revokes an approved phone only after a second click', async () => {
    phones = [phone({ status: 'active', confirmCode: null, lastSeenAt: Date.now() })];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke…' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices/p1' && c.method === 'DELETE')).toBe(true));
  });

  it('says what an approved phone may do here (AASC-28)', async () => {
    phones = [phone({ label: 'Work phone', status: 'active', confirmCode: null, lastSeenAt: Date.now(), access: 'sessions-only' })];
    render(<PhonePairing />);
    expect(await screen.findByText(/^iPhone · shared sessions only$/)).toBeTruthy();
    expect(screen.getByText(/can’t run other commands, change files or change this Mac’s settings/)).toBeTruthy();
  });

  // The name line already said "iPhone 13"; a meta line starting "iPhone ·"
  // under it repeated the word on every row.
  it('does not repeat the platform when the phone’s name already says it', async () => {
    phones = [
      phone({ id: 'p1', label: 'iPhone 13', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
      phone({ id: 'p2', label: 'Kason’s iPad', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
      phone({ id: 'p3', label: 'Pixel', platform: 'android', status: 'active', confirmCode: null, lastSeenAt: Date.now() }),
    ];
    render(<PhonePairing />);
    await screen.findByText('iPhone 13');
    const metas = screen.getAllByText(/shared sessions only$/).map((el) => el.textContent);
    expect(metas).toEqual([
      'shared sessions only',
      'shared sessions only',
      'Android · shared sessions only',
    ]);
  });

  it('asks "Allow iPhone 13?" without a repeated "(iPhone)"', async () => {
    phones = [phone({ label: 'iPhone 13' }), phone({ id: 'p2', label: 'Work phone' })];
    render(<PhonePairing />);
    const asks = (await screen.findAllByText(/^Allow .*\?$/)).map((el) => el.textContent);
    expect(asks).toEqual(['Allow iPhone 13?', 'Allow Work phone (iPhone)?']);
  });

  it('shows the server’s reason when pairing is refused (no password)', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/mobile/pairing'
      ? json(409, { error: 'Set a dashboard password first', code: 'PASSWORD_REQUIRED' })
      : json(200, { success: true, data: { devices: [], pairingOffered: true } }))));
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
    expect(await screen.findByText('Set a dashboard password first')).toBeTruthy();
  });

  it('before the phone app ships: nothing about phones when none are paired (AASC-30)', async () => {
    offered = false;
    const { container } = render(<PhonePairing />);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices')).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('button', { name: 'Pair a phone or computer' })).toBeNull();
  });

  it('before the phone app ships: phones paired before still list and can be revoked, with no Pair button', async () => {
    offered = false;
    phones = [phone({ status: 'active', confirmCode: null })];
    render(<PhonePairing />);
    expect(await screen.findByText('Kason iPhone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pair a phone or computer' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('a server that doesn’t say counts as not offered: no Pair button while unsure', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/mobile/devices'
      ? json(200, { success: true, data: { devices: [] } })
      : json(404, { error: 'Not found' }))));
    render(<PhonePairing />);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('button', { name: 'Pair a phone or computer' })).toBeNull();
  });
});

describe('cloud phone devices not linked to a paired phone (AASC-52)', () => {
  const active = () => phone({ status: 'active', confirmCode: null, lastSeenAt: Date.now() });

  it('says how many, and removes them only after a second click', async () => {
    phones = [active()];
    cloudPhones = { cloud: true, unlinked: 2 };
    removal = { removed: 2, failed: 0 };
    render(<PhonePairing />);
    expect(await screen.findByText('2 cloud phone devices aren’t linked to a paired phone.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }));
    expect(calls.some((c) => c.url === '/api/mobile/cloud-phones/remove-unlinked')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 2' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/cloud-phones/remove-unlinked' && c.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.queryByText(/aren’t linked to a paired phone/)).toBeNull());
    expect(screen.getByText('Kason iPhone')).toBeTruthy(); // the paired phone stays
  });

  it('says it in the singular, and what couldn’t be removed', async () => {
    phones = [active()];
    cloudPhones = { cloud: true, unlinked: 1 };
    removal = { removed: 0, failed: 1 };
    render(<PhonePairing />);
    expect(await screen.findByText('1 cloud phone device isn’t linked to a paired phone.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1' }));
    expect(await screen.findByText('1 couldn’t be removed. Try again later.')).toBeTruthy();
  });

  it('shows nothing when there are none, or no cloud connection', async () => {
    phones = [active()];
    render(<PhonePairing />);
    await screen.findByText('Kason iPhone');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/cloud-phones')).toBe(true));
    expect(screen.queryByText(/linked to a paired phone/)).toBeNull();
    cleanupAndRender({ cloud: false });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/mobile/cloud-phones')).toHaveLength(2));
    expect(screen.queryByText(/linked to a paired phone/)).toBeNull();
  });

  it('asks the cloud once when the panel opens, not on every 2-second refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      phones = [active()];
      render(<PhonePairing />);
      await screen.findByText('Kason iPhone');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls.filter((c) => c.url === '/api/mobile/devices').length).toBeGreaterThan(3);
      expect(calls.filter((c) => c.url === '/api/mobile/cloud-phones')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the line even with no phone paired and pairing not offered: they are leftovers', async () => {
    offered = false;
    cloudPhones = { cloud: true, unlinked: 3 };
    render(<PhonePairing />);
    expect(await screen.findByText('3 cloud phone devices aren’t linked to a paired phone.')).toBeTruthy();
  });
});

function cleanupAndRender(next: { cloud: boolean; unlinked?: number }) {
  document.body.replaceChildren();
  cloudPhones = next;
  render(<PhonePairing />);
}

describe('qrSvg', () => {
  it('encodes a pairing link into a square grid with a quiet zone', () => {
    const qr = qrSvg('https://aasc.work/pair#v=2&name=Mac&p=3333&mc=ABCDEFGHJK');
    expect(qr.size).toBeGreaterThanOrEqual(21 + 8);
    expect((qr.size - 8 - 17) % 4).toBe(0); // QR sizes are 17 + 4·version
    expect(qr.path).toMatch(/^M\d+ \d+h1v1h-1z/);
    // The quiet zone stays light: no module starts in the first 4 rows/columns.
    expect(qr.path).not.toMatch(/M[0-3] /);
  });
});

describe('loadPhonePairing', () => {
  it('reads an answer without a device list as no phones, not a crash', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json(200, { ok: true, success: true, data: [] })));
    const { loadPhonePairing } = await import('@/lib/mobilePairingApi');
    await expect(loadPhonePairing()).resolves.toEqual({ devices: [], pairingOffered: false, accountEnroll: null, replaced: [], pushStatus: null });
  });
});

describe('listPairedPhones (the header chip count)', () => {
  it('leaves out rows a newer pairing replaced (Dec 20 2026)', async () => {
    phones = [phone({ id: 'old', status: 'active' }), phone({ id: 'new', status: 'active' })];
    replacedIds = ['old'];
    const { listPairedPhones } = await import('@/lib/mobilePairingApi');
    expect((await listPairedPhones()).map((p) => p.id)).toEqual(['new']);
  });
});

describe('rename, sign out and when it was paired', () => {
  const active = (o: Partial<PairedPhone> = {}) =>
    phone({ status: 'active', confirmCode: null, lastSeenAt: Date.now(), approvedAt: new Date(2026, 9, 12).getTime(), ...o });

  it('says when an approved phone was paired', async () => {
    phones = [active()];
    render(<PhonePairing />);
    expect(await screen.findByText(/paired 12 Oct · last seen just now/)).toBeTruthy();
  });

  it('renames a phone in place: Enter saves, through PATCH', async () => {
    phones = [active()];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Kason iPhone' }));
    const input = screen.getByRole('textbox', { name: 'Phone name' }) as HTMLInputElement;
    expect(input.value).toBe('Kason iPhone');
    fireEvent.change(input, { target: { value: 'Work iPhone' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('Work iPhone')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Phone name' })).toBeNull();
    expect(calls.some((c) => c.url === '/api/mobile/devices/p1' && c.method === 'PATCH')).toBe(true);
  });

  it('Esc cancels a rename without a request', async () => {
    phones = [active()];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Kason iPhone' }));
    const input = screen.getByRole('textbox', { name: 'Phone name' });
    fireEvent.change(input, { target: { value: 'Other' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Phone name' })).toBeNull();
    expect(screen.getByText('Kason iPhone')).toBeTruthy();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('Esc in the name field never reaches the panel’s own Esc (it would close the device panel)', async () => {
    phones = [active()];
    const onDocKey = vi.fn();
    document.addEventListener('keydown', onDocKey);
    try {
      render(<PhonePairing />);
      fireEvent.click(await screen.findByRole('button', { name: 'Rename Kason iPhone' }));
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Phone name' }), { key: 'Escape' });
      expect(onDocKey).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onDocKey);
    }
  });

  it('Save is off for an empty or unchanged name, and Enter does nothing then', async () => {
    phones = [active()];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Kason iPhone' }));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const input = screen.getByRole('textbox', { name: 'Phone name' });
    fireEvent.change(input, { target: { value: '   ' } });
    expect(save.disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('signs a phone out through its own route, keeping it in the list', async () => {
    phones = [active()];
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out Kason iPhone' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/mobile/devices/p1/sign-out' && c.method === 'POST')).toBe(true));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(screen.getByText('Kason iPhone')).toBeTruthy();
  });
});

// Oct 28 2026: the link's addresses are chosen before Pair, and the card closes once its code was used.
describe('PhonePairing — choosing the link’s addresses', () => {
  beforeEach(() => {
    localStorage.clear();
    addresses = { lan: '192.168.4.20', tailnet: '100.74.194.86', public: '45.63.31.79' };
  });

  const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

  it('offers each address this computer has, with home network and Tailscale ticked', async () => {
    render(<PhonePairing />);
    expect((await screen.findByRole('checkbox', { name: /Home network/ }) as HTMLInputElement).checked).toBe(true);
    expect(box(/Tailscale/).checked).toBe(true);
    expect(box(/Public IP/).checked).toBe(false);
    expect(screen.getByText('45.63.31.79')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pair a phone or computer' }));
    await screen.findByRole('img', { name: 'QR code to pair a phone' });
    expect(pairingBodies).toEqual([{ include: ['lan', 'tailnet'] }]);
  });

  it('shows only the addresses that exist here', async () => {
    addresses = { lan: null, tailnet: '100.74.194.86', public: null };
    render(<PhonePairing />);
    await screen.findByRole('checkbox', { name: /Tailscale/ });
    expect(screen.queryByRole('checkbox', { name: /Home network/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Public IP/ })).toBeNull();
  });

  // Since Dec 24 2026 a public address is reached only over HTTPS by this computer's pin: encrypted, but open to the Internet.
  it('says a public address is encrypted but open to the Internet, and that a public-only link is for computers', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Public IP/ }));
    expect(screen.getByText(/Encrypted and checked against this computer’s certificate, but the port is open to the Internet/)).toBeTruthy();
    expect(screen.queryByText(/Unencrypted/)).toBeNull();
    expect(screen.queryByText(/computers only/)).toBeNull();
    fireEvent.click(box(/Home network/));
    fireEvent.click(box(/Tailscale/));
    expect(screen.getByText(/Phones can’t use this link: computers only/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pair a phone or computer' }));
    await screen.findByRole('img', { name: 'QR code to pair a phone' });
    expect(pairingBodies).toEqual([{ include: ['public'] }]);
  });

  it('keeps Pair off while nothing is ticked', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Home network/ }));
    fireEvent.click(box(/Tailscale/));
    expect((screen.getByRole('button', { name: 'Pair a phone or computer' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('remembers the choice on this computer', async () => {
    const first = render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Public IP/ }));
    first.unmount();
    render(<PhonePairing />);
    expect((await screen.findByRole('checkbox', { name: /Public IP/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('offers no choice to an older server, and asks for its usual link', async () => {
    addresses = null;
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
    await screen.findByRole('img', { name: 'QR code to pair a phone' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(pairingBodies).toEqual([{}]);
  });
});

describe('PhonePairing — the card closes once its code was used', () => {
  it('closes the QR when a new device appears, leaving its Allow prompt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<PhonePairing />);
      fireEvent.click(await screen.findByRole('button', { name: 'Pair a phone or computer' }));
      await screen.findByRole('img', { name: 'QR code to pair a phone' });
      phones = [phone({ id: 'd1', label: 'kason-mac', platform: 'desktop', confirmCode: '654321' })];
      await vi.advanceTimersByTimeAsync(2100);
      await waitFor(() => expect(screen.queryByRole('img', { name: 'QR code to pair a phone' })).toBeNull());
      expect(screen.getByText('kason-mac').closest('[role=alert]')?.textContent).toContain('Allow kason-mac (Computer)?');
      expect(screen.getByRole('button', { name: 'Pair a phone or computer' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the QR up for a device that was already waiting when it opened', async () => {
    phones = [phone({ id: 'old', label: 'Old iPhone' })];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<PhonePairing />);
      await screen.findByText('Old iPhone');
      fireEvent.click(screen.getByRole('button', { name: 'Pair a phone or computer' }));
      await screen.findByRole('img', { name: 'QR code to pair a phone' });
      await vi.advanceTimersByTimeAsync(4100);
      expect(screen.getByRole('img', { name: 'QR code to pair a phone' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('replaced pairings fold into one line (Dec 20 2026)', () => {
  const active = (id: string, label: string, o: Partial<PairedPhone> = {}) =>
    phone({ id, label, status: 'active', confirmCode: null, approvedAt: Date.now() - 30 * 86_400_000, lastSeenAt: Date.now(), ...o });

  beforeEach(() => {
    phones = [
      active('old13', 'iPhone 13'),
      active('old17', 'iPhone17'),
      active('now', 'iPhone', { origin: 'account', accountEmail: 'me@example.com' }),
      active('ipad', 'iPad', { origin: 'account', accountEmail: 'me@example.com' }),
    ];
    replacedIds = ['old13', 'old17'];
  });

  it('lists only the devices in use, and names the replaced ones on one line', async () => {
    render(<PhonePairing />);
    expect(await screen.findByText('2 older pairings, replaced by newer ones: iPhone 13, iPhone17')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rename iPhone 13' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename iPhone17' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename iPhone' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rename iPad' })).toBeTruthy();
  });

  it('asks once, then removes exactly the replaced rows and drops the line', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove 2' }));
    await waitFor(() => expect(replacedRemoveBodies).toEqual([{ ids: ['old13', 'old17'] }]));
    await waitFor(() => expect(screen.queryByText(/older pairings/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Rename iPhone' })).toBeTruthy();
    // Never the owner's Revoke: that signs an account phone out of AASC Cloud.
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('Keep closes the question and removes nothing', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.getByRole('button', { name: 'Remove…' })).toBeTruthy();
    expect(replacedRemoveBodies).toEqual([]);
  });

  it('shows no line when nothing is replaced', async () => {
    replacedIds = [];
    render(<PhonePairing />);
    expect(await screen.findByRole('button', { name: 'Rename iPhone 13' })).toBeTruthy();
    expect(screen.queryByText(/older pairing/)).toBeNull();
  });
});
