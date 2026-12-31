// DeviceDetails.peer.test.tsx — Full control between computers (Dec 31 2026): the top level of the two menus, what it
// says, that this window's key goes with it, and the line that says what this computer may do on the other one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import DeviceDetails from './DeviceDetails';
import { useComputerControlStore } from '@/stores/computerControlStore';
import type { PeerComputer } from '@/lib/peerControlApi';

type Props = ComponentProps<typeof DeviceDetails>;
const KEY = 'k'.repeat(64);
const ROW = {
  key: 'air', name: 'MacBook-Air', kind: 'computer', accountId: null, account: null, paired: null, remote: null,
  link: { id: 'rec-air', name: 'MacBook-Air', status: 'active', lastSeenAt: 1 },
} as unknown as Props['row'];
const peer = (over: Partial<PeerComputer> = {}): PeerComputer => ({ computerId: 'c1', label: 'MacBook-Air', level: 'read', people: 'ask', lastSeenAt: 1, lastUsedAt: null, ...over });

let there: { status: number; body: unknown };
let answer: { status: number; body: unknown };
let puts: Array<{ headers: Record<string, string>; body: unknown }>;
const changed = vi.fn();

const draw = (p: PeerComputer | null, online = true) => render(
  <DeviceDetails
    id="d" row={ROW} pairings={{ now: 10 } as Props['pairings']} peer={p} onPeerChanged={changed}
    check={(online ? { state: 'online' } : { state: 'offline' }) as Props['check']} reach={null} signedIn={false}
    rename={async () => null} remove={async () => true} onRemoved={() => {}}
  />,
);

beforeEach(() => {
  useComputerControlStore.setState({ byComputer: {}, errors: {} });
  puts = [];
  changed.mockClear();
  answer = { status: 200, body: { success: true } };
  there = { status: 200, body: { success: true, data: { level: 'ask', sessions: [] } } };
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { windowKey: () => Promise.resolve(KEY) } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const out = url.startsWith('/api/computers/') ? there : answer;
    if (init?.method === 'PUT') puts.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(out.body), { status: out.status });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('what another computer may do here', () => {
  it('ends in Full control, saved with this window’s key', async () => {
    draw(peer());
    const people = screen.getByRole<HTMLSelectElement>('combobox', { name: 'People there can' });
    expect([...people.options].map((o) => o.text).slice(-2)).toEqual(['…and end or restart them', 'Full control']);
    fireEvent.change(people, { target: { value: 'full' } });
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(puts).toEqual([{ headers: expect.objectContaining({ 'X-AASC-Window': KEY }), body: { people: 'full' } }]);
  });

  it('says what it opens, on the line that has it only', () => {
    draw(peer({ people: 'full' }));
    expect(screen.getAllByText(/Every session here, shared or not/)).toHaveLength(1);
  });

  it('shows the server’s own reason when this isn’t the app’s window', async () => {
    answer = { status: 403, body: { success: false, code: 'WINDOW_ONLY', error: 'Turn Full control on in the AASC app’s own window on this computer.' } };
    draw(peer());
    fireEvent.change(screen.getByRole('combobox', { name: 'Its centrals can' }), { target: { value: 'full' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('in the AASC app’s own window');
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('what this computer may do there', () => {
  it('names the level and where to change it', async () => {
    draw(peer());
    expect(await screen.findByText('Send prompts to its shared sessions. To change this, open Settings › Account on MacBook-Air.')).toBeInTheDocument();
  });

  it('reads Full control though the level says “manage”', async () => {
    there.body = { success: true, data: { level: 'manage', full: true, sessions: [], start: { folders: 'any' } } };
    draw(null);
    expect(await screen.findByText('Full control.')).toBeInTheDocument();
  });

  it('says nothing yet when refused, and is left out while offline', async () => {
    there = { status: 403, body: { success: false, error: 'not-allowed' } };
    draw(null);
    expect(await screen.findByText(/^Only open its window, for the sessions it shares\./)).toBeInTheDocument();
    cleanup();
    draw(null, false);
    expect(screen.queryByText('You can, there')).toBeNull();
  });
});
