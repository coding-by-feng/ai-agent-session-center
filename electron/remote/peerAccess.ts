/**
 * The narrow view of the paired computers that the embedded server is handed (peer control, Dec 8 2026,
 * server/peers/peerAccess.ts): a list without secrets, and a signed-in session through the same path the in-window
 * relay uses (`relaySignIn`: the held session first, so a central's reads never push the relay's session out). The
 * device token stays in the main process's store; the server gets only a session token, held in memory.
 */
import type { RemoteComputer } from '../../src/types/electron.js'
import { listRemotes, relayLabel, relaySignIn } from '../ipc/remoteHandlers.js'
import { peerViaOf, type PeerVia } from './peerVia.js'

export interface PeerInfo {
  id: string
  name: string
  status: 'active' | 'pending' | 'revoked'
  origin: 'link' | 'account' | 'team'
  lastSeenAt: number | null
}

export type PeerSession =
  /**
   * `fp`: the computer's TLS pin for an https origin (Dec 24 2026), the field server/peers/peerAccess.ts reads:
   * peerClient.ts checks the certificate against it before sending.
   */
  | { ok: true; origin: string; token: string; via: PeerVia; fp?: string }
  | { ok: false; state: 'pending' | 'revoked' | 'offline' | 'error'; message: string }

export interface PeerAccess {
  list(): PeerInfo[]
  session(id: string, fresh: boolean): Promise<PeerSession>
  selfName(): string
}

function infoOf(r: RemoteComputer): PeerInfo {
  return { id: r.id, name: r.name, status: r.status, origin: r.origin ?? 'link', lastSeenAt: r.lastSeenAt }
}

async function signedIn(id: string, fresh: boolean): Promise<PeerSession> {
  const result = await relaySignIn(id, fresh)
  // `in`, not `!result.ok`: tsconfig.electron.json is not strict, and only `in` narrows the union there.
  if ('state' in result) return { ok: false, state: result.state, message: result.message }
  return { ok: true, origin: result.origin, token: result.token, via: peerViaOf(result.origin), ...(result.pin ? { fp: result.pin } : {}) }
}

export function createPeerAccess(): PeerAccess {
  // One sign-in at a time per computer (review, Dec 8 2026): parallel tool calls, or two centrals, asking at once
  // would each sign in, and every extra session counts against the other computer's four and can push out the
  // window's. Callers that ask while one is in flight share its answer.
  const inflight = new Map<string, Promise<PeerSession>>()
  return {
    list: () => listRemotes().map(infoOf),
    session(id, fresh) {
      const key = `${id}:${fresh ? 'fresh' : 'held'}`
      const pending = inflight.get(key)
      if (pending) return pending
      const next = signedIn(id, fresh).finally(() => inflight.delete(key))
      inflight.set(key, next)
      return next
    },
    selfName: () => relayLabel(),
  }
}
