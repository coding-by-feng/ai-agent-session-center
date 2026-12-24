// Full control in the devices panel (Dec 24 2026): one switch per phone, off at first, and what the phone did.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PhonePairing from './PhonePairing';
import type { PairedPhone } from '@/lib/mobilePairingApi';

const base = { status: 'active', confirmCode: null, createdAt: 1, approvedAt: 1, lastSeenAt: null } as const;
let devices: PairedPhone[];
let refuse = false;
const puts: Array<{ url: string; body: unknown }> = [];
const json = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  refuse = false;
  puts.length = 0;
  devices = [
    { ...base, id: 'p1', label: 'Kai’s iPhone', platform: 'ios', fullControl: false, fullControlUsed: false },
    { ...base, id: 'p2', label: 'Pixel', platform: 'android', fullControl: true, fullControlUsed: true },
    { ...base, id: 'c1', label: 'Studio', platform: 'desktop' },
  ];
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/mobile/devices') return json(200, { success: true, data: { devices, pairingOffered: true, replaced: [] } });
    if (url.endsWith('/full-control') && init?.method === 'PUT') {
      if (refuse) return json(500, { error: 'Couldn’t save that' });
      const body = JSON.parse(String(init.body)) as { on: boolean };
      puts.push({ url, body });
      devices = devices.map((d) => (url.includes(d.id) ? { ...d, fullControl: body.on } : d));
      return json(200, { success: true });
    }
    if (url === '/api/mobile/devices/p2/full-control') {
      return json(200, { success: true, data: { on: true, entries: [{ at: 1_800_000_000_000, action: 'Ran a command', detail: 'npm test' }] } });
    }
    return json(404, { error: 'Not found' });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('Full control in the devices panel', () => {
  it('has one switch per phone, none for a computer, and turns one phone on', async () => {
    render(<PhonePairing />);
    const boxes = await screen.findAllByRole('checkbox', { name: 'Full control' });
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([false, true]);
    fireEvent.click(boxes[0]);
    await waitFor(() => expect((screen.getAllByRole('checkbox', { name: 'Full control' })[0] as HTMLInputElement).checked).toBe(true));
    expect(puts).toEqual([{ url: '/api/mobile/devices/p1/full-control', body: { on: true } }]);
  });

  it('opens what the phone did, only for a phone that did something', async () => {
    render(<PhonePairing />);
    fireEvent.click(await screen.findByRole('button', { name: 'What it did' }));
    const list = await screen.findByRole('list', { name: 'What Pixel did with Full control' });
    expect(list.textContent).toContain('Ran a command');
    expect(list.textContent).toContain('npm test');
    fireEvent.click(screen.getByRole('button', { name: 'Hide what it did' }));
    expect(screen.queryByRole('list', { name: 'What Pixel did with Full control' })).toBeNull();
  });

  it('says when the change could not be saved', async () => {
    refuse = true;
    render(<PhonePairing />);
    fireEvent.click((await screen.findAllByRole('checkbox', { name: 'Full control' }))[0]);
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t save that');
  });
});
