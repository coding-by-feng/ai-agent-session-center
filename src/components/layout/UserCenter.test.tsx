import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { usePresenceStore } from '@/stores/presenceStore';
import { useUiStore } from '@/stores/uiStore';
import { cloudApi } from '@/lib/cloudApi';
import type { DevicePresence } from '@/types';
import Header from './Header';
import CloudAccountButton from '@/components/resources/cloud/CloudAccountButton';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'here' }));
vi.mock('./AttentionBell', () => ({ default: () => null }));
vi.mock('./MemoryChip', () => ({ default: () => null }));
vi.mock('./CallAascButton', () => ({ default: () => null }));
vi.mock('@/components/resources/cloud/CloudAccountPanel', () => ({ default: () => <div>Account contents</div> }));

function presence(isLocal?: boolean) {
  const devices = isLocal == null ? [] : [{ clientId: 'here', isLocal, label: 'Studio', connectedAt: Date.now() } as DevicePresence];
  act(() => usePresenceStore.setState({ devices, controllers: new Map() }));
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

it('reads no account data before a confirmed local user opens the center, then closes on loss of locality', async () => {
  render(<MemoryRouter><Header /></MemoryRouter>);
  expect(screen.queryByRole('button', { name: 'User Center' })).toBeNull();
  presence(false);
  expect(screen.queryByRole('button', { name: 'User Center' })).toBeNull();
  presence(true);
  const button = screen.getByRole('button', { name: 'User Center' });
  expect(cloudApi.status).not.toHaveBeenCalled();
  fireEvent.click(button);
  const panel = await screen.findByRole('dialog', { name: 'User Center' });
  await within(panel).findByText('Account contents');
  expect(cloudApi.status).toHaveBeenCalledTimes(1);
  expect(within(panel).getByRole('link', { name: 'Account devices and remote access' })).toHaveAttribute('href', '/resources?section=machines');
  presence(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useUiStore.getState().activeModal).toBeNull();
});

it('uses the existing account provider on Resources and Agenda, with no duplicate status poll', async () => {
  presence(true);
  render(<MemoryRouter><Header /><CloudSessionProvider><CloudAccountButton /></CloudSessionProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'User Center' }));
  const panel = await screen.findByRole('dialog', { name: 'User Center' });
  await within(panel).findByText('Account contents');
  expect(cloudApi.status).toHaveBeenCalledTimes(1);
  fireEvent.click(within(panel).getByRole('button', { name: 'Settings' }));
  expect(useUiStore.getState().activeModal).toBe('settings');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not offer local account controls on a hosted dashboard', () => {
  const marker = document.createElement('meta');
  marker.name = 'aasc-hosted-parent';
  marker.content = 'https://example.test';
  document.head.append(marker);
  try {
    presence(true);
    render(<MemoryRouter><Header /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'User Center' })).toBeNull();
    expect(cloudApi.status).not.toHaveBeenCalled();
  } finally {
    marker.remove();
  }
});

it('hands off to the existing devices and security controls without stacking dialogs', async () => {
  presence(true);
  render(<MemoryRouter><Header /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'User Center' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Devices and security' }));
  const devices = await screen.findByRole('dialog', { name: 'Connected devices' });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(devices).toHaveTextContent('Remote devices see only shared sessions');
  expect(devices).not.toHaveTextContent(/take over|watching only/);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByRole('button', { name: 'User Center' })).toHaveFocus();
});
