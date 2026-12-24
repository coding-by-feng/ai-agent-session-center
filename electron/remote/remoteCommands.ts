/**
 * The terminal `/` list for another computer's session shown in this window's panel (Dec 14 2026).
 *
 *   panel ─IPC remote:relayCommands(id, sessionId, cli)─▶ commandsFor ─ hub.projectPathOf ─▶ that session's folder
 *        ◀────────────── readCommandCatalog ◀── GET <computer>/api/commands?cli&projectPath  (the relay's session)
 *
 * The list is that computer's skills and commands, never this one's. The page names a session, not a folder: the
 * folder comes from the relay's own snapshot, so a page can only ask about a session that computer shares. That
 * computer does not check the folder again: its phone-profile `commands` rule binds phones only, not a paired
 * computer's session, so this snapshot lookup is the only gate. Electron-free: the
 * sign-in, fetch and lookup are injected (test/remoteCommands.test.ts).
 */
import { readCommandCatalog, RELAY_MAX_CATALOG_BYTES, RELAY_TERMINAL_ID, type RelayCommandCatalog } from './relayRules.js'
import type { RelaySignIn } from './remoteRelay.js'
import { pinnedFetch, type PinnedInit } from './pinnedTransport.js'

export const REMOTE_COMMANDS_TIMEOUT_MS = 8_000

/** A fetch that takes the computer's pin for an https origin (pinnedTransport.ts); the default is the pinned one. */
type FetchLike = (url: string, init: PinnedInit) => Promise<Response>

export interface RemoteCommandsDeps {
  /** The relay's session for that computer (`relaySignIn(id, false)`: the held one, never a new sign-in first). */
  signIn(id: string, fresh: boolean): Promise<RelaySignIn>
  projectPathOf(id: string, sessionId: string): string | null | undefined
  fetch?: FetchLike
  timeoutMs?: number
}

export type RemoteCommandsResult = { ok: true; catalog: RelayCommandCatalog } | { ok: false; reason: string }

async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) return null
  if (!res.body) return await res.text()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createRemoteCommands(deps: RemoteCommandsDeps) {
  const doFetch: FetchLike = deps.fetch ?? pinnedFetch
  return async function commandsFor(id: string, sessionId: unknown, cli: unknown): Promise<RemoteCommandsResult> {
    if (cli !== 'claude' && cli !== 'codex') return { ok: false, reason: 'unsupported agent' }
    if (typeof sessionId !== 'string' || !RELAY_TERMINAL_ID.test(sessionId)) return { ok: false, reason: 'bad session' }
    const projectPath = deps.projectPathOf(id, sessionId)
    if (projectPath === undefined) return { ok: false, reason: 'not a shared session on that computer' }
    let signed: RelaySignIn
    try {
      signed = await deps.signIn(id, false)
    } catch {
      return { ok: false, reason: 'sign-in failed' }
    }
    // `in`, not `!signed.ok`: tsconfig.electron.json is not strict, and only `in` narrows the union there.
    if ('state' in signed) return { ok: false, reason: signed.message }
    const url = new URL('/api/commands', signed.origin)
    url.searchParams.set('cli', cli)
    if (projectPath) url.searchParams.set('projectPath', projectPath)
    try {
      const res = await doFetch(url.toString(), {
        headers: { Cookie: `auth_token=${signed.token}`, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(deps.timeoutMs ?? REMOTE_COMMANDS_TIMEOUT_MS),
        // The relay's session goes only to the certificate the computer was paired with.
        ...(signed.pin ? { pin: signed.pin } : {}),
      })
      if (!res.ok) return { ok: false, reason: `that computer answered ${res.status}` }
      const body = await readCapped(res, RELAY_MAX_CATALOG_BYTES)
      if (body === null) return { ok: false, reason: 'catalog too large' }
      return { ok: true, catalog: readCommandCatalog(JSON.parse(body), cli) }
    } catch {
      return { ok: false, reason: 'that computer did not answer' }
    }
  }
}
