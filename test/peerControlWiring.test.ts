// Peer control's real gates (Dec 8 2026 review): how a request reached this computer (channelOf) and which paired
// computer sent it (computerOf). The device store, sign-in and hosted config are mocked: nothing here opens the real
// sessions.db or reads a real token.
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hosted = vi.hoisted(() => ({ value: null as unknown }));
const bearer = vi.hoisted(() => ({ value: null as unknown }));
const devices = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../server/hostedConfig.js', () => ({ getHostedConfig: () => hosted.value }));
vi.mock('../server/authManager.js', () => ({ bearerSession: () => bearer.value }));
vi.mock('../server/mobile/deviceStore.js', () => ({
  sqliteMobileDeviceStore: { get: (id: string) => devices.get(id) ?? null, listLive: () => [...devices.values()] },
}));

const { channelOf, computerOf } = await import('../server/peerControl/wiring.js');

const reqFrom = (remoteAddress: string): Request => ({ socket: { remoteAddress }, headers: {} }) as unknown as Request;

beforeEach(() => {
  hosted.value = null;
  bearer.value = null;
  devices.clear();
});

describe('channelOf', () => {
  it('names each kind of address', () => {
    expect(channelOf(reqFrom('100.70.1.2'))).toBe('tailnet');
    expect(channelOf(reqFrom('::ffff:100.70.1.2'))).toBe('tailnet');
    expect(channelOf(reqFrom('192.168.4.51'))).toBe('lan');
    expect(channelOf(reqFrom('::ffff:10.0.0.3'))).toBe('lan');
    expect(channelOf(reqFrom('fd8c:94c9:2886:1::5'))).toBe('lan');
    expect(channelOf(reqFrom('fe80::1'))).toBe('lan');
    expect(channelOf(reqFrom('127.0.0.1'))).toBe('local');
    expect(channelOf(reqFrom('::1'))).toBe('local');
    expect(channelOf(reqFrom('203.0.113.9'))).toBe('public');
    expect(channelOf(reqFrom(''))).toBe('public');
  });

  it('is https for a TLS socket from the LAN or the Internet (a pinned same-port HTTPS client)', () => {
    const tlsFrom = (remoteAddress: string): Request => ({ socket: { remoteAddress, encrypted: true }, headers: {} }) as unknown as Request;
    expect(channelOf(tlsFrom('192.168.4.51'))).toBe('https');
    expect(channelOf(tlsFrom('::ffff:10.0.0.3'))).toBe('https');
    expect(channelOf(tlsFrom('203.0.113.9'))).toBe('https');
    expect(channelOf(tlsFrom('100.70.1.2'))).toBe('https');
    // This computer stays local, TLS or not; a socket that only claims a truthy non-boolean stays plain.
    expect(channelOf(tlsFrom('127.0.0.1'))).toBe('local');
    expect(channelOf({ socket: { remoteAddress: '192.168.4.51', encrypted: 'yes' }, headers: {} } as unknown as Request)).toBe('lan');
  });

  it('is https behind a hosted (TLS) setup', () => {
    hosted.value = { publicUrl: 'https://example.test' };
    expect(channelOf(reqFrom('127.0.0.1'))).toBe('https');
  });
});

describe('computerOf', () => {
  const desktop = (over: Record<string, unknown> = {}) => ({ id: 'c1', label: 'Air', platform: 'desktop', status: 'active', ...over });

  it('names an active paired computer from its Bearer session', () => {
    devices.set('c1', desktop());
    bearer.value = { computerId: 'c1' };
    expect(computerOf(reqFrom('100.70.1.2'))).toEqual({ id: 'c1', label: 'Air' });
  });

  it('is null for no Bearer, a phone’s session, a pending or revoked computer, or a phone record', () => {
    expect(computerOf(reqFrom('100.70.1.2'))).toBeNull();
    bearer.value = { deviceId: 'p1' };
    expect(computerOf(reqFrom('100.70.1.2'))).toBeNull();
    bearer.value = { computerId: 'c1' };
    for (const over of [{ status: 'pending' }, { status: 'revoked' }, { platform: 'ios' }]) {
      devices.set('c1', desktop(over));
      expect(computerOf(reqFrom('100.70.1.2')), JSON.stringify(over)).toBeNull();
    }
  });
});
