// PhonePairing.peerControl.test.tsx — peer control (Dec 8 2026; people and Manage, Dec 19 2026): a paired computer's
// row carries two choices on one ladder, "People there can" and "Its centrals can". A phone's row never does, and
// nothing is drawn when the server can't say (another device, an older server: GET /api/peer-control/computers is not 200).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PhonePairing from './PhonePairing';
import type { PairedPhone } from '@/lib/mobilePairingApi';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const PEOPLE = 'People there can';
const CENTRALS = 'Its centrals can';

function json(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: async () => body });
}

function device(overrides: Partial<PairedPhone>): PairedPhone {
  return {
    id: 'c1', label: 'MacBook-Air', platform: 'desktop', status: 'active', confirmCode: null,
    createdAt: Date.now(), approvedAt: Date.now(), lastSeenAt: null, origin: 'code', accountEmail: null,
    ...overrides,
  };
}

type Level = 'off' | 'read' | 'ask' | 'act' | 'manage';
let levels: { central: Level; people: Level };
let oldServer: boolean;
let peerStatus: number;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  levels = { central: 'off', people: 'read' };
  oldServer = false;
  peerStatus = 200;
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/mobile/devices') {
      return json(200, {
        success: true,
        data: { devices: [device({}), device({ id: 'p1', label: 'Pixel', platform: 'android' })], pairingOffered: true, accountEnroll: null },
      });
    }
    if (url === '/api/mobile/cloud-phones') return json(200, { success: true, data: { cloud: false } });
    if (url === '/api/peer-control/computers') {
      if (peerStatus !== 200) return json(peerStatus, { success: false, error: 'Not found' });
      return json(200, {
        success: true,
        data: { computers: [{
          computerId: 'c1', label: 'MacBook-Air', level: levels.central, ...(oldServer ? {} : { people: levels.people, origin: 'code' }),
          lastSeenAt: null, lastUsedAt: Date.now() - 5 * 60_000,
        }] },
      });
    }
    if (url === '/api/peer-control/computers/c1' && init?.method === 'PUT') {
      const change = JSON.parse(String(init.body)) as { level?: Level; people?: Level };
      levels = { central: change.level ?? levels.central, people: change.people ?? levels.people };
      return json(200, { success: true, data: { computerId: 'c1', level: levels.central, people: levels.people } });
    }
    return json(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PhonePairing — what a paired computer may do here', () => {
  it('shows both choices on the computer’s row only, at their current levels', async () => {
    render(<PhonePairing />);
    const people = (await screen.findByLabelText(PEOPLE)) as HTMLSelectElement;
    const centrals = screen.getByLabelText(CENTRALS) as HTMLSelectElement;
    expect(people.value).toBe('read');
    expect(centrals.value).toBe('off');
    expect(screen.getAllByLabelText(CENTRALS)).toHaveLength(1);
    expect(people.closest('li')?.textContent).toContain('MacBook-Air');
    expect([...centrals.options].map((o) => o.value)).toEqual(['off', 'read', 'ask', 'act', 'manage']);
  });

  it('saves the centrals’ level and the people’s level apart, then reads the list again', async () => {
    render(<PhonePairing />);
    fireEvent.change(await screen.findByLabelText(CENTRALS), { target: { value: 'ask' } });
    await waitFor(() => expect((screen.getByLabelText(CENTRALS) as HTMLSelectElement).value).toBe('ask'));
    expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers/c1', expect.objectContaining({ method: 'PUT', body: '{"level":"ask"}' }));
    await waitFor(() => expect((screen.getByLabelText(PEOPLE) as HTMLSelectElement).disabled).toBe(false), { timeout: 3_000 });
    fireEvent.change(screen.getByLabelText(PEOPLE), { target: { value: 'manage' } });
    await waitFor(() => expect(levels).toEqual({ central: 'ask', people: 'manage' }), { timeout: 3_000 });
    expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers/c1', expect.objectContaining({ method: 'PUT', body: '{"people":"manage"}' }));
    expect(await screen.findByText('Last read 5 min ago')).toBeTruthy();
  });

  it('an older server, which sends no people level, gets only the centrals’ choice', async () => {
    oldServer = true;
    render(<PhonePairing />);
    expect(await screen.findByLabelText(CENTRALS)).toBeTruthy();
    expect(screen.queryByLabelText(PEOPLE)).toBeNull();
  });

  it('draws nothing when this server or device can’t say', async () => {
    peerStatus = 404;
    render(<PhonePairing />);
    await screen.findByText('MacBook-Air');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers', expect.anything()));
    expect(screen.queryByLabelText(CENTRALS)).toBeNull();
  });
});
