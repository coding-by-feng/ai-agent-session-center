// UserCenter.test.tsx — Settings › Account (Dec 28 2026): who is signed in, every device in one list, and the pages
// under it, through the real Settings window. The server is a table of answers; each test reads what was sent to it.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Header from '@/components/layout/Header';
import CloudAccountButton from '@/components/resources/cloud/CloudAccountButton';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';
import SettingsPanel from '@/components/settings/SettingsPanel';
import { cloudApi, type AccountDevice } from '@/lib/cloudApi';
import { en } from '@/lib/i18n/en';
import { useLanguageStore } from '@/stores/languageStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import type { DevicePresence } from '@/types';
import type { CloudStatus } from '@/types/cloud';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'here' }));
vi.mock('@/components/layout/AttentionBell', () => ({ default: () => null }));
vi.mock('@/components/layout/MemoryChip', () => ({ default: () => null }));
vi.mock('@/components/layout/CallAascButton', () => ({ default: () => null }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn(), default: () => null }));

const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BINDING = { backendOrigin: 'https://fixture.invalid', accountId: uuid(1), deviceId: uuid(2), deviceName: 'Studio Mac', generation: 1, accountEmail: 'you@example.com' };
const SIGNED_IN = { connection: BINDING, state: 'connected', lastError: null } as unknown as CloudStatus;
const SIGNED_OUT: CloudStatus = { connection: null, state: 'disconnected', lastError: null };

const onAccount = (n: number, name: string, over: Partial<AccountDevice> = {}): AccountDevice => ({
  id: uuid(n), name, kind: 'desktop', platform: 'mac', edition: 'full', appVersion: '2.10.143', createdAt: 0, lastUsedAt: Date.now(), current: false, ...over,
});
const phone = (id: string, over: object = {}) => ({
  id, label: id, platform: 'ios', status: 'active', confirmCode: null, createdAt: 1, approvedAt: 1, lastSeenAt: 1, online: false, fullControl: false, origin: 'code', ...over,
});

let phones: Array<{ id: string }>;
let replaced: string[];
let sent: Array<{ url: string; method: string; body: unknown }>;
let answers: Record<string, unknown>;
const writes = () => sent.filter((r) => r.method !== 'GET');

function presence(isLocal: boolean): void {
  act(() => usePresenceStore.setState({
    devices: [{ clientId: 'here', isLocal, label: 'Studio Mac', address: '::1', connections: 1, connectedAt: Date.now(), lastSeenAt: Date.now() } as DevicePresence],
    controllers: new Map(),
  }));
}

// Lazy chunk: loaded once up front, so no test's wait is spent on it.
beforeAll(async () => { await import('./UserCenter'); }, 30_000);

beforeEach(() => {
  localStorage.clear();
  presence(true);
  useUiStore.setState({ activeModal: null });
  phones = [];
  replaced = [];
  sent = [];
  answers = {
    '/api/auth/status': { passwordRequired: true, authenticated: true },
    '/api/sharing-default': { shareNewSessions: true },
    '/api/phone-secrets': { showSecretsOnPhones: false },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    sent.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === '/api/mobile/devices') return json(200, { success: true, data: { devices: phones, replaced, pairingOffered: true } });
    if (url.startsWith('/api/mobile/devices/')) {
      if (method === 'DELETE') phones = phones.filter((p) => !url.endsWith(encodeURIComponent(p.id)));
      return json(200, { success: true, data: {} });
    }
    if (url in answers) return json(200, method === 'GET' ? answers[url] : { success: true, ...(answers[url] as object), ...(JSON.parse(String(init?.body)) as object) });
    return json(404, { success: false, error: { code: 'not_found', message: 'Not found' } });
  }));
  vi.spyOn(cloudApi, 'status').mockResolvedValue(SIGNED_IN);
  vi.spyOn(cloudApi, 'accountDevices').mockResolvedValue({ devices: [onAccount(2, 'Studio Mac', { current: true }), onAccount(3, 'Travel MacBook')], unread: 0 });
});

