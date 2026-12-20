// replacedPairings (Dec 20 2026): which paired phones and tablets a newer pairing has taken over.
import { describe, it, expect } from 'vitest';
import {
  REPLACED_IDLE_MS, TABLET_IN_NAME, findReplacedPairings, type ReplaceablePairing,
} from '../server/mobile/replacedPairings.js';
import { pairedDeviceKind } from '../src/lib/deviceKind';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20, 2, 30);
const at = (iso: string) => Date.parse(iso);

function row(id: string, label: string, created: string, seen: string | null, extra: Partial<ReplaceablePairing> = {}): ReplaceablePairing {
  return {
    id, label, platform: 'ios', status: 'active',
    createdAt: at(created), approvedAt: at(created), lastSeenAt: seen ? at(seen) : null, online: false, ...extra,
  };
}

describe('findReplacedPairings', () => {
  it('folds the three old rows of the Dec 20 2026 list and keeps the three devices in use', () => {
    const devices = [
      row('i13-qr', 'iPhone 13', '2026-11-12T20:59:10Z', '2026-11-17T03:48:24Z'),
      row('i17-qr-old', 'iPhone17', '2026-11-16T02:25:21Z', '2026-11-16T11:20:48Z'),
      row('acct-27', 'iPhone', '2026-11-27T10:01:08Z', '2026-11-28T05:04:25Z'),
      row('acct-29', 'iPhone', '2026-11-28T22:51:13Z', '2026-12-19T21:41:01Z'),
      row('ipad', 'iPad', '2026-12-15T08:14:50Z', '2026-12-15T08:15:25Z'),
      row('mini', 'Macmini', '2026-12-18T05:00:10Z', '2026-12-20T02:14:59Z', { platform: 'desktop' }),
      row('i17-qr', 'iPhone 17', '2026-12-19T10:37:22Z', '2026-12-20T02:24:10Z'),
    ];
    expect(findReplacedPairings(devices, NOW)).toEqual(['i17-qr-old', 'i13-qr', 'acct-27']);
  });

  it('keeps a quiet row while it is online', () => {
    const devices = [
      row('old', 'iPhone', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', { online: true }),
      row('new', 'iPhone', '2026-11-10T00:00:00Z', '2026-11-11T00:00:00Z'),
    ];
    expect(findReplacedPairings(devices, NOW)).toEqual([]);
  });

  it('needs the full idle time', () => {
    const quietSince = NOW - REPLACED_IDLE_MS + 60_000;
    const devices = [
      { ...row('old', 'iPhone', '2026-11-01T00:00:00Z', null), lastSeenAt: quietSince },
      row('new', 'iPhone', new Date(quietSince + 1000).toISOString(), new Date(quietSince + 2000).toISOString()),
    ];
    expect(findReplacedPairings(devices, NOW)).toEqual([]);
    expect(findReplacedPairings(devices, NOW + 60_000)).toEqual(['old']);
  });

  it('needs a newer pairing paired after the old one went quiet, that has signed in', () => {
    const old = row('old', 'iPhone', '2026-11-01T00:00:00Z', '2026-11-20T00:00:00Z');
    // Paired before the old one went quiet: two phones in use side by side, not a replacement.
    expect(findReplacedPairings([old, row('side', 'iPhone', '2026-11-05T00:00:00Z', '2026-12-19T00:00:00Z')], NOW)).toEqual([]);
    // Paired later but never signed in: it may never work.
    expect(findReplacedPairings([old, row('unused', 'iPhone', '2026-12-01T00:00:00Z', null)], NOW)).toEqual([]);
    expect(findReplacedPairings([old, row('used', 'iPhone', '2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z')], NOW)).toEqual(['old']);
  });

  it('compares phones with phones and tablets with tablets, on one platform', () => {
    const quietIpad = row('ipad', 'iPad', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z');
    const newPhone = row('phone', 'iPhone', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z');
    expect(findReplacedPairings([quietIpad, newPhone], NOW)).toEqual([]);
    const android = row('android', 'Pixel', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z', { platform: 'android' });
    expect(findReplacedPairings([row('old', 'iPhone', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z'), android], NOW)).toEqual([]);
    const newIpad = row('ipad2', 'iPad Pro', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z');
    expect(findReplacedPairings([quietIpad, newPhone, newIpad], NOW)).toEqual(['ipad']);
  });

  it('never folds a computer, a pending row or a revoked row', () => {
    const later = (id: string, platform: ReplaceablePairing['platform']) =>
      row(id, 'Computer', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z', { platform });
    expect(findReplacedPairings([row('pc', 'Computer', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', { platform: 'desktop' }), later('pc2', 'desktop')], NOW)).toEqual([]);
    const newer = row('new', 'iPhone', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z');
    expect(findReplacedPairings([row('p', 'iPhone', '2026-11-01T00:00:00Z', null, { status: 'pending' }), newer], NOW)).toEqual([]);
    expect(findReplacedPairings([row('r', 'iPhone', '2026-11-01T00:00:00Z', '2026-11-02T00:00:00Z', { status: 'revoked' }), newer], NOW)).toEqual([]);
  });

  it('a row with no sign-in counts as quiet from when it was allowed', () => {
    const devices = [
      row('never', 'iPhone', '2026-11-01T00:00:00Z', null),
      row('new', 'iPhone', '2026-11-03T00:00:00Z', '2026-11-03T00:05:00Z'),
    ];
    expect(findReplacedPairings(devices, at('2026-11-01T00:00:00Z') + 8 * DAY)).toEqual(['never']);
  });

  it('tells tablets from phones with the same words as src/lib/deviceKind.ts', () => {
    for (const label of ['iPad', 'Kason’s iPad Pro', 'Android tablet', 'Galaxy Tablet', 'iPhone 17', 'Pixel', 'iPadOS fan']) {
      const server = TABLET_IN_NAME.test(label) ? 'tablet' : 'phone';
      expect(server).toBe(pairedDeviceKind({ label, platform: 'ios' }));
    }
  });
});
