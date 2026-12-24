// Project transfer's channel rule (server/projectTransfer/wiring.ts `secureChannel`): Tailscale, a hosted server's
// HTTPS front, or (Dec 24 2026) a TLS socket of the same-port HTTPS, from anywhere. Never plain HTTP over a LAN or the
// Internet. The hosted config is mocked; nothing here opens sessions.db or reads a token.
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hosted = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../server/hostedConfig.js', () => ({ getHostedConfig: () => hosted.value }));
vi.mock('../server/authManager.js', () => ({ bearerSession: () => null }));
vi.mock('../server/mobile/deviceStore.js', () => ({ sqliteMobileDeviceStore: { get: () => null } }));

const { secureChannel } = await import('../server/projectTransfer/wiring.js');

const req = (remoteAddress: string, encrypted?: unknown): Request =>
  ({ socket: { remoteAddress, ...(encrypted === undefined ? {} : { encrypted }) }, headers: {} }) as unknown as Request;

beforeEach(() => {
  hosted.value = null;
});

describe('secureChannel', () => {
  it('takes Tailscale, mapped or not', () => {
    expect(secureChannel(req('100.70.1.2'))).toBe(true);
    expect(secureChannel(req('::ffff:100.70.1.2'))).toBe(true);
  });

  it('takes a TLS socket from the LAN or the Internet', () => {
    expect(secureChannel(req('192.168.4.51', true))).toBe(true);
    expect(secureChannel(req('203.0.113.9', true))).toBe(true);
  });

  it('refuses plain HTTP from the LAN or the Internet, and a socket that only claims a non-boolean', () => {
    expect(secureChannel(req('192.168.4.51'))).toBe(false);
    expect(secureChannel(req('203.0.113.9'))).toBe(false);
    expect(secureChannel(req('192.168.4.51', 'yes'))).toBe(false);
  });

  it('takes anything behind a hosted HTTPS front', () => {
    hosted.value = { runtimeOrigin: 'https://example.test' };
    expect(secureChannel(req('127.0.0.1'))).toBe(true);
  });
});
