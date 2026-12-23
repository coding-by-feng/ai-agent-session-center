// The devices panel's "Phone notifications" line (Dec 24 2026): what became of the last phone push.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import PhonePairing from './PhonePairing';
import type { PairedPhone } from '@/lib/mobilePairingApi';
import { pushLine, readPushStatus } from '@/lib/phonePushStatus';

let phones: PairedPhone[];
let pushStatus: unknown;

function json(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: async () => body });
}

const iphone: PairedPhone = {
  id: 'p1', label: 'Kason iPhone', platform: 'ios', status: 'active', confirmCode: null,
  createdAt: Date.now(), approvedAt: Date.now(), lastSeenAt: null,
};

beforeEach(() => {
  phones = [];
  pushStatus = undefined;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url === '/api/mobile/devices') {
      return json(200, { success: true, data: { devices: phones, pairingOffered: true, replaced: [], ...(pushStatus === undefined ? {} : { pushStatus }) } });
    }
    if (url === '/api/mobile/cloud-phones') return json(200, { success: true, data: { cloud: true, unlinked: 0 } });
    return json(404, { error: 'Not found' });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('Phone notifications line', () => {
  it('names a backend with no push keys, set apart as a warning', async () => {
    phones = [iphone];
    pushStatus = { state: 'unconfigured', at: Date.now(), kind: 'finished' };
    render(<PhonePairing />);
    const group = await screen.findByRole('group', { name: 'Phone notifications' });
    const state = within(group).getByTestId('push-status');
    expect(state.textContent).toContain('Off: AASC Cloud has no push keys yet');
    expect(state.textContent).toContain('▲');
    expect(group.textContent).toContain('shared with your phones');
  });

  it('says on with the last kind once a push got through', async () => {
    phones = [iphone];
    pushStatus = { state: 'on', at: Date.now(), kind: 'approval' };
    render(<PhonePairing />);
    const state = await screen.findByTestId('push-status');
    expect(state.textContent).toMatch(/^On · last sent \d\d:\d\d \(needs approval\)$/);
  });

  it('shows only the rule before any push, once a phone is paired', async () => {
    phones = [iphone];
    pushStatus = null;
    render(<PhonePairing />);
    const group = await screen.findByRole('group', { name: 'Phone notifications' });
    expect(within(group).queryByTestId('push-status')).toBeNull();
  });

  it('stays away with no phone or tablet paired, even after a push was tried (a computer-only Mac)', async () => {
    phones = [{ ...iphone, id: 'm1', label: 'Studio Mac', platform: 'desktop' }];
    pushStatus = { state: 'not_connected', at: Date.now(), kind: 'finished' };
    render(<PhonePairing />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/mobile/devices', expect.anything()));
    expect(screen.queryByRole('group', { name: 'Phone notifications' })).toBeNull();
  });
});

describe('pushLine', () => {
  it('has one sentence per state, warning on all but on', () => {
    const at = Date.now();
    for (const state of ['no_phones', 'phones_off', 'unconfigured', 'not_connected', 'error'] as const) {
      expect(pushLine({ state, at })?.warn).toBe(true);
    }
    expect(pushLine({ state: 'on', at })?.warn).toBe(false);
    expect(pushLine(null)).toBeNull();
    expect(readPushStatus({ state: 'nope', at })).toBeNull();
  });
});
