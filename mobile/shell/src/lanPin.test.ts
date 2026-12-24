/**
 * Home-network HTTPS by pin (Nov 28 2026): the QR's `fp=`, the https candidate, the pin table the native request
 * reads, the navigation guard, saved rows, adopting a proved pin, and what the list says.
 */
import { describe, expect, it } from 'vitest';
import { candidates, isAllowedNavigation, pinFor, type PairedServer } from './connectionPlan';
import { parsePairingLink } from './pairingLink';
import { allowedOrigins, allowedPins, parseSavedMac, type SavedMac } from './savedMacs';
import { adoptPin } from './shellFlows';
import { pathSummary } from './ui/parts';

const FP = 'a1'.repeat(32);
const OTHER = 'b2'.repeat(32);
const LINK = 'https://aasc.work/pair#v=2&name=Air&lan=192.168.4.20&p=3333&mc=ABCDEFGHJK';

const server = (over: Partial<PairedServer> = {}): PairedServer => ({
  id: 'mac-00000001', name: 'Air', port: 3333, lan: '192.168.4.20', tailnet: '100.100.1.2', lanAllowed: true, ...over,
});
const saved = (over: Partial<SavedMac> = {}): SavedMac => ({
  ...server(), status: 'active', confirmCode: null, phoneName: 'iPhone', lastPath: null, ...over,
});

describe('the pairing link’s pin', () => {
  it('reads fp= when it is a SHA-256 in lowercase hex', () => {
    expect(parsePairingLink(`${LINK}&fp=${FP}`)?.tlsFingerprint).toBe(FP);
    expect(parsePairingLink(LINK)?.tlsFingerprint).toBeUndefined();
  });

  it('refuses a link whose pin is broken, rather than dropping it to plain HTTP', () => {
    for (const bad of [FP.toUpperCase(), FP.slice(1), `${FP}0`, 'zz'.repeat(32), '']) {
      expect(parsePairingLink(`${LINK}&fp=${bad}`)).toBeNull();
    }
  });
});

describe('candidates with a pin', () => {
  it('makes the home path https and encrypted, and leaves Tailscale as it was', () => {
    expect(candidates(server({ tlsFingerprint: FP }))).toEqual([
      { kind: 'lan', origin: 'https://192.168.4.20:3333', encrypted: true },
      { kind: 'tailnet', origin: 'http://100.100.1.2:3333', encrypted: true },
    ]);
    // Dec 24 2026 (encrypted-only): without a pin there is no home path at all.
    expect(candidates(server()).map((c) => c.kind)).toEqual(['tailnet']);
  });

  it('gives the native request the pin of an https path it built, and nothing for any other URL', () => {
    candidates(server({ lan: '192.168.4.21', tlsFingerprint: FP }));
    expect(pinFor('https://192.168.4.21:3333/api/mobile/session')).toBe(FP);
    expect(pinFor('http://192.168.4.21:3333/api/mobile/session')).toBeNull();
    expect(pinFor('https://192.168.4.22:3333/')).toBeNull();
    expect(pinFor('https://aasc.work/v1/devices/pair')).toBeNull();
    expect(pinFor('not a url')).toBeNull();
  });

  it('ignores a pin that is not one', () => {
    expect(candidates(server({ tlsFingerprint: 'nope' })).map((c) => c.origin)).toEqual(['http://100.100.1.2:3333']);
  });
});

describe('the navigation guard', () => {
  const macs = [server({ tlsFingerprint: FP })];

  it('lets the WebView open the pinned https path, and only with the scheme the plan built', () => {
    expect(isAllowedNavigation('https://192.168.4.20:3333/?session=x', macs)).toBe(true);
    expect(isAllowedNavigation('http://192.168.4.20:3333/', macs)).toBe(false);
    expect(isAllowedNavigation('http://100.100.1.2:3333/', macs)).toBe(true);
    expect(isAllowedNavigation('https://100.100.1.2:3333/', macs)).toBe(false);
    expect(isAllowedNavigation('https://192.168.4.99:3333/', macs)).toBe(false);
    expect(isAllowedNavigation('https://aasc.work/pair', macs)).toBe(true);
  });

  it('never opens the home network of a Mac without a pin, under either scheme (encrypted-only)', () => {
    expect(isAllowedNavigation('https://192.168.4.20:3333/', [server()])).toBe(false);
    expect(isAllowedNavigation('http://192.168.4.20:3333/', [server()])).toBe(false);
  });
});

describe('saved rows and the WebView’s allow list', () => {
  it('keeps a valid pin across a save and drops a bad one', () => {
    expect(parseSavedMac(JSON.parse(JSON.stringify(saved({ tlsFingerprint: FP }))))?.tlsFingerprint).toBe(FP);
    expect(parseSavedMac({ ...saved(), tlsFingerprint: 'XYZ' })).not.toHaveProperty('tlsFingerprint');
  });

  it('pairs each https origin with its pin, and names no pin for an http one', () => {
    const macs = [saved({ tlsFingerprint: FP }), saved({ id: 'mac-00000002', lan: '10.0.0.5', tailnet: null })];
    expect(allowedOrigins(macs)).toEqual(['https://192.168.4.20:3333', 'http://100.100.1.2:3333']);
    expect(allowedPins(macs)).toEqual({ 'https://192.168.4.20:3333': FP });
  });
});

describe('adoptPin', () => {
  it('saves a proved pin that is new for the row, and keeps an older one when the Mac names none', () => {
    expect(adoptPin(saved(), { tailnet: null, port: 3333, tlsFingerprint: FP })).toBe(FP);
    expect(adoptPin(saved({ tlsFingerprint: FP }), { tailnet: null, port: 3333, tlsFingerprint: FP })).toBeNull();
    expect(adoptPin(saved({ tlsFingerprint: FP }), { tailnet: null, port: 3333, tlsFingerprint: OTHER })).toBe(OTHER);
    expect(adoptPin(saved({ tlsFingerprint: FP }), { tailnet: null, port: 3333 })).toBeNull();
    expect(adoptPin(saved(), null)).toBeNull();
  });
});

describe('what the list says', () => {
  it('marks a home network without a pin as needing pairing again (encrypted-only: it is never used)', () => {
    expect(pathSummary(saved({ lastPath: 'lan' }))).toEqual({ text: 'Home network · pair again', warn: true });
    expect(pathSummary(saved({ lastPath: 'lan', tlsFingerprint: FP }))).toEqual({ text: 'Home network', warn: false });
    expect(pathSummary(saved({ tlsFingerprint: FP }))).toEqual({ text: 'Home network, then Tailscale', warn: false });
    expect(pathSummary(saved())).toEqual({ text: 'Tailscale · pair again for the home network', warn: true });
  });
});