afterEach(() => {
  act(() => {
    useUiStore.getState().closeModal();
    useLanguageStore.setState({ language: 'en', messages: en });
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openCenter(extra: React.ReactNode = null): Promise<HTMLElement> {
  render(<><Header /><SettingsPanel />{extra}</>);
  act(() => useUiStore.getState().openUserCenter());
  const dialog = await screen.findByRole('dialog', { name: 'Settings' });
  await within(dialog).findByRole('heading', { name: 'Devices' }, { timeout: 5000 });
  return dialog;
}
const press = (root: HTMLElement, name: string | RegExp) => fireEvent.click(within(root).getByRole('button', { name }));

describe('User Center — the account', () => {
  it('shows who is signed in, one list of devices, and the pages under it', async () => {
    phones = [phone('Pocket phone', { online: true, fullControl: true })];
    const dialog = await openCenter();
    expect(await within(dialog).findByText('you@example.com')).toBeInTheDocument();
    expect(await within(dialog).findByText('Travel MacBook')).toBeInTheDocument();
    expect(await within(dialog).findByText('Online now · Full control')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Studio Mac')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'This computer' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sync and data' })).toBeInTheDocument();
    // Taken out or shown only when something failed.
    expect(within(dialog).queryByRole('button', { name: /Refresh connection|Sync notes now|Clear my activity|Try again/ })).toBeNull();
    expect(dialog.textContent).not.toMatch(/http:\/\//);
  });

  it('Sign out… asks, then ends the sign-in at the account too', async () => {
    const signOut = vi.spyOn(cloudApi, 'signOut').mockResolvedValue({ status: SIGNED_OUT, signedOut: true });
    const others = vi.spyOn(cloudApi, 'signOutAccountDevice');
    const dialog = await openCenter();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Sign out…' }));
    expect(signOut).not.toHaveBeenCalled();
    press(within(dialog).getByRole('group', { name: 'Sign out of AASC Cloud?' }), 'Sign out');
    expect(await within(dialog).findByText('Not signed in')).toBeInTheDocument();
    expect(signOut).toHaveBeenCalledWith(expect.objectContaining({ deviceId: uuid(2) }));
    expect(others).not.toHaveBeenCalled();
  });

  it('can sign out every other device first, and stays signed in when one of them fails', async () => {
    const signOut = vi.spyOn(cloudApi, 'signOut').mockResolvedValue({ status: SIGNED_OUT, signedOut: true });
    const others = vi.spyOn(cloudApi, 'signOutAccountDevice').mockRejectedValueOnce(new Error('unreachable')).mockResolvedValue(undefined as never);
    const dialog = await openCenter();
    await within(dialog).findByText('Travel MacBook');
    press(dialog, 'Sign out…');
    const ask = within(dialog).getByRole('group', { name: 'Sign out of AASC Cloud?' });
    fireEvent.click(within(ask).getByRole('checkbox', { name: 'Sign out every other device too' }));
    press(ask, 'Sign out');
    expect(await within(ask).findByRole('alert')).toHaveTextContent('1 device couldn’t be signed out, so this computer stayed signed in.');
    expect(signOut).not.toHaveBeenCalled();
    press(ask, 'Sign out');
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(others.mock.calls.map(([id]) => id)).toEqual([uuid(3), uuid(3)]);
  });

  it('signed out: one way in, and this computer’s own devices and settings are still there', async () => {
    vi.spyOn(cloudApi, 'status').mockResolvedValue(SIGNED_OUT);
    phones = [phone('Sofa tablet')];
    const dialog = await openCenter();
    expect(await within(dialog).findByText('Not signed in')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: /sign in/i })).toHaveLength(1);
    expect(await within(dialog).findByText('Sofa tablet')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'This computer' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Sync and data' })).toBeNull();
    // Another service, or a one-use code: the other way in.
    press(dialog, 'Connect with a code');
    expect(await within(dialog).findByLabelText('One-use code')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('sign out first');
    expect(cloudApi.accountDevices).not.toHaveBeenCalled();
  });

  it('shares the page’s cloud session with ☁: one status read, not two', async () => {
    const onClose = vi.fn();
    await openCenter(<CloudSessionProvider><CloudAccountButton onClose={onClose} /></CloudSessionProvider>);
    expect(cloudApi.status).toHaveBeenCalledTimes(1);
    // Closed, the page reads again what it shows (AGENDA's sync label).
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('User Center — devices', () => {
  it('Remove… ends a phone’s pairing and its place on the account, after asking', async () => {
    const out = vi.spyOn(cloudApi, 'signOutAccountDevice').mockResolvedValue(undefined as never);
    vi.spyOn(cloudApi, 'accountDevices').mockResolvedValue({
      devices: [onAccount(2, 'Studio Mac', { current: true }), onAccount(5, 'Pocket phone', { kind: 'phone', platform: 'ios' })],
      unread: 0,
    });
    phones = [phone('Pocket phone', { accountDeviceId: uuid(5), origin: 'account' })];
    const dialog = await openCenter();
    await waitFor(() => expect(within(dialog).getAllByText('Pocket phone')).toHaveLength(1));
    press(dialog, 'Pocket phone');
    press(dialog, 'Remove…');
    expect(dialog).toHaveTextContent('It can’t connect to this computer any more.');
    expect(writes()).toEqual([]);
    press(dialog, 'Remove');
    await waitFor(() => expect(within(dialog).queryByText('Pocket phone')).toBeNull());
    expect(writes().map((r) => `${r.method} ${r.url}`)).toEqual(['DELETE /api/mobile/devices/Pocket%20phone']);
    // The server signs a paired phone out of the account itself; asking twice is harmless, asking for another is not.
    for (const [id] of out.mock.calls) expect(id).toBe(uuid(5));
  });

  it('says what a removal couldn’t end, even when that leaves no row to say it in', async () => {
    vi.spyOn(cloudApi, 'accountDevices').mockRejectedValue(new Error('offline'));
    vi.spyOn(cloudApi, 'signOutAccountDevice').mockRejectedValue(new Error('AASC Cloud can’t be reached.'));
    phones = [phone('Lost phone', { accountDeviceId: uuid(5), origin: 'account' })];
    const dialog = await openCenter();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Lost phone' }));
    press(dialog, 'Remove…');
    expect(dialog).toHaveTextContent('It can connect again if someone signs in to your account on it');
    press(dialog, 'Remove');
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Lost phone' })).toBeNull());
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Lost phone: not all of it was removed. AASC Cloud can’t be reached.');
  });

  it('asks before it cleans up old pairings', async () => {
    phones = [phone('Old phone'), phone('Pocket phone')];
    replaced = ['Old phone'];
    const dialog = await openCenter();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Clean up' }));
    expect(writes()).toEqual([]);
    press(dialog, 'Cancel');
    expect(within(dialog).getByRole('button', { name: 'Clean up' })).toHaveFocus();
    press(dialog, 'Clean up');
    press(dialog, 'Remove');
    await waitFor(() => expect(writes()).toHaveLength(1));
  });

  it('says what Full control grants before it is on', async () => {
    phones = [phone('Pocket phone')];
    const dialog = await openCenter();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Pocket phone' }));
    expect(within(dialog).getByRole('switch', { name: /Full control/ })).not.toBeChecked();
    expect(dialog).toHaveTextContent('run commands, change files and settings, and open projects you haven’t shared');
  });

  it('Back from Add a device returns to its button', async () => {
    const dialog = await openCenter();
    press(dialog, '+ Add a device');
    press(dialog, 'Account');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '+ Add a device' })).toHaveFocus());
  });

  it('Keep changes nothing and returns to Remove…', async () => {
    phones = [phone('Pocket phone')];
    const dialog = await openCenter();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Pocket phone' }));
    press(dialog, 'Remove…');
    press(dialog, /^(Keep|Cancel)/);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Remove…' })).toHaveFocus());
    expect(writes()).toEqual([]);
  });

  it('a device waiting for Allow is above the list, with its code', async () => {
    phones = [phone('Kitchen phone', { status: 'pending', confirmCode: '482913', approvedAt: null, createdAt: Date.now() })];
    const dialog = await openCenter();
    const allow = await within(dialog).findByRole('button', { name: /^Allow/ });
    expect(dialog).toHaveTextContent('482 913');
    expect(allow.compareDocumentPosition(within(dialog).getByRole('heading', { name: 'Devices' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(allow);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].url).toContain('Kitchen%20phone');
  });
});

describe('User Center — this computer', () => {
  async function thisComputer(): Promise<HTMLElement> {
    const dialog = await openCenter();
    press(dialog, 'This computer');
    await within(dialog).findByText('On. Every other device needs it.');
    return dialog;
  }

  it('Back returns to the row that was pressed', async () => {
    const dialog = await thisComputer();
    press(dialog, 'Account');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'This computer' })).toHaveFocus());
  });

  it('each on/off setting is a switch, and saves at once', async () => {
    const dialog = await thisComputer();
    const share = await within(dialog).findByRole('switch', { name: /Share new sessions/ });
    await waitFor(() => expect(share).toBeChecked());
    fireEvent.click(share);
    await waitFor(() => expect(writes()).toEqual([{ url: '/api/sharing-default', method: 'PUT', body: { shareNewSessions: false } }]));
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it('changes the password only when both new ones match', async () => {
    answers['/api/auth/password'] = {};
    const dialog = await thisComputer();
    press(dialog, 'Change');
    const type = (name: string, value: string) => fireEvent.change(within(dialog).getByLabelText(name), { target: { value } });
    type('Current password', 'fixture-Old-1!');
    type('New password', 'fixture-New-1!');
    type('New password again', 'fixture-New-2!');
    const form = within(dialog).getByLabelText('New password').closest('form')!;
    fireEvent.submit(form);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The two new passwords don’t match.');
    expect(writes()).toEqual([]);
    type('New password again', 'fixture-New-1!');
    fireEvent.submit(form);
    await waitFor(() => expect(writes()).toEqual([
      { url: '/api/auth/password', method: 'POST', body: { current: 'fixture-Old-1!', password: 'fixture-New-1!' } },
    ]));
  });
});

describe('User Center — around it', () => {
  it('Settings search finds what is on its pages', async () => {
    const dialog = await openCenter();
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'dashboard password' } });
    expect(await within(dialog).findByText('Dashboard password')).toBeVisible();
  });

  it('is in Chinese when the app is', async () => {
    const { default: zhCN } = await import('@/lib/i18n/zh-CN');
    act(() => useLanguageStore.setState({ language: 'zh-CN', messages: zhCN }));
    render(<SettingsPanel />);
    act(() => useUiStore.getState().openUserCenter());
    expect(await screen.findByRole('heading', { name: '设备' }, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '这台电脑' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/uc\.[a-z]/);
  });

  it('goes when this window turns out to be another device’s, which can change none of it', async () => {
    const dialog = await openCenter();
    expect(within(dialog).getByRole('tab', { name: 'ACCOUNT' })).toHaveAttribute('aria-selected', 'true');
    presence(false);
    expect(within(dialog).queryByRole('tab', { name: 'ACCOUNT' })).toBeNull();
    expect(within(dialog).queryByRole('heading', { name: 'Devices' })).toBeNull();
    expect(within(dialog).getByRole('tab', { name: 'APPEARANCE' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Escape closes Settings and gives focus back to its header button', async () => {
    render(<><Header /><SettingsPanel /></>);
    const button = screen.getByRole('button', { name: 'Settings and account' });
    fireEvent.click(button);
    await screen.findByRole('dialog', { name: 'Settings' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(useUiStore.getState().activeModal).toBeNull();
    expect(button).toHaveFocus();
  });
});
