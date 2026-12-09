/**
 * The peer-control router with this server's real parts (docs/feature/server/peer-control.md): paired computers
 * from the device store, the remote-device visibility rule, the channel from the socket, and the two records in
 * the data folder.
 */
import type { Request, Router } from 'express';
import type { Room, Session } from '../../src/types/index.js';
import { bearerSession } from '../authManager.js';
import { getHostedConfig } from '../hostedConfig.js';
import { sqliteMobileDeviceStore } from '../mobile/deviceStore.js';
import { isPrivateLanAddress, isTailnetAddress } from '../networkInfo.js';
import { isLocalRequest } from '../requestLocality.js';
import { canSeeSession } from '../sessionVisibility.js';
import { createPeerActivityLog, createPeerLevelStore, peerControlDataDir } from './records.js';
import { createPeerControlRouter, type PeerChannel } from './router.js';

export interface PeerControlWiring {
  sessions(): Session[];
  rooms(): Room[];
}

/** The peer address without an IPv4-mapped prefix. */
function peerAddressOf(req: Request): string {
  const raw = req.socket?.remoteAddress ?? '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

/** IPv6 unique-local (fc00::/7) and link-local (fe80::/10): a home network, like RFC 1918. */
function isPrivateV6(address: string): boolean {
  const a = address.toLowerCase();
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

export function channelOf(req: Request): PeerChannel {
  if (getHostedConfig() !== null) return 'https';
  const address = peerAddressOf(req);
  if (address === '127.0.0.1' || address === '::1') return 'local';
  if (isTailnetAddress(address)) return 'tailnet';
  if (isPrivateLanAddress(address) || isPrivateV6(address)) return 'lan';
  return 'public';
}

/** A paired computer's active session, by its Bearer token only (never a cookie). */
export function computerOf(req: Request): { id: string; label: string } | null {
  const session = bearerSession(req);
  if (!session?.computerId) return null;
  const record = sqliteMobileDeviceStore.get(session.computerId);
  if (!record || record.status !== 'active' || record.platform !== 'desktop') return null;
  return { id: record.id, label: record.label };
}

export function createPeerControlWiring(wiring: PeerControlWiring): Router {
  const dir = peerControlDataDir();
  return createPeerControlRouter({
    isLocal: (req) => isLocalRequest(req),
    computerOf,
    channelOf,
    sessions: wiring.sessions,
    rooms: wiring.rooms,
    canSee: (s) => canSeeSession(false, s),
    pairedComputers: () =>
      sqliteMobileDeviceStore
        .listLive()
        .filter((d) => d.platform === 'desktop' && d.status === 'active')
        .map((d) => ({ id: d.id, label: d.label, lastSeenAt: d.lastSeenAt ?? null })),
    levels: createPeerLevelStore(dir),
    activity: createPeerActivityLog(dir),
  });
}
