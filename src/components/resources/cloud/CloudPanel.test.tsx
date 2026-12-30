// CloudPanel.test.tsx — RESOURCES › Projects' frame (Nov 13 2026: Cloud sync was removed and
// Connection became the cloud account dialog, so Projects is all this panel holds). One line
// says what is wrong with the cloud, with the one thing to do (Dec 30 2026: it replaced the status bar). Projects' own lists are CloudProjects.test.tsx.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { CloudHarness } from '@/__tests__/cloudHarness';
import { CATALOG } from '@/__tests__/fixtures/resourceCatalog';
import { cloudApi } from '@/lib/cloudApi';
import CloudPanel from './CloudPanel';

const binding = {
  backendOrigin: 'https://fixture.invalid',
  accountId: '00000000-0000-4000-8000-000000000001',
  deviceId: '00000000-0000-4000-8000-000000000002',
  deviceName: 'Fixture',
  generation: 1,
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.spyOn(cloudApi, 'listProjects').mockResolvedValue({ items: [], nextCursor: null });
});
afterEach(() => vi.restoreAllMocks());

function show() {
  const onConnect = vi.fn();
  render(
    <CloudHarness>
      <CloudPanel catalog={CATALOG} open onConnect={onConnect} />
    </CloudHarness>,
  );
  return onConnect;
}

it('a computer signed out elsewhere says so once, and Reconnect opens the account', async () => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ connection: binding, state: 'revoked', lastError: 'revoked' });
  const onConnect = show();
  expect(await screen.findAllByText('This computer was signed out of AASC Cloud.')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(onConnect).toHaveBeenCalledTimes(1);
});

it('a working connection shows no message', async () => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ connection: binding, state: 'connected', lastError: null });
  show();
  // "Add a GitHub link" needs a working cloud, so it marks the moment the status has been read.
  expect(await screen.findByRole('button', { name: /Add a GitHub link/ })).toBeInTheDocument();
  expect(screen.queryByText(/AASC Cloud/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Try again|Reconnect|^Connect$/ })).not.toBeInTheDocument();
});

it('offline offers Try again, which asks the cloud again, and never Connect', async () => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ connection: binding, state: 'offline', lastError: null });
  const recheck = vi
    .spyOn(cloudApi, 'recheck')
    .mockResolvedValue({ connection: binding, state: 'connected', lastError: null });
  const onConnect = show();
  expect(await screen.findByText('AASC Cloud isn’t answering.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /connect/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Add a GitHub link/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByText('AASC Cloud isn’t answering.')).not.toBeInTheDocument());
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(onConnect).not.toHaveBeenCalled();
});

it('a Try again that fails keeps saying the cloud isn’t answering', async () => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ connection: binding, state: 'offline', lastError: null });
  const recheck = vi.spyOn(cloudApi, 'recheck').mockRejectedValue(new Error('unreachable'));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(cloudApi.status).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeEnabled();
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(screen.getByText('AASC Cloud isn’t answering.')).toBeInTheDocument();
  expect(screen.queryByText('The cloud connection couldn’t be read.')).not.toBeInTheDocument();
});

it('a Try again that finds this computer signed out offers Reconnect', async () => {
  vi.spyOn(cloudApi, 'status')
    .mockResolvedValueOnce({ connection: binding, state: 'offline', lastError: null })
    .mockResolvedValue({ connection: binding, state: 'revoked', lastError: 'revoked' });
  vi.spyOn(cloudApi, 'recheck').mockRejectedValue(new Error('revoked'));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
});

it('never shows Cloud sync', async () => {
  vi.spyOn(cloudApi, 'status').mockResolvedValue({ connection: binding, state: 'connected', lastError: null });
  const sync = vi.spyOn(cloudApi, 'syncStatus');
  show();
  await waitFor(() => expect(cloudApi.status).toHaveBeenCalled());
  expect(screen.queryByText(/cloud sync/i)).not.toBeInTheDocument();
  expect(sync).not.toHaveBeenCalled();
});
