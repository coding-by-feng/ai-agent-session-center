// deviceWordsFor.test.ts — a device's status, "last seen" and button must agree (Dec 31 2026).
import { describe, expect, it } from 'vitest';
import type { DeviceRow } from '@/lib/accountDeviceList';
import { translate } from '@/lib/i18n';
import { en } from '@/lib/i18n/en';
import type { PairedPhone } from '@/lib/mobilePairingApi';
import type { RemoteComputer, RemoteComputerCheck } from '@/types/electron';
import { deviceLine, REACHED_LATELY_MS } from './deviceWordsFor';

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 31, 18, 12).getTime();
const t = ((key: keyof typeof en, vars?: Record<string, string | number>) => translate(en, key, vars)) as Parameters<typeof deviceLine>[0];

const record = { id: 'r1', name: 'kason-mac', status: 'active', origin: 'account', backendDeviceId: 'd1', lastSeenAt: null, confirmCode: null } as unknown as RemoteComputer;
const paired = (over: Partial<PairedPhone>): PairedPhone => ({ id: 'p1', label: 'kason-mac', platform: 'desktop', status: 'active', lastSeenAt: null, online: false, ...over } as PairedPhone);
const row = (over: Partial<DeviceRow> = {}): DeviceRow => ({
  key: 'acct:d1', name: 'kason-mac', kind: 'computer', here: false, accountId: 'd1', account: null, paired: null, link: null, presence: null,
  remote: { key: 'd1', name: 'kason-mac', machineId: 'd1', record, connectable: true }, ...over,
});
const offline = (over: Partial<RemoteComputerCheck> = {}): RemoteComputerCheck => ({ state: 'offline', via: null, sharedSessions: null, message: 'x', ...over });
const line = (r: DeviceRow, check: RemoteComputerCheck) => deviceLine(t, r, { checks: { r1: check }, connecting: false, canOpen: true, now: NOW });

describe('deviceLine', () => {
  it('a computer that answers but no longer accepts this one is not "Offline"', () => {
    expect(line(row({ paired: paired({ lastSeenAt: NOW - 4 * MINUTE }) }), offline({ unproved: true })))
      .toEqual({ online: false, action: 'connect', text: 'Not connected any more · Last seen 4 min ago' });
  });

  it('says so with nothing known about when it was last here, too', () => {
    expect(line(row(), offline({ unproved: true })).text).toBe('Not connected any more');
  });

  it('nothing answered, but it was using this computer moments ago: it is on, and can’t be reached from here', () => {
    const seen = (at: number) => line(row({ paired: paired({ lastSeenAt: at }) }), offline());
    expect(seen(NOW - 2 * MINUTE)).toEqual({ online: false, action: 'open', text: 'Can’t be reached from here · Last seen 2 min ago' });
    expect(seen(NOW - REACHED_LATELY_MS).text).toMatch(/^Offline · /);
  });

  it('a refusal that passes is neither off nor an ended link, and offers no new link', () => {
    expect(line(row({ paired: paired({ lastSeenAt: NOW - 20 * MINUTE }) }), offline({ refused: true })))
      .toEqual({ online: false, action: 'open', text: 'Couldn’t connect just now · Last seen 20 min ago' });
  });

  it('a "last seen" far ahead of the clock doesn’t count as recent', () => {
    expect(line(row({ paired: paired({ lastSeenAt: NOW + 60 * MINUTE }) }), offline()).text).toMatch(/^Offline/);
  });

  it('nothing answered and only this computer’s own last check is recent: offline', () => {
    const r = row({ remote: { key: 'd1', name: 'kason-mac', machineId: 'd1', record: { ...record, lastSeenAt: NOW - MINUTE }, connectable: true } });
    expect(line(r, offline()).text).toBe('Offline · Last seen 1 min ago');
  });

  it('connected to this computer right now: online, whatever the check says', () => {
    const r = row({ paired: paired({ online: true, lastSeenAt: NOW }) });
    expect(line(r, offline({ unproved: true }))).toMatchObject({ online: true, text: 'Online now', action: 'connect' });
    expect(line(r, offline())).toMatchObject({ online: true, text: 'Online now', action: 'open' });
  });
});
