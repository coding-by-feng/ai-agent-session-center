import { describe, expect, it } from 'vitest';
import type { AccountDevice } from '@/lib/cloudApi';
import type { PairedPhone } from '@/lib/mobilePairingApi';
import type { AccountMachine, RemoteComputer, RemoteComputerCheck } from '@/types/electron';
import type { DevicePresence } from '@/types/websocket';
import { deviceRows, isRowOnline, openedComputer, removalPlan, type DeviceSources } from './accountDeviceList';

const account = (id: string, over: Partial<AccountDevice> = {}): AccountDevice => ({
  id, name: id, kind: 'server', platform: 'macos', edition: 'full', appVersion: '2.10.142', createdAt: 1, lastUsedAt: 2, current: false, ...over,
});
const paired = (id: string, over: Partial<PairedPhone> = {}): PairedPhone => ({
  id, label: id, platform: 'ios', status: 'active', confirmCode: null, createdAt: 1, approvedAt: 2, lastSeenAt: 3, online: false, accountDeviceId: null, ...over,
});
const machine = (deviceId: string, over: Partial<AccountMachine> = {}): AccountMachine => ({
  deviceId, name: deviceId, platform: 'macos', edition: 'full', appVersion: null, lastUsedAt: null, current: false,
  connectable: true, relation: 'self', addresses: null, record: null, ...over,
});
const computer = (id: string, over: Partial<RemoteComputer> = {}): RemoteComputer => ({
  id, name: id, lan: null, tailnet: null, port: 3333, status: 'active', confirmCode: null, addedAt: 1, lastSeenAt: null, ...over,
});
const online: RemoteComputerCheck = { state: 'online', via: 'lan', sharedSessions: 2, message: null };
const presence = (clientId: string, over: Partial<DevicePresence> = {}): DevicePresence => ({
  clientId, label: clientId, address: '', isLocal: false, connections: 1, connectedAt: 1, lastSeenAt: 1, ...over,
});
const rows = (over: Partial<DeviceSources>) => deviceRows({
  account: null, paired: [], replaced: [], machines: null, computers: [], checks: {}, presence: [], ...over,
});
const names = (list: ReturnType<typeof rows>) => list.map((r) => r.name);

describe('one row for each device', () => {
  it('joins a computer’s account entry, its pairing here and the way into it', () => {
    const record = computer('rec', { name: 'Studio', origin: 'account', backendDeviceId: 'a1' });
    const list = rows({
      account: [account('a1')], machines: [machine('a1', { record })], computers: [record],
      paired: [paired('p1', { platform: 'desktop', label: 'studio.local', accountDeviceId: 'a1' })],
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: 'acct:a1', name: 'Studio', kind: 'computer', accountId: 'a1' });
    expect(list[0].paired?.id).toBe('p1');
    expect(openedComputer(list[0])?.id).toBe('rec');
  });

  it('keeps a row’s key when the account’s list arrives after the pairings', () => {
    const phone = paired('p1', { accountDeviceId: 'a1', label: 'iPhone' });
    const [before] = rows({ paired: [phone] });
    const [after] = rows({ paired: [phone], account: [account('a1', { kind: 'phone', name: 'Phone' })] });
    expect(before.key).toBe(after.key);
    expect(after.name).toBe('iPhone');
  });

  it('never joins by name: a phone paired with a code and signed in to the account is two rows', () => {
    const list = rows({ paired: [paired('p1', { label: 'iPhone' })], account: [account('a1', { kind: 'phone', name: 'iPhone' })] });
    expect(list.map((r) => r.key).sort()).toEqual(['acct:a1', 'pair:p1']);
  });

  it('gives a second pairing of one account device its own row, so it can be removed too', () => {
    const list = rows({ paired: [paired('p1', { accountDeviceId: 'a1' }), paired('p2', { accountDeviceId: 'a1' })] });
    expect(list.map((r) => r.key)).toEqual(['acct:a1', 'pair:p2']);
  });

  it('lists an account phone never paired here, as a phone or a tablet', () => {
    const list = rows({ account: [account('a1', { kind: 'phone', name: 'My iPad' }), account('a2', { kind: null, platform: 'android', name: 'Pixel' })] });
    expect(list.map((r) => r.kind)).toEqual(['phone', 'tablet']);
  });

  it('leaves out what waits for Allow, was removed or was replaced', () => {
    const list = rows({
      paired: [paired('wait', { status: 'pending' }), paired('old'), paired('gone', { status: 'revoked' }), paired('ok')],
      replaced: ['old'],
    });
    expect(names(list)).toEqual(['ok']);
  });

  it('lists a browser signed in with the password, and no device twice', () => {
    const list = rows({
      paired: [paired('p1', { label: 'iPhone', online: true })],
      presence: [presence('here', { isLocal: true }), presence('phone', { paired: true }), presence('Windows · Chrome')],
    });
    expect(names(list)).toEqual(['Windows · Chrome', 'iPhone']);
  });

  it('knows this computer from the directory when the account’s list isn’t read', () => {
    const [here] = rows({ machines: [machine('me', { current: true, name: 'Studio' })] });
    expect(here).toMatchObject({ here: true, name: 'Studio', key: 'acct:me' });
  });

  it('drops a device just signed out before the next read, but keeps a computer still opened from here', () => {
    const record = computer('rec', { origin: 'account', backendDeviceId: 'a2' });
    const list = rows({
      account: [account('a1'), account('a2')], machines: [machine('a1'), machine('a2', { record })], computers: [record],
      gone: new Set(['a1', 'a2']),
    });
    expect(list.map((r) => r.key)).toEqual(['acct:a2']);
  });
});

describe('the order', () => {
  it('is this computer, computers you can open now, the others, phones, tablets', () => {
    const a = computer('a', { name: 'Air' });
    const z = computer('z', { name: 'Zed' });
    const list = rows({
      account: [account('me', { current: true, name: 'Me' })], computers: [a, z], checks: { z: online },
      paired: [paired('t', { label: 'iPad' }), paired('p', { label: 'iPhone' })],
    });
    expect(names(list)).toEqual(['Me', 'Zed', 'Air', 'iPhone', 'iPad']);
    expect(isRowOnline(list[1], { z: online })).toBe(true);
    expect(isRowOnline(list[2], { z: online })).toBe(false);
  });
});

describe('what Remove ends', () => {
  it('is the pairing, the record and the account sign-in, whichever the row has', () => {
    const record = computer('rec', { origin: 'account', backendDeviceId: 'a1' });
    const [row] = rows({
      account: [account('a1')], machines: [machine('a1', { record })], computers: [record],
      paired: [paired('p1', { platform: 'desktop', accountDeviceId: 'a1' })],
    });
    expect(removalPlan(row, true)).toEqual({ pairedId: 'p1', recordId: 'rec', accountId: 'a1' });
    expect(removalPlan(row, false)).toEqual({ pairedId: 'p1', recordId: 'rec', accountId: null });
  });

  it('is nothing for this computer, a password browser, or an account device while signed out', () => {
    const [here] = rows({ account: [account('me', { current: true })] });
    const [browser] = rows({ presence: [presence('b')] });
    const [other] = rows({ account: [account('a1')] });
    expect(removalPlan(here, true)).toBeNull();
    expect(removalPlan(browser, true)).toBeNull();
    expect(removalPlan(other, false)).toBeNull();
  });

  it('signs nothing out for a computer paired by link', () => {
    const [row] = rows({ computers: [computer('l1')] });
    expect(removalPlan(row, true)).toEqual({ pairedId: null, recordId: 'l1', accountId: null });
  });
});
