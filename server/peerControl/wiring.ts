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
import { createPeerControlRouter, type PeerActDeps, type PeerAskDeps, type PeerChannel } from './router.js';
import { createAskBook, type PromptState } from './asks.js';
import { createInternalClient, type InternalClient } from '../mcp/client.js';
import { getMcpPort } from '../mcp/runtime.js';
import { internalAuthToken } from '../mcp/internalAuth.js';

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

const PROMPT_STATES: ReadonlySet<string> = new Set(['pending', 'submitted', 'unconfirmed', 'unknown-command', 'stopped', 'gave-up', 'failed']);

/**
 * R2 asks through this server's own prompt route, over loopback, as a central's prompt: the client id
 * `mcp:peer:<computerId>` brings the central rails (hands-off, a person driving, Esc) and no remote-device rules, which
 * the router has already applied (shared sessions only). The request key makes a repeat replay, never type twice.
 */
export function createPeerAskDeps(): PeerAskDeps {
  const clientFor = (computerKey: string): InternalClient =>
    createInternalClient({
      port: () => {
        const port = getMcpPort();
        if (port === null) throw new Error('AASC has not said which port it listens on yet');
        return port;
      },
      clientId: `mcp:peer:${computerKey}`,
      authToken: internalAuthToken,
    });
  const seg = encodeURIComponent;
  return {
    book: createAskBook(),
    async deliver(sessionId, text, promptKey) {
      const r = await clientFor(promptKey.split('.')[1] ?? 'peer').post(`/sessions/${seg(sessionId)}/prompt`, { text, mode: 'now', key: promptKey });
      if (r.ok) return { ok: true };
      const body = r.data as { code?: unknown } | null;
      return { ok: false, code: typeof body?.code === 'string' ? body.code : r.status === 0 ? 'error' : `status-${r.status}` };
    },
    async promptState(sessionId, promptKey): Promise<PromptState> {
      const r = await clientFor(promptKey.split('.')[1] ?? 'peer').get(`/sessions/${seg(sessionId)}/prompt/${seg(promptKey)}`);
      const state = (r.data as { data?: { state?: unknown } } | null)?.data?.state;
      return r.ok && typeof state === 'string' && PROMPT_STATES.has(state) ? (state as PromptState) : null;
    },
  };
}

/** R3 acts through this server's own routes over loopback, as `mcp:peer:<computerId>` (the central rails). */
export function createPeerActDeps(): PeerActDeps {
  const clients = new Map<string, InternalClient>();
  const clientFor = (computerId: string): InternalClient => {
    const key = computerId.slice(0, 8);
    let c = clients.get(key);
    if (!c) {
      c = createInternalClient({
        port: () => {
          const port = getMcpPort();
          if (port === null) throw new Error('AASC has not said which port it listens on yet');
          return port;
        },
        clientId: `mcp:peer:${key}`,
        authToken: internalAuthToken,
      });
      clients.set(key, c);
    }
    return c;
  };
  return {
    async call(computerId, call) {
      const c = clientFor(computerId);
      const r = call.method === 'PUT' ? await c.put(call.path, call.body) : await c.post(call.path, call.body);
      return { status: r.status, data: r.data };
    },
  };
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
    asks: createPeerAskDeps(),
    acts: createPeerActDeps(),
  });
}
