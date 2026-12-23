// AccountSettings.test.tsx — Settings › Account (Dec 23 2026: the header's User Center moved into Settings).
// One header button opens Settings; the Account tab is there only on this Mac's own window (Full, not hosted),
// borrows RESOURCES' / AGENDA's cloud session, stays out of search, and its links leave Settings first.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import { cloudApi } from '@/lib/cloudApi';
import type { DevicePresence } from '@/types';
import Header from '@/components/layout/Header';
import SettingsPanel from './SettingsPanel';
import CloudAccountButton from '@/components/resources/cloud/CloudAccountButton';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'here' }));
vi.mock('@/components/layout/AttentionBell', () => ({ default: () => null }));
vi.mock('@/components/layout/MemoryChip', () => ({ default: () => null }));
vi.mock('@/components/layout/CallAascButton', () => ({ default: () => null }));
vi.mock('@/components/resources/cloud/CloudAccountPanel', () => ({ default: () => <div>Account contents</div> }));

function presence(isLocal?: boolean) {
  const devices = isLocal == null ? [] : [{ clientId: 'here', isLocal, label: 'Studio', connectedAt: Date.now() } as DevicePresence];
  act(() => usePresenceStore.setState({ devices, controllers: new Map() }));
}

const app = (extra: React.ReactNode = null) => render(<MemoryRouter><Header /><SettingsPanel />{extra}</MemoryRouter>);

async function openAccount() {
  fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));
  const dialog = await screen.findByRole('dialog', { name: 'Settings' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'ACCOUNT' }));
  await within(dialog).findByText('Account contents');
  return dialog;
}

beforeEach(() => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ state: 'disconnected', connection: null, lastError: null });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  presence();
  useUiStore.getState().closeModal();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('one header button: a plain gear until this Mac is confirmed, then Settings and account; no account read before the tab opens', async () => {
  app();
  expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'User Center' })).toBeNull();
  presence(false);
  expect(screen.queryByRole('button', { name: 'Settings and account' })).toBeNull();
  presence(true);
  fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));
  const dialog = await screen.findByRole('dialog', { name: 'Settings' });
  expect(cloudApi.status).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'ACCOUNT' }));
  await within(dialog).findByText('Account contents');
  expect(cloudApi.status).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByRole('link', { name: 'Account devices and remote access' })).toHaveAttribute('href', '/resources?section=machines');
});

it('loses the Account tab, and falls back to Appearance, when this window stops being this Mac', async () => {
  presence(true);
  app();
  const dialog = await openAccount();
  presence(false);
  expect(within(dialog).queryByRole('button', { name: 'ACCOUNT' })).toBeNull();
  expect(within(dialog).queryByText('Account contents')).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'APPEARANCE' }).className).toMatch(/active/);
});

it('borrows the page’s cloud session on RESOURCES and AGENDA: one status poll, not two', async () => {
  presence(true);
  app(<CloudSessionProvider><CloudAccountButton /></CloudSessionProvider>);
  await act(async () => {});
  expect(cloudApi.status).toHaveBeenCalledTimes(1);
  await openAccount();
  expect(cloudApi.status).toHaveBeenCalledTimes(1);
});

it('keeps the Account tab out of Settings search', async () => {
  presence(true);
  app();
  fireEvent.click(screen.getByRole('button', { name: 'Settings and account' }));
  const dialog = await screen.findByRole('dialog', { name: 'Settings' });
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'account' } });
  await act(async () => {});
  const searched = Array.from(dialog.querySelectorAll('section[data-settings-tab]')).map((el) => el.getAttribute('data-settings-tab'));
  expect(searched).toContain('appearance');
  expect(searched).not.toContain('account');
  expect(within(dialog).queryByText('Account contents')).toBeNull();
  expect(cloudApi.status).not.toHaveBeenCalled();
});

it('offers no account on a hosted dashboard', () => {
  const marker = document.createElement('meta');
  marker.name = 'aasc-hosted-parent';
  marker.content = 'https://example.test';
  document.head.append(marker);
  try {
    presence(true);
    app();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.queryByRole('button', { name: 'ACCOUNT' })).toBeNull();
    expect(cloudApi.status).not.toHaveBeenCalled();
  } finally {
    marker.remove();
  }
});

it('Devices and security closes Settings first, opens one dialog, and Escape returns focus to the header button', async () => {
  presence(true);
  app();
  const dialog = await openAccount();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Devices and security' }));
  const devices = await screen.findByRole('dialog', { name: 'Connected devices' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(devices).toHaveTextContent('Remote devices see only shared sessions');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByRole('button', { name: 'Settings and account' })).toHaveFocus();
});

it('the Machines link closes Settings and hands focus back to the header button', async () => {
  presence(true);
  app();
  const dialog = await openAccount();
  fireEvent.click(within(dialog).getByRole('link', { name: 'Account devices and remote access' }));
  expect(useUiStore.getState().activeModal).toBeNull();
  expect(screen.getByRole('button', { name: 'Settings and account' })).toHaveFocus();
});

it('Esc closes Settings and gives focus back to the header button', async () => {
  presence(true);
  app();
  await openAccount();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(useUiStore.getState().activeModal).toBeNull();
  expect(screen.getByRole('button', { name: 'Settings and account' })).toHaveFocus();
});

it('when Settings closes, the page re-reads what it shows (AGENDA’s sync label) instead of waiting for its poll', async () => {
  presence(true);
  const onClose = vi.fn();
  app(<CloudSessionProvider><CloudAccountButton onClose={onClose} /></CloudSessionProvider>);
  await openAccount();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
