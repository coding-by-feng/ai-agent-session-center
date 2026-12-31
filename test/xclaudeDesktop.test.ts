// The XClaude sign-in in Electron's main process, against a stand-in for https://xclaude.dev/api/desktop/ that keeps
// the website's own rules (lib/orders/desktop.ts there): every refusal, a wrong clock and a fault of its own included,
// is the same 403 {"error":"desktop_unauthorized"}.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPublicKey, randomUUID, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { xclaudeDesktop } from '../electron/remote/xclaude.js'

const BASE = 'https://xclaude.dev/api/desktop/'
const PAGE = 'https://xclaude.dev/account?view=desktop&redirect_url=%2Faccount%3Fview%3Ddesktop'
const ORDER = '11111111-2222-4333-8444-555555555555'
const ORDER_ORIGIN = `https://order-${ORDER.replaceAll('-', '')}.xclaude.dev`

let dir: string
let file: string
/** The server's clock, ahead of this computer's by this much. */
let serverAhead: number
let approved: boolean
let revoked: boolean
/** Answers handed out before the stand-in's own rules run. */
let next: Array<() => Response>
let calls: string[]
let pairingLink: string
let device: { id: string; key: ReturnType<typeof createPublicKey> } | null
const nonces = new Set<string>()

const serverNow = () => Date.now() + serverAhead
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', Date: new Date(serverNow()).toUTCString() } })
const deny = () => answer({ error: 'desktop_unauthorized' }, 403)

function accepts(proof: string, url: string): Record<string, unknown> | null {
  if (!device || revoked) return null
  const [head, body, signature] = proof.split('.')
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
  const now = serverNow() / 1000
  const signed = verify('sha256', Buffer.from(`${head}.${body}`), { key: device.key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
  if (!signed || claims.aud !== url || claims.sub !== device.id || claims.iat > now + 5 || claims.exp <= now
    || claims.exp - claims.iat > 60 || nonces.has(claims.jti)) return null
  nonces.add(claims.jti)
  return claims
}

const backend = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  const action = url.slice(BASE.length)
  calls.push(action)
  expect(init?.redirect).toBe('error')
  const early = next.shift()
  if (early) return early()
  const body = JSON.parse(String(init?.body))
  if (action === 'start') {
    device = { id: randomUUID(), key: createPublicKey({ key: body.publicKey, format: 'jwk' }) }
    return answer({ deviceId: device.id, code: 'K7QM4XRP', verificationUri: PAGE, expiresAt: serverNow() + 300_000 })
  }
  const claims = accepts(body.proof, url)
  if (!claims) return deny()
  if (action === 'logout') { revoked = true; return answer({ ok: true }) }
  if (!approved) return action === 'workspaces' ? answer({ pending: true }, 202) : deny()
  if (action === 'workspaces') return answer({ workspaces: [{ id: ORDER, name: 'Sydney', access: 'use' }] })
  return claims.orderId === ORDER
    ? answer({ pairing: { kind: 'desktop', state: 'active', link: pairingLink, expiresAt: serverNow() + 55_000 } })
    : deny()
})

const open = vi.fn(async () => true)
const close = vi.fn(async () => {})
const launch = vi.fn(async () => {})
/** A new one is the app started again: only the file is left. */
const app = () => xclaudeDesktop({
  file, available: () => true, encrypt: (s) => Buffer.from(`sealed:${s}`), decrypt: (b) => b.toString().replace(/^sealed:/, ''),
  fetch: backend as unknown as typeof fetch, launch, label: 'Test Mac', open, close,
})

async function signedIn() {
  const handle = app()
  await handle('login')
  approved = true
  expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  return handle
}

/** Let time pass, on this computer's clock and the website's alike. */
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms)
const REFUSED_FOR = 2 * 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  dir = mkdtempSync(path.join(tmpdir(), 'xclaude-desktop-'))
  file = path.join(dir, 'xclaude-device.bin')
  serverAhead = 0
  approved = revoked = false
  next = []
  calls = []
  device = null
  pairingLink = `https://xclaude.dev/pair#${new URLSearchParams({ v: '2', name: 'VPS 11111111', https: ORDER_ORIGIN, p: '443', mc: 'ABCDEFGHJK' })}`
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('XClaude sign-in', () => {
  it('signs in through the browser, lists the workspaces and opens one', async () => {
    const handle = app()
    expect(await handle('status')).toEqual({ ok: true, data: { state: 'out' } })
    expect(await handle('login')).toEqual({ ok: true, data: { state: 'pending', code: 'K7QM4XRP' } })
    expect(launch).toHaveBeenCalledWith(PAGE)
    expect(await handle('status')).toEqual({ ok: true, data: { state: 'pending', code: 'K7QM4XRP' } })
    approved = true
    expect(await handle('status')).toEqual({ ok: true, data: { state: 'ready', workspaces: [{ id: ORDER, name: 'Sydney' }] } })
    expect(await handle('connect', ORDER)).toEqual({ ok: true, data: { state: 'opened' } })
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^xc-/), pairingLink)
  })

  it('stays signed in after a restart', async () => {
    await signedIn()
    expect(await app()('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('refuses a workspace address that is not the order’s own', async () => {
    const handle = await signedIn()
    pairingLink = pairingLink.replace(encodeURIComponent(ORDER_ORIGIN), encodeURIComponent('https://order-other.xclaude.dev'))
    expect(await handle('connect', ORDER)).toMatchObject({ ok: false })
    expect(open).not.toHaveBeenCalled()
  })

  it('signs out here and at XClaude', async () => {
    const handle = await signedIn()
    expect(await handle('logout')).toEqual({ ok: true, data: { state: 'out', warning: undefined } })
    expect(revoked).toBe(true)
    expect(existsSync(file)).toBe(false)
  })
})

