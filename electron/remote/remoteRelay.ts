/**
 * The in-window relay to paired computers (Dec 3 2026): another computer's shared session opens in this app's main
 * window instead of a second window that runs that computer's whole dashboard again.
 *
 *   main window page ─IPC─▶ hub.open(id) ─ sign in (deps.signIn) ─▶ ONE socket per computer ─▶ <computer>/ws
 *                    ─IPC─▶ hub.send(id, msg)      relayOutbound: the four terminal messages only
 *                    ◀─IPC─ deps.emit(event)       readInbound: slim sessions + frames of watched terminals
 *
 * The session token stays in this process: the page only ever sees what readInbound lets through. A relay nobody
 * shows closes RELAY_IDLE_CLOSE_MS later, so switching back soon reuses it. A drop reconnects with RELAY_BACKOFF_MS;
 * a 4001 (the computer no longer knows the session: it restarted, or it expired) signs in afresh first.
 *
 * Electron-free and socket-free (both injected), so test/remoteRelay.test.ts runs it against a real local `ws` server.
 */
import type { RemoteRelayEvent, RemoteRelaySession, RemoteRelayState } from '../../src/types/electron.js'
import { readInbound, relayBackoff, relayOutbound, relaySocketUrl, RELAY_IDLE_CLOSE_MS } from './relayRules.js'

/** The part of a `ws` client socket the hub uses. */
export interface RelaySocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: unknown) => void): unknown
  on(event: 'close', listener: (code: number) => void): unknown
  on(event: 'error', listener: (err: unknown) => void): unknown
}

export type RelaySignIn =
  /** `pin`: the computer's TLS pin for an https origin (Dec 24 2026); the socket is opened only to that certificate. */
  | { ok: true; origin: string; token: string; pin?: string | null }
  | { ok: false; state: 'pending' | 'revoked' | 'offline' | 'error'; message: string }

export interface RelayDeps {
  /** A session for this computer: the one already held unless `fresh`, else a new sign-in. */
  signIn(id: string, fresh: boolean): Promise<RelaySignIn>
  /** The relay closed: the held session is no longer this relay's. */
  release(id: string): void
  /** Open the socket; with `pin`, only to a certificate with that SHA-256 (pinnedTransport.ts). */
  connect(url: string, headers: Record<string, string>, pin?: string | null): RelaySocketLike
  emit(event: RemoteRelayEvent): void
  /** This computer's presence id on that computer: stable while the app runs. */
  clientId(id: string): string
  /** This computer's name, as that computer's devices list shows it. */
  label(): string
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(timer: unknown): void
}

const OPEN = 1
const SIGN_IN_FAILED = 'Couldn’t sign in to that computer. Retrying.'
const LOST = 'Connection lost. Reconnecting…'

interface Relay {
  id: string
  refs: number
  socket: RelaySocketLike | null
  connecting: boolean
  state: RemoteRelayState
  message: string | null
  sessions: Map<string, RemoteRelaySession>
  /** Each shared session's project folder, for the `/` list's catalog lookup: never sent to the page. */
  paths: Map<string, string | null>
  /** Terminals the page subscribed to on this socket: only their frames pass. */
  watched: Set<string>
  attempt: number
  /** Sign in afresh on the next connect: the computer refused the held session. */
  fresh: boolean
  retryTimer: unknown
  idleTimer: unknown
  closed: boolean
}

export interface RelayHub {
  /** A panel shows this computer: connect (or join the connection) and replay its state and sessions. */
  open(id: string): void
  /** That panel went: the relay closes RELAY_IDLE_CLOSE_MS after its last one. */
  close(id: string): void
  /** Pass one of the page's messages on. False when it isn't allowed or the socket isn't open. */
  send(id: string, raw: unknown): boolean
  /** The computer was removed here: close at once. */
  forget(id: string): void
  closeAll(): void
  /**
   * The project folder of a session this computer shares, for its `/` list (Dec 14 2026): null when it reported
   * none, undefined when the relay doesn't know that session (not open, not shared, or gone).
   */
  projectPathOf(id: string, sessionId: string): string | null | undefined
  /** Tests only. */
  stateOf(id: string): RemoteRelayState | null
}

