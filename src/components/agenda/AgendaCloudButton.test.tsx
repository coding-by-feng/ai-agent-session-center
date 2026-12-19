import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const status = vi.fn();
// The status read's answer; a plain function, so a refusal is only ever seen by the component.
let answer: () => Promise<unknown> = () => new Promise(() => {});
vi.mock('@/lib/agendaSyncApi', () => ({ agendaSyncApi: { status: (...a: unknown[]) => { status(...a); return answer(); } } }));
vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'me' }));
// The real account button and its provider: AGENDA mounts both, so a missing provider fails here.
vi.mock('@/lib/cloudApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/cloudApi')>()),
  cloudApi: { status: () => new Promise(() => {}), recheck: () => new Promise(() => {}) },
}));

import AgendaCloudButton from './AgendaCloudButton';
import { usePresenceStore } from '@/stores/presenceStore';
import { useAgendaSyncStatusStore } from '@/lib/agendaSyncStatusStore';

const synced = { state: 'synced', account: null, lastSyncAt: 1, pending: 0, unsendable: 0, message: null, accountChanged: false };

function setLocal(isLocal: boolean) {
  usePresenceStore.setState({ devices: [{ clientId: 'me', isLocal } as never] });
}

describe('AgendaCloudButton', () => {
  beforeEach(() => status.mockReset());
  afterEach(() => {
    cleanup();
    usePresenceStore.setState({ devices: [] });
    useAgendaSyncStatusStore.setState({ status: null });
  });

  it('shares what it read with AGENDA, and forgets it on unmount (Dec 19 2026)', async () => {
    setLocal(true);
    answer = async () => synced;
    const { unmount } = render(<AgendaCloudButton />);
    await screen.findByRole('button', { name: 'Agenda tasks are saved to the cloud account' });
    expect(useAgendaSyncStatusStore.getState().status).toMatchObject({ state: 'synced' });
    unmount();
    expect(useAgendaSyncStatusStore.getState().status).toBeNull();
  });

  it('on this Mac, says the tasks are saved to the cloud account', async () => {
    setLocal(true);
    answer = async () => synced;
    render(<AgendaCloudButton />);
    expect(await screen.findByRole('button', { name: 'Agenda tasks are saved to the cloud account' })).toHaveTextContent('Saved to cloud');
  });

  it('shows checking while the state is unreadable', async () => {
    setLocal(true);
    answer = async () => { throw new Error('down'); };
    render(<AgendaCloudButton />);
    await act(async () => {}); // let the refused read settle
    expect(status).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Agenda cloud sync: checking' })).toBeInTheDocument();
  });

  it('on another device, renders nothing and asks nothing (the routes answer this Mac only)', () => {
    setLocal(false);
    const { container } = render(<AgendaCloudButton />);
    expect(container).toBeEmptyDOMElement();
    expect(status).not.toHaveBeenCalled();
  });
});
