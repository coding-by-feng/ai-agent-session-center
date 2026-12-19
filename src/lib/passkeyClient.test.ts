// Dec 18 2026: the browser side of fingerprint / face sign-in. Names for the button and the list, the
// IP-address rule (WebAuthn needs a host name), and the one-time offer's marks.
import { describe, it, expect, beforeEach } from 'vitest';
import { deviceLabel, isIpHost, markPasswordSignIn, offerState, passkeysUsable, setOfferState, recentPasswordSignIn, clearPasswordSignIn, unlockName } from './passkeyClient';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; moto g06) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36';

describe('names', () => {
  it('calls each device’s unlock by its own name; an iPad says Macintosh but has touch points', () => {
    expect(unlockName(MAC, 0)).toBe('Touch ID');
    expect(unlockName(MAC, 5)).toBe('Face ID or Touch ID');
    expect(unlockName(IPHONE, 5)).toBe('Face ID or Touch ID');
    expect(unlockName(ANDROID, 5)).toBe('fingerprint');
    expect(unlockName(WINDOWS, 0)).toBe('Windows Hello');
    expect(deviceLabel(MAC, 0)).toBe('Mac · Touch ID');
    expect(deviceLabel(MAC, 5)).toBe('iPad · Face ID or Touch ID');
    expect(deviceLabel(ANDROID, 5)).toBe('Android · fingerprint');
    expect(deviceLabel(WINDOWS, 0)).toBe('Windows PC · Windows Hello');
  });
});

describe('where it can work', () => {
  it('an IP address is never a passkey site', () => {
    expect(isIpHost('192.168.4.51')).toBe(true);
    expect(isIpHost('[fd00::1]')).toBe(true);
    expect(isIpHost('fd00::1')).toBe(true);
    expect(isIpHost('mac.tail1234.ts.net')).toBe(false);
    expect(isIpHost('localhost')).toBe(false);
  });

  it('jsdom (no secure context, no WebAuthn) is not usable', async () => {
    expect(await passkeysUsable()).toBe(false);
  });
});

describe('the one-time offer', () => {
  beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });

  it('a password sign-in marks this tab until the offer is answered (a remount reads it again)', () => {
    expect(recentPasswordSignIn()).toBe(false);
    markPasswordSignIn();
    expect(recentPasswordSignIn()).toBe(true);
    expect(recentPasswordSignIn()).toBe(true);
    clearPasswordSignIn();
    expect(recentPasswordSignIn()).toBe(false);
  });

  it('remembers added / dismissed per address', () => {
    expect(offerState('a.ts.net')).toBeNull();
    setOfferState('dismissed', 'a.ts.net');
    expect(offerState('a.ts.net')).toBe('dismissed');
    expect(offerState('b.ts.net')).toBeNull();
  });
});
