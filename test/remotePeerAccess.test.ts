// The desktop's side of peer control (electron/remote/peerAccess.ts): the session it hands the server carries the
// computer's TLS pin as `fp` (encrypted-only network access, Dec 24 2026), the field server/peers/peerAccess.ts reads.
import { describe, it, expect, vi } from 'vitest';

const relay = vi.hoisted(() => ({ signIn: vi.fn() }));
vi.mock('../electron/ipc/remoteHandlers.js', () => ({
  listRemotes: () => [],
  relayLabel: () => 'Test Mac',
  relaySignIn: relay.signIn,
}));

const { createPeerAccess } = await import('../electron/remote/peerAccess.js');
import type { PeerSession as ServerPeerSession } from '../server/peers/peerAccess.js';

const PIN = 'ab'.repeat(32);

describe('createPeerAccess', () => {
  it('passes a pinned https sign-in on with its pin as `fp`, the shape the server reads', async () => {
    relay.signIn.mockResolvedValueOnce({ ok: true, origin: 'https://192.168.1.20:3333', token: 't', pin: PIN });
    const session: ServerPeerSession = await createPeerAccess().session('abc', false);
    expect(session).toEqual({ ok: true, origin: 'https://192.168.1.20:3333', token: 't', via: 'https', fp: PIN });
  });

  it('adds no `fp` for Tailscale or a hosted server', async () => {
    relay.signIn.mockResolvedValueOnce({ ok: true, origin: 'http://100.101.102.103:3333', token: 't' });
    expect(await createPeerAccess().session('abc', false)).toEqual({ ok: true, origin: 'http://100.101.102.103:3333', token: 't', via: 'tailnet' });
  });
});