describe('what does not sign a computer out', () => {
  it.each([['fast', -120_000], ['slow', 120_000]])('a clock that runs %s', async (_name, ahead) => {
    const handle = await signedIn()
    serverAhead = ahead
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
    expect(await handle('connect', ORDER)).toEqual({ ok: true, data: { state: 'opened' } })
    // The difference is remembered, so later requests are right the first time.
    calls = []
    await handle('status')
    expect(calls).toEqual(['workspaces'])
  })

  it('signs out at XClaude too from a computer with a wrong clock', async () => {
    const handle = await signedIn()
    serverAhead = -120_000
    expect(await handle('logout')).toMatchObject({ ok: true, data: { state: 'out', warning: undefined } })
    expect(revoked).toBe(true)
  })

  it('one fault of the website’s own', async () => {
    const handle = await signedIn()
    next = [deny]
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('a 403 from something in front of the website', async () => {
    const handle = await signedIn()
    const wall = () => new Response('<h1>Blocked</h1>', { status: 403, headers: { 'Content-Type': 'text/html' } })
    next = [wall, wall, wall]
    expect(await handle('status')).toMatchObject({ ok: false })
    expect(close).not.toHaveBeenCalled()
    next = []
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('a workspace that is no longer theirs to open', async () => {
    const handle = await signedIn()
    expect(await handle('connect', randomUUID())).toMatchObject({ ok: false })
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('a fault of the website’s own that lasts a minute: nothing closes, and the next look is fine', async () => {
    const handle = await signedIn()
    await handle('connect', ORDER)
    next = [deny, deny]
    expect(await handle('status')).toMatchObject({ ok: false })
    pass(60_000)
    next = [deny, deny]
    expect(await handle('status')).toMatchObject({ ok: false })
    expect(close).not.toHaveBeenCalled()
    pass(60_000)
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('a longer one: the key is kept, so the next look finds it signed in again', async () => {
    const handle = await signedIn()
    const kept = readFileSync(file)
    next = [deny, deny, deny, deny]
    await handle('status')
    pass(REFUSED_FOR)
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'out', warning: expect.any(String) } })
    expect(readFileSync(file).equals(kept)).toBe(true)
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })

  it('pressing Sign in after such a fault: the old sign-in comes back, and no second computer is added', async () => {
    const handle = await signedIn()
    next = [deny, deny]
    await handle('status')
    calls = []
    expect(await handle('login')).toMatchObject({ ok: true, data: { state: 'ready' } })
    expect(calls).toEqual(['workspaces'])
  })

  it('a refusal while the code is still good: it may just have been approved', async () => {
    const handle = app()
    await handle('login')
    next = [deny, deny]
    expect(await handle('status')).toMatchObject({ ok: false })
    approved = true
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'ready' } })
  })
})

describe('a saved sign-in this computer can’t open', () => {
  const damaged = async () => {
    await signedIn()
    writeFileSync(file, 'not what was saved')
    return app()
  }

  it('says so instead of failing for good, and a new sign-in replaces it', async () => {
    const handle = await damaged()
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'out', warning: expect.any(String) } })
    approved = false
    expect(await handle('login')).toMatchObject({ ok: true, data: { state: 'pending' } })
  })

  it('can be signed out: the file goes, and the person is told to remove the computer at XClaude', async () => {
    const handle = await damaged()
    expect(await handle('logout')).toMatchObject({ ok: true, data: { state: 'out', warning: expect.any(String) } })
    expect(existsSync(file)).toBe(false)
  })
})

describe('a computer removed in the XClaude account', () => {
  it('closes its workspaces, says so, and can sign in afresh', async () => {
    const handle = await signedIn()
    await handle('connect', ORDER)
    revoked = true
    await handle('status')
    pass(REFUSED_FOR)
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'out', warning: expect.any(String) } })
    expect(close).toHaveBeenCalledTimes(1)
    const old = device?.id
    device = null
    revoked = approved = false
    expect(await handle('login')).toMatchObject({ ok: true, data: { state: 'pending' } })
    expect(device?.id).not.toBe(old)
  })

  it('can sign in afresh after a restart as well', async () => {
    await signedIn()
    revoked = true
    const handle = app()
    expect(await handle('status')).toMatchObject({ ok: false })
    device = null
    revoked = approved = false
    expect(await handle('login')).toMatchObject({ ok: true, data: { state: 'pending' } })
  })

  it('forgets a code nobody approved in time', async () => {
    const handle = app()
    await handle('login')
    revoked = true
    pass(5 * 60_000)
    expect(await handle('status')).toMatchObject({ ok: true, data: { state: 'out' } })
    expect(existsSync(file)).toBe(false)
  })
})
