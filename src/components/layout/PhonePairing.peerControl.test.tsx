// PhonePairing.peerControl.test.tsx — peer control (Dec 8 2026): a paired computer's row carries "Its centrals can
// read shared sessions", off until this computer's owner ticks it. A phone's row never does, and nothing is drawn when
// the server can't say (another device, an older server: GET /api/peer-control/computers is not 200).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PhonePairing from './PhonePairing';
import type { PairedPhone } from '@/lib/mobilePairingApi';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const LABEL = 'Its centrals can read shared sessions';
const PEER_ASK_LABEL = '…and ask them questions';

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

let levels: Record<string, 'off' | 'read' | 'ask'>;
let peerStatus: number;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  levels = { c1: 'off' };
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
        data: { computers: [{ computerId: 'c1', label: 'MacBook-Air', level: levels.c1, lastSeenAt: null, lastUsedAt: levels.c1 !== 'off' ? Date.now() - 5 * 60_000 : null }] },
      });
    }
    if (url === '/api/peer-control/computers/c1' && init?.method === 'PUT') {
      levels.c1 = (JSON.parse(String(init.body)) as { level: 'off' | 'read' | 'ask' }).level;
      return json(200, { success: true, data: { computerId: 'c1', level: levels.c1 } });
    }
    return json(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PhonePairing — what a paired computer’s centrals may read here', () => {
  it('shows the switch, off, on the computer’s row only', async () => {
    render(<PhonePairing />);
    const box = (await screen.findByLabelText(LABEL)) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getAllByLabelText(LABEL)).toHaveLength(1);
    expect(box.closest('li')?.textContent).toContain('MacBook-Air');
  });

  it('turns it on through PUT, then reads the list again and says when one last read', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByLabelText(LABEL));
    await waitFor(() => expect((screen.getByLabelText(LABEL) as HTMLInputElement).checked).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers/c1', expect.objectContaining({ method: 'PUT', body: '{"level":"read"}' }));
    expect(await screen.findByText('Last read 5 min ago')).toBeTruthy();
  });

  // Peer control R2 (Dec 10 2026): asking is a second box, shown only while reading is on.
  it('shows "…and ask them questions" only once reading is on, and saves ask, then read again', async () => {
    render(<PhonePairing />);
    await screen.findByLabelText(LABEL);
    expect(screen.queryByLabelText(PEER_ASK_LABEL)).toBeNull();
    fireEvent.click(screen.getByLabelText(LABEL));
    const ask = (await screen.findByLabelText(PEER_ASK_LABEL)) as HTMLInputElement;
    expect(ask.checked).toBe(false);
    fireEvent.click(ask);
    await waitFor(() => expect((screen.getByLabelText(PEER_ASK_LABEL) as HTMLInputElement).checked).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers/c1', expect.objectContaining({ method: 'PUT', body: '{"level":"ask"}' }));
    fireEvent.click(screen.getByLabelText(LABEL));
    await waitFor(() => expect(screen.queryByLabelText(PEER_ASK_LABEL)).toBeNull());
    expect(levels.c1).toBe('off');
  });

  it('draws nothing when this server or device can’t say', async () => {
    peerStatus = 404;
    render(<PhonePairing />);
    await screen.findByText('MacBook-Air');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/peer-control/computers', expect.anything()));
    expect(screen.queryByLabelText(LABEL)).toBeNull();
  });
});
