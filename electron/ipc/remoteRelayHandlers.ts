/**
 * IPC for the in-window relay to paired computers (Dec 3 2026, electron/remote/remoteRelay.ts).
 *
 *   remote:relayOpen(id)        a panel shows that computer's session: connect, or join the connection
 *   remote:relayClose(id)       that panel went (the relay closes a minute after the last one)
 *   remote:relaySend(id, msg)   one terminal message (fire-and-forget: keystrokes)
 *   remote:relayEvent           → the page: state, sessions, frames of the terminals it watches
 *   remote:relayCommands(id, sessionId, cli)   that computer's `/` list for one shared session (Dec 14 2026)
 *
 * Registered by the Full app's main.ts only: this module imports `ws`, which the Client editions don't ship
 * (electron-builder.client-base.cjs leaves node_modules out), and they have no in-window panel.
 * Every call is refused unless it comes from this app's own dashboard page, like the other remote channels.
 */
import { ipcMain, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { WebSocket, type ClientOptions } from 'ws'
import { pinnedWsOptions } from '../remote/pinnedTransport.js'
import type { RemoteRelayEvent } from '../../src/types/electron.js'
import { createRelayHub, type RelayHub, type RelaySocketLike } from '../remote/remoteRelay.js'
import { createRemoteCommands } from '../remote/remoteCommands.js'
import { releaseSession, whenForgotten } from '../remote/heldSessions.js'
import { isFromLocalApp, relayLabel, relaySignIn } from './remoteHandlers.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A computer that accepts the connection but never answers the handshake counts as a drop after this long. */
const HANDSHAKE_TIMEOUT_MS = 10_000

let hub: RelayHub | null = null
/** Which pages opened which computers, and how many times: a closed or reloaded page lets go of all of them. */
const opened = new Map<WebContents, Map<string, number>>()
const clientIds = new Map<string, string>()
/** Pages whose close and reload are already watched (once each, however often they open). */
const watchedPages = new WeakSet<WebContents>()

function emit(event: RemoteRelayEvent): void {
  for (const [contents, ids] of opened) {
    if (!ids.has(event.id) || contents.isDestroyed()) continue
    contents.send('remote:relayEvent', event)
  }
}

function releasePage(contents: WebContents): void {
  const ids = opened.get(contents)
  if (!ids) return
  opened.delete(contents)
  for (const [id, count] of ids) for (let i = 0; i < count; i += 1) hub?.close(id)
}

export function registerRemoteRelayHandlers(): void {
  hub = createRelayHub({
    signIn: relaySignIn,
    release: releaseSession,
    // A pinned https computer: the socket is opened only once its certificate matched the pin, before the cookie is sent.
    connect: (url, headers, pin) => new WebSocket(url, {
      headers, handshakeTimeout: HANDSHAKE_TIMEOUT_MS, ...(pin ? pinnedWsOptions(pin) : {}),
    } as ClientOptions) as unknown as RelaySocketLike,
    emit,
    clientId: (id) => {
      let clientId = clientIds.get(id)
      if (!clientId) {
        clientId = `aasc-desktop-${randomUUID()}`
        clientIds.set(id, clientId)
      }
      return clientId
    },
    label: relayLabel,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  })
  whenForgotten((id) => hub?.forget(id))

  ipcMain.handle('remote:relayOpen', (e, id: unknown) => {
    if (!isFromLocalApp(e) || typeof id !== 'string' || !UUID.test(id)) return false
    const contents = e.sender
    if (!watchedPages.has(contents)) {
      watchedPages.add(contents)
      contents.once('destroyed', () => releasePage(contents))
      // A reload keeps the WebContents but starts a new page, which opens again what it shows.
      contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) releasePage(contents)
      })
    }
    let ids = opened.get(contents)
    if (!ids) {
      ids = new Map()
      opened.set(contents, ids)
    }
    ids.set(id, (ids.get(id) ?? 0) + 1)
    hub?.open(id)
    return true
  })

  ipcMain.handle('remote:relayClose', (e, id: unknown) => {
    if (!isFromLocalApp(e) || typeof id !== 'string') return false
    const ids = opened.get(e.sender)
    const count = ids?.get(id) ?? 0
    if (!ids || count === 0) return false
    if (count === 1) ids.delete(id)
    else ids.set(id, count - 1)
    hub?.close(id)
    return true
  })

  const commandsFor = createRemoteCommands({
    signIn: relaySignIn,
    projectPathOf: (id, sessionId) => hub?.projectPathOf(id, sessionId),
  })
  ipcMain.handle('remote:relayCommands', async (e, id: unknown, sessionId: unknown, cli: unknown) => {
    if (!isFromLocalApp(e) || typeof id !== 'string' || !UUID.test(id)) return null
    // Only a page showing this computer may ask about its sessions.
    if (!opened.get(e.sender)?.get(id)) return null
    const result = await commandsFor(id, sessionId, cli)
    return 'catalog' in result ? result.catalog : null
  })

  ipcMain.on('remote:relaySend', (e, id: unknown, data: unknown) => {
    if (!isFromLocalApp(e) || typeof id !== 'string') return
    // Only a page that opened this computer may type into it.
    if (!opened.get(e.sender)?.get(id)) return
    hub?.send(id, data)
  })
}

/** On quit: close every relay socket. */
export function closeRemoteRelays(): void {
  hub?.closeAll()
}