export function createRelayHub(deps: RelayDeps): RelayHub {
  const relays = new Map<string, Relay>()

  const setState = (r: Relay, state: RemoteRelayState, message: string | null = null): void => {
    r.state = state
    r.message = message
    deps.emit({ id: r.id, kind: 'state', state, message })
  }

  const scheduleRetry = (r: Relay): void => {
    if (r.closed || r.refs === 0 || r.retryTimer !== null) return
    const wait = relayBackoff(r.attempt)
    r.attempt += 1
    r.retryTimer = deps.setTimeout(() => {
      r.retryTimer = null
      void connect(r)
    }, wait)
  }

  const onMessage = (r: Relay, raw: string): void => {
    const inbound = readInbound(raw)
    if (!inbound) return
    switch (inbound.kind) {
      case 'snapshot':
        r.sessions = new Map(inbound.sessions.map((s) => [s.sessionId, s]))
        r.paths = new Map(inbound.paths)
        deps.emit({ id: r.id, kind: 'sessions', sessions: [...r.sessions.values()] })
        return
      case 'session':
        r.sessions.set(inbound.session.sessionId, inbound.session)
        r.paths.set(inbound.session.sessionId, inbound.path)
        deps.emit({ id: r.id, kind: 'session', session: inbound.session })
        return
      case 'removed':
        r.sessions.delete(inbound.sessionId)
        r.paths.delete(inbound.sessionId)
        deps.emit({ id: r.id, kind: 'removed', sessionId: inbound.sessionId })
        return
      case 'terminal':
        if (r.watched.has(inbound.terminalId)) deps.emit({ id: r.id, kind: 'frame', data: inbound.raw })
        return
      case 'denied':
        deps.emit({ id: r.id, kind: 'frame', data: inbound.json })
    }
  }

  async function connect(r: Relay): Promise<void> {
    if (r.closed || r.socket || r.connecting) return
    r.connecting = true
    if (r.state !== 'connecting') setState(r, 'connecting')
    let signed: RelaySignIn
    try {
      signed = await deps.signIn(r.id, r.fresh)
    } catch {
      signed = { ok: false, state: 'error', message: SIGN_IN_FAILED }
    }
    r.connecting = false
    if (r.closed) return
    if (!signed.ok) {
      // tsconfig.electron.json isn't strict, so the union doesn't narrow on `ok` by itself.
      const failed = signed as Extract<RelaySignIn, { ok: false }>
      setState(r, failed.state, failed.message)
      // A removed computer stays removed: only a new open (a click) asks again.
      if (failed.state !== 'revoked') scheduleRetry(r)
      return
    }
    r.fresh = false
    let socket: RelaySocketLike
    try {
      socket = deps.connect(relaySocketUrl(signed.origin, deps.clientId(r.id), deps.label()), {
        Cookie: `auth_token=${signed.token}`,
        // The computer refuses a socket whose Origin names another host (CSWSH guard): this one is its own.
        Origin: signed.origin,
      }, signed.pin ?? null)
    } catch {
      setState(r, 'error', SIGN_IN_FAILED)
      scheduleRetry(r)
      return
    }
    r.socket = socket
    r.watched = new Set()
    socket.on('open', () => {
      if (r.socket !== socket) return
      setState(r, 'open')
    })
    socket.on('message', (data: unknown) => {
      if (r.socket !== socket) return
      // Only a socket the computer talks on counts as a good connection: one that refuses the session accepts the
      // upgrade and closes it at once (4001), and resetting on 'open' would sign in again every second.
      r.attempt = 0
      onMessage(r, typeof data === 'string' ? data : String(data))
    })
    socket.on('close', (code: number) => {
      if (r.socket !== socket) return
      r.socket = null
      r.watched = new Set()
      if (r.closed) return
      if (code === 4001) r.fresh = true
      setState(r, 'offline', LOST)
      scheduleRetry(r)
    })
    // `close` follows every error; nothing to do here but keep it from being an unhandled 'error' event.
    socket.on('error', () => undefined)
  }

  const teardown = (r: Relay): void => {
    r.closed = true
    if (r.retryTimer !== null) deps.clearTimeout(r.retryTimer)
    if (r.idleTimer !== null) deps.clearTimeout(r.idleTimer)
    r.retryTimer = null
    r.idleTimer = null
    const socket = r.socket
    r.socket = null
    try {
      socket?.close(1000, 'closed')
    } catch {
      // Already closing.
    }
    relays.delete(r.id)
    deps.release(r.id)
  }

  return {
    open(id) {
      let r = relays.get(id)
      if (!r) {
        r = {
          id, refs: 0, socket: null, connecting: false, state: 'connecting', message: null, sessions: new Map(), paths: new Map(),
          watched: new Set(), attempt: 0, fresh: false, retryTimer: null, idleTimer: null, closed: false,
        }
        relays.set(id, r)
      }
      r.refs += 1
      if (r.idleTimer !== null) {
        deps.clearTimeout(r.idleTimer)
        r.idleTimer = null
      }
      deps.emit({ id, kind: 'state', state: r.state, message: r.message })
      if (r.sessions.size > 0) deps.emit({ id, kind: 'sessions', sessions: [...r.sessions.values()] })
      // A click is a new ask: a computer that refused or was unreachable gets tried again now.
      if (!r.socket && !r.connecting) {
        if (r.retryTimer !== null) {
          deps.clearTimeout(r.retryTimer)
          r.retryTimer = null
        }
        r.attempt = 0
        void connect(r)
      }
    },
    close(id) {
      const r = relays.get(id)
      if (!r) return
      r.refs = Math.max(0, r.refs - 1)
      if (r.refs > 0 || r.idleTimer !== null) return
      r.idleTimer = deps.setTimeout(() => {
        r.idleTimer = null
        if (r.refs === 0) teardown(r)
      }, RELAY_IDLE_CLOSE_MS)
    },
    send(id, raw) {
      const r = relays.get(id)
      if (!r?.socket || r.socket.readyState !== OPEN) return false
      const out = relayOutbound(raw)
      if (!out) return false
      if (out.type === 'terminal_subscribe') r.watched.add(out.terminalId)
      else if (out.type === 'terminal_disconnect') r.watched.delete(out.terminalId)
      r.socket.send(out.json)
      return true
    },
    forget(id) {
      const r = relays.get(id)
      if (r) teardown(r)
    },
    closeAll() {
      for (const r of [...relays.values()]) teardown(r)
    },
    projectPathOf(id, sessionId) {
      const r = relays.get(id)
      if (!r || r.closed || !r.sessions.has(sessionId)) return undefined
      return r.paths.get(sessionId) ?? null
    },
    stateOf(id) {
      return relays.get(id)?.state ?? null
    },
  }
}
