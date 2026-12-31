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
import { isEncryptedSocket } from '../lanTls.js';
import { isLocalRequest } from '../requestLocality.js';
import { canSeeSession } from '../sessionVisibility.js';
import { loadFullComputers, notePeerClient } from './fullComputers.js';
import { hasWindowKey } from '../computersRouter.js';
import { createPeerActivityLog, createPeerLevelStore, peerControlDataDir } from './records.js';
import { createPeerControlRouter, type PeerActDeps, type PeerAskDeps, type PeerChannel, type PeerControlRouterDeps, type PeerQueueDeps } from './router.js';
import { WS_TYPES } from '../constants.js';
import { createAskBook, type PromptState } from './asks.js';
import { createInternalClient, type InternalClient } from '../mcp/client.js';
import { getMcpPort } from '../mcp/runtime.js';
import { internalAuthToken } from '../mcp/internalAuth.js';

export interface PeerControlWiring {
  sessions(): Session[];
  rooms(): Room[];
  /** Plan Part E: a team member's grant rule (router.ts `memberRule`). Absent: no member is ever recognised. */
  memberRule?: PeerControlRouterDeps['memberRule'];
  /** A team member's device: never listed among the paired computers the owner turns Peer Control on for. */
  isMember?: (computerId: string) => boolean;
  /** This launch's window key: turning Full control on needs it. Null on a server without a window. */
  windowKey?: string | null;
  /** Plan Part E: a member's `files` and `canStart` switches (router.ts `memberGrant`). */
  memberGrant?: PeerControlRouterDeps['memberGrant'];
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
  // The same-port HTTPS (lanTls.ts), which a client reaches only with this computer's pin: encrypted from anywhere.
  if (isEncryptedSocket(req.socket)) return 'https';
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

/**
 * Acts through this server's own routes over loopback: as `mcp:peer:<computerId>` for a central (the central rails), as
 * `peer:<computerId>` for a person at that computer's window (Dec 19 2026). Both calls come from loopback, so this
 * server's routes treat them as this Mac, not as a remote device: the router is the boundary (it keeps to shared
 * sessions and the level), and kill/archive never fall back to a pid (`peer:` is treated as `mcp:` there).
 */
export function createPeerActDeps(): PeerActDeps {
  const clients = new Map<string, InternalClient>();
  const clientFor = (computerId: string, as: 'person' | 'central'): InternalClient => {
    const key = `${as === 'person' ? 'peer' : 'mcp:peer'}:${computerId.slice(0, 8)}`;
    let c = clients.get(key);
    if (!c) {
      c = createInternalClient({
        port: () => {
          const port = getMcpPort();
          if (port === null) throw new Error('AASC has not said which port it listens on yet');
          return port;
        },
        clientId: key,
        authToken: internalAuthToken,
      });
      clients.set(key, c);
      if (as === 'person') notePeerClient(key, computerId);
    }
    return c;
  };
  return {
    async call(computerId, call, as) {
      const c = clientFor(computerId, as);
      const r = call.method === 'PUT' ? await c.put(call.path, call.body) : await c.post(call.path, call.body);
      return { status: r.status, data: r.data };
    },
  };
}

/** A session's stored queue, and a save that tells this computer's windows, as POST …/queue/items does. */
export function createPeerQueueDeps(): PeerQueueDeps {
  return {
    get: async (sessionId) => (await import('../db.js')).getSessionQueue(sessionId)?.items ?? [],
    async update(sessionId, change) {
      // db.js opens SQLite when it loads: loaded on first use, so importing this module stays cheap. From the read to
      // the write below nothing is awaited, so no other save lands between them.
      const [db, { serverQueueSender }] = await Promise.all([import('../db.js'), import('../queueItemSend.js')]);
      const current = db.getSessionQueue(sessionId);
      const changed = change(current?.items ?? []);
      if (changed === null) return false;
      // Taking out a prompt that is being sent stops its keystrokes.
      const items = serverQueueSender()?.heal(sessionId, changed, true).items ?? changed;
      const record = db.upsertSessionQueue(sessionId, items, current?.automation ?? null);
      void import('../wsManager.js').then(({ broadcast }) => broadcast({
        type: WS_TYPES.QUEUE_UPDATE, sessionId, items: record.items, automation: record.automation, updatedAt: record.updatedAt, originClientId: null,
      }));
      return true;
    },
  };
}

export function createPeerControlWiring(wiring: PeerControlWiring): Router {
  const dir = peerControlDataDir();
  const levels = createPeerLevelStore(dir);
  const memberRuleOf = (id: string) => wiring.memberRule?.(id) ?? null;
  loadFullComputers(levels.list(), memberRuleOf);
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
        .filter((d) => d.platform === 'desktop' && d.status === 'active' && !wiring.isMember?.(d.id))
        .map((d) => ({ id: d.id, label: d.label, lastSeenAt: d.lastSeenAt ?? null, origin: d.origin === 'account' ? 'account' as const : 'code' as const })),
    levels,
    mayGrantFull: (req) => !wiring.windowKey || hasWindowKey(req, wiring.windowKey),
    // What a live connection may see changed: it is closed, and comes back with the right list and nothing it held.
    onLevelsChanged: () => {
      const changed = loadFullComputers(levels.list(), memberRuleOf);
      if (changed.length > 0) void import('../wsManager.js').then(({ disconnectDevice }) => changed.forEach((id) => disconnectDevice(id)));
    },
    activity: createPeerActivityLog(dir),
    asks: createPeerAskDeps(),
    acts: createPeerActDeps(),
    queue: createPeerQueueDeps(),
    ...(wiring.memberRule ? { memberRule: wiring.memberRule } : {}),
    ...(wiring.memberGrant ? { memberGrant: wiring.memberGrant } : {}),
  });
}
