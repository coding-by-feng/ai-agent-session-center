/**
 * A remote computer's own AASC UI in its own window (Remote computers, Oct 28 2026).
 *
 * The page comes from another machine, so it is treated like a website, not like our
 * renderer: NO preload (it must never reach `electronAPI`, which drives local PTYs),
 * sandboxed, context-isolated, and in its own persistent partition per remote so its
 * cookie and storage never mix with the local dashboard's or another remote's. This is
 * the one deliberate exception to "every window uses PRELOAD_PATH + attachWindowOpenPolicy"
 * (docs/feature/electron/app-lifecycle.md): the policy below is the remote-origin version.
 *
 * The security decisions are the pure helpers at the top, tested without Electron in
 * test/remoteWindow.test.ts.
 */
import { BrowserWindow, session, shell, type Session, type WebPreferences } from 'electron'
import { addressPlan, type RemoteTarget } from './remoteClient.js'
import { createRemoteStore } from './remoteStore.js'
import { windowColours } from '../windowColours.js'
import { fingerprintOfPem, isTlsPin } from './pinnedTransport.js'

/** One partition per remote: its sign-in cookie and storage stay there. */
export function remotePartition(id: string): string {
  return id.startsWith('xc-') ? `aasc-remote-${id}` : `persist:aasc-remote-${id}`
}

/** A remote page's preferences: no preload, no Node, sandboxed and isolated. */
export function remoteWindowWebPreferences(id: string): WebPreferences {
  return {
    partition: remotePartition(id),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  }
}

export type RemoteUrlClass = 'same-origin' | 'external' | 'drop'

/**
 * This computer, as a URL's hostname can spell it. `new URL` has already lowercased it and turned 127.1, 0x7f.0.0.1 and
 * 2130706433 into dotted IPv4, and [::ffff:127.0.0.1] into [::ffff:7f00:1].
 */
const THIS_COMPUTER_HOST = /^(?:(?:.+\.)?localhost\.?|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\])$/

/**
 * Where a link or `window.open` from a remote page goes: the remote's own origin
 * (scheme, host AND port) stays in the app; any other http(s) URL goes to the system
 * browser, unless it names this computer; everything else (javascript:, file:, data:,
 * blob:, custom schemes, malformed) is dropped.
 *
 * A browser navigation to this computer counts as local on its own AASC
 * (`namesThisMachine`), so handing one over would give the remote's page a route into the
 * service the origin check protects. Such a link would be wrong anyway: `localhost` on a
 * remote's page means the remote, and the browser would open this computer.
 */
export function classifyRemoteUrl(url: string, origin: string): RemoteUrlClass {
  let parsed: URL
  let home: URL
  try {
    parsed = new URL(url)
    home = new URL(origin)
  } catch {
    return 'drop'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'drop'
  if (parsed.origin === home.origin) return 'same-origin'
  return THIS_COMPUTER_HOST.test(parsed.hostname) ? 'drop' : 'external'
}

/** What Electron says a `media` request or check wants: `mediaTypes` on a request, `mediaType` on a check. */
export interface MediaAsk {
  mediaTypes?: readonly string[]
  mediaType?: string
}

/**
 * Writing to the clipboard (the UI's copy buttons), and the microphone alone for a session call (Dec 2 2026): never
 * the camera, notifications, location… Electron still asks macOS, which asks the person once.
 */
export function remotePermissionAllowed(permission: string, media?: MediaAsk): boolean {
  if (permission === 'clipboard-sanitized-write') return true
  if (permission !== 'media' || !media) return false
  if (media.mediaTypes !== undefined) return media.mediaTypes.length > 0 && media.mediaTypes.every((t) => t === 'audio')
  return media.mediaType === 'audio'
}

/**
 * The paired computers' plain-http addresses a window may treat as secure, so a call there can reach the microphone
 * (Dec 2 2026): Chromium offers none to an http page that isn't this computer. Only Tailscale (WireGuard-encrypted):
 * since Dec 24 2026 a home-network or public address is reached only over HTTPS by its pin, which is secure already,
 * and is never treated as secure in plain HTTP. Read once at launch (`unsafely-treat-insecure-origin-as-secure` is a
 * startup switch), so a computer paired or moved since shows no call button until the app starts again.
 */
export function remoteOriginsToTreatAsSecure(remotes: readonly RemoteTarget[]): string[] {
  const out = new Set<string>()
  for (const r of remotes) {
    if (r.httpsOrigin) continue
    // Read at launch, when Tailscale may not be up yet: list the address either way (a window only loads it once it is).
    for (const a of addressPlan(r, { tailnetUp: true })) if (a.via === 'tailnet' && a.origin.startsWith('http:')) out.add(a.origin)
  }
  return [...out]
}

/** What Electron's `setCertificateVerifyProc` hands over, as far as the pin needs it. */
export interface CertVerifyRequest {
  hostname: string
  certificate: { data: string }
}

/** A remote's pin and the hosts it is for (its addresses dialled over HTTPS). */
export interface PinnedHosts {
  pin: string
  hosts: readonly string[]
}

/** Chromium's verdicts: 0 accept, -2 refuse, -3 use Chromium's own (CA) verdict. */
export const CERT_ACCEPT = 0
export const CERT_REFUSE = -2
export const CERT_CHROMIUM = -3

const bareHost = (host: string): string => host.replace(/^\[|\]$/g, '').toLowerCase()

/**
 * The verdict on a certificate in a remote's partition (Dec 24 2026). At a host the remote was paired with over HTTPS,
 * only the certificate whose SHA-256 is the pin is accepted, whatever CA signed it, and any other is refused: the
 * cookie goes on the request only after this. Every other host (a hosted remote, a CDN) keeps Chromium's own CA
 * check: never a blanket accept.
 */
export function pinnedCertVerdict(request: CertVerifyRequest, pinned: PinnedHosts | null | undefined): number {
  if (!pinned || !isTlsPin(pinned.pin)) return CERT_CHROMIUM
  const host = bareHost(request.hostname)
  if (!pinned.hosts.some((h) => bareHost(h) === host)) return CERT_CHROMIUM
  return fingerprintOfPem(request.certificate.data) === pinned.pin ? CERT_ACCEPT : CERT_REFUSE
}

/** The Chromium switch that makes `remoteOriginsToTreatAsSecure` take effect. */
export const TREAT_AS_SECURE_SWITCH = 'unsafely-treat-insecure-origin-as-secure'

/**
 * The switch's value from `<userData>/remote-computers.json` as it is at launch, or null when there is none. Only the
 * addresses are read (never a token, so no keychain), through the store's own record checks.
 */
export function pairedSecureOriginsValue(file: string): string | null {
  const noKeys = { isAvailable: () => false, encrypt: (): Buffer => { throw new Error('no keys here') }, decrypt: (): string => { throw new Error('no keys here') } }
  const remotes = createRemoteStore({ file, crypto: noKeys }).list()
  const origins = remoteOriginsToTreatAsSecure(remotes.map((r) => ({
    lan: r.lan, tailnet: r.tailnet, publicAddress: r.publicAddress ?? null, httpsOrigin: r.httpsOrigin ?? null, port: r.port,
  })))
  return origins.length > 0 ? origins.join(',') : null
}

/** The keys `isPasteShortcut` reads off Electron's `before-input-event` input. */
export interface PasteKeyInput {
  type: string
  key: string
  meta: boolean
  control: boolean
  shift: boolean
  alt: boolean
}

/**
 * ⌘V (macOS) / Ctrl+V (elsewhere). A remote's terminal up to 2.10.64 cancels the native paste and reads the
 * async Clipboard API, which a remote's plain-http page lacks and this window refuses (`clipboard-read`), so
 * the window turns the key into a native paste itself: the page gets a paste event it may always read.
 */
export function isPasteShortcut(input: PasteKeyInput, platform: string = process.platform): boolean {
  if (input.type !== 'keyDown' || input.key.toLowerCase() !== 'v' || input.shift || input.alt) return false
  return platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
}

/**
 * Is an IPC call from this app's own dashboard (http on this machine's loopback)? The
 * remote windows load no preload, so they can't call at all; this also refuses a
 * preload window that somehow ended up on another origin.
 */
export function isLocalAppSenderUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
  } catch {
    return false
  }
}

/** At most this many windows per remote (its main window and its pop-outs): a page can't flood the screen. */
export const MAX_REMOTE_WINDOWS = 6
/** At most one hand-off to the system browser per remote in this long: a page can't spray tabs. */
export const EXTERNAL_OPEN_GAP_MS = 2000

/** May a remote page open one more window, with `open` already open for that remote? */
export function mayOpenRemoteWindow(open: number): boolean {
  return open < MAX_REMOTE_WINDOWS
}

/** May a remote page hand a link to the system browser now, the last hand-off having been at `lastAt`? */
export function mayOpenExternal(lastAt: number | undefined, now: number): boolean {
  return lastAt === undefined || now - lastAt >= EXTERNAL_OPEN_GAP_MS
}

// ── Electron side ───────────────────────────────────────────────────────────

const remoteWindows = new Map<string, BrowserWindow>()
const preparedSessions = new WeakSet<Session>()
const lastExternalAt = new Map<string, number>()
/** Each remote's pin and the hosts it covers, read by its partition's certificate check at every handshake. */
const pinnedHosts = new Map<string, PinnedHosts>()
const verifyingSessions = new WeakSet<object>()

/** The part of Electron's Session the pin needs (a test passes a stand-in). */
export interface PinnableSession {
  setCertificateVerifyProc(proc: (request: CertVerifyRequest, callback: (verdict: number) => void) => void): void
  closeAllConnections(): Promise<void>
}

function nextPin(id: string, origin: string, pin: string | null | undefined): PinnedHosts | null {
  if (!pin || !isTlsPin(pin) || !origin.startsWith('https:')) return null
  const host = new URL(origin).hostname
  const kept = pinnedHosts.get(id)
  return { pin, hosts: kept && kept.pin === pin ? [...new Set([...kept.hosts, host])] : [host] }
}

const samePin = (a: PinnedHosts | null | undefined, b: PinnedHosts | null): boolean =>
  (a ?? null) === null ? b === null : !!b && a!.pin === b.pin && a!.hosts.length === b.hosts.length && a!.hosts.every((h, i) => h === b.hosts[i])

/**
 * Pin this remote's partition to `pin` at `origin`'s host (no pin: Chromium's own CA check), before any request of it.
 * The partition's certificate check reads the pin at every handshake. When the pin or its hosts change, every open
 * connection of the partition is closed (security review, Dec 24 2026): Chromium reuses a connection, and the verdict
 * it was opened with, so one checked against the old pin would otherwise carry on.
 */
export async function applyRemotePin(ses: PinnableSession, id: string, origin: string, pin: string | null | undefined): Promise<void> {
  if (!verifyingSessions.has(ses)) {
    verifyingSessions.add(ses)
    ses.setCertificateVerifyProc((request, callback) => callback(pinnedCertVerdict(request, pinnedHosts.get(id))))
  }
  const next = nextPin(id, origin, pin)
  if (samePin(pinnedHosts.get(id), next)) return
  if (next) pinnedHosts.set(id, next)
  else pinnedHosts.delete(id)
  await ses.closeAllConnections()
}

function prepareSession(ses: Session): void {
  if (preparedSessions.has(ses)) return
  preparedSessions.add(ses)
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => callback(remotePermissionAllowed(permission, details as MediaAsk)))
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => remotePermissionAllowed(permission, details as MediaAsk))
  // No USB, HID, serial or Bluetooth device, ever. Unhandled, Electron picks the first one found.
  ses.setDevicePermissionHandler(() => false)
  ses.on('select-hid-device', (event, _details, callback) => { event.preventDefault(); callback() })
  ses.on('select-serial-port', (event, _ports, _wc, callback) => { event.preventDefault(); callback('') })
  ses.on('select-usb-device', (event, _details, callback) => { event.preventDefault(); callback() })
}

function windowsOf(id: string): BrowserWindow[] {
  const ses = session.fromPartition(remotePartition(id))
  return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.session === ses)
}

/** Hand a link to the system browser, at most once per EXTERNAL_OPEN_GAP_MS per remote. */
function openExternalFor(id: string, url: string): void {
  const now = Date.now()
  if (!mayOpenExternal(lastExternalAt.get(id), now)) return
  lastExternalAt.set(id, now)
  void shell.openExternal(url)
}

/** The part of `WebContents` the paste shortcut needs. */
export interface PasteTarget {
  on(event: 'before-input-event', listener: (event: { preventDefault(): void }, input: PasteKeyInput) => void): unknown
  paste(): void
}

/**
 * ⌘V / Ctrl+V becomes a native paste (`isPasteShortcut`). The page never sees that keydown, auto-repeat
 * included, only the paste it makes: a remote UI that listened for the keydown itself would hear nothing.
 * Only real input comes through `before-input-event`; a page's synthetic KeyboardEvent never does.
 */
export function attachPasteShortcut(wc: PasteTarget): void {
  wc.on('before-input-event', (event, input) => {
    if (!isPasteShortcut(input)) return
    event.preventDefault()
    wc.paste()
  })
}

/** Keep `win` on `origin`: same-origin pop-ups open as more remote windows, the rest leave or vanish. */
function attachRemotePolicy(win: BrowserWindow, id: string, origin: string, title: string): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const kind = classifyRemoteUrl(url, origin)
    if (kind === 'same-origin') openChildWindow(id, origin, title, url)
    else if (kind === 'external') openExternalFor(id, url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const kind = classifyRemoteUrl(url, origin)
    if (kind === 'same-origin') return
    event.preventDefault()
    if (kind === 'external') openExternalFor(id, url)
  })
  // A server redirect off the remote's origin is stopped, never handed to the browser:
  // it can fire for a sub-frame the person never clicked.
  win.webContents.on('will-redirect', (event, url) => {
    if (classifyRemoteUrl(url, origin) !== 'same-origin') event.preventDefault()
  })
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  attachPasteShortcut(win.webContents)
  win.webContents.on('select-bluetooth-device', (event, _devices, callback) => { event.preventDefault(); callback('') })
  // The page names itself "AASC"; the window says which computer it is.
  win.on('page-title-updated', (event) => event.preventDefault())
}

function newRemoteWindow(id: string, origin: string, title: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title,
    backgroundColor: windowColours().background,
    webPreferences: remoteWindowWebPreferences(id),
  })
  attachRemotePolicy(win, id, origin, title)
  return win
}

function openChildWindow(id: string, origin: string, title: string, url: string): void {
  if (!mayOpenRemoteWindow(windowsOf(id).length)) return
  const child = newRemoteWindow(id, origin, title)
  void child.loadURL(url)
}

/** Is a window for this remote open? Focuses it if so. */
export function focusRemoteWindow(id: string): boolean {
  const win = remoteWindows.get(id)
  if (!win || win.isDestroyed()) return false
  if (win.isMinimized()) win.restore()
  win.focus()
  return true
}

/** A session id as the remote makes them (src/lib/deepLink.ts): nothing else goes into the address. */
const START_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Where a new window of this remote starts: its dashboard, or (Nov 29 2026, a session strip card) the dashboard at one
 * session through its `?session=` deep link, which the remote's `useSessionDeepLink` selects and then strips.
 */
export function remoteStartUrl(origin: string, sessionId?: string): string {
  return sessionId && START_SESSION_ID.test(sessionId) ? `${origin}/?session=${sessionId}` : `${origin}/`
}

export interface OpenRemoteOptions {
  id: string
  name: string
  origin: string
  token: string
  expiresIn: number
  now?: () => number
  /** Runs on this remote's session before the first request. A Client edition serves its own UI from here. */
  beforeLoad?: (ses: Session, origin: string) => void | Promise<void>
  /** Open at this session (`remoteStartUrl`); a window already open is only focused. */
  sessionId?: string
  /** The remote's TLS pin for an https `origin` of its own (Dec 24 2026): the partition accepts only that certificate. */
  pin?: string | null
}

const AUTH_COOKIE = 'auth_token'

/** The same httpOnly cookie the remote's own /session sets, on that remote's partition only. */
function setSessionCookie(ses: Session, origin: string, token: string, expiresIn: number, now: () => number): Promise<void> {
  return ses.cookies.set({
    url: `${origin}/`,
    name: AUTH_COOKIE,
    value: token,
    path: '/',
    httpOnly: true,
    // An https remote's cookie never goes over plain HTTP to the same host (Dec 24 2026); Tailscale stays http.
    secure: origin.startsWith('https:'),
    sameSite: 'strict',
    expirationDate: Math.floor(now() / 1000) + expiresIn,
  })
}

/**
 * Open the remote's UI, signed in: the session token goes in as the same httpOnly
 * `auth_token` cookie the remote's own /session sets, on that remote's partition
 * only, before the first request.
 */
export async function openRemoteWindow(opts: OpenRemoteOptions): Promise<void> {
  if (focusRemoteWindow(opts.id)) return
  const ses = session.fromPartition(remotePartition(opts.id))
  await applyRemotePin(ses, opts.id, opts.origin, opts.pin)
  prepareSession(ses)
  await opts.beforeLoad?.(ses, opts.origin)
  await setSessionCookie(ses, opts.origin, opts.token, opts.expiresIn, opts.now ?? Date.now)
  const title = `${opts.name} — AASC`
  const win = newRemoteWindow(opts.id, opts.origin, title)
  remoteWindows.set(opts.id, win)
  win.on('closed', () => {
    if (remoteWindows.get(opts.id) === win) remoteWindows.delete(opts.id)
  })
  await win.loadURL(remoteStartUrl(opts.origin, opts.sessionId))
}

/** The address this remote's open windows show, or null when none is open or has loaded yet. Asks the server nothing. */
export function openRemoteOrigin(id: string): string | null {
  for (const win of windowsOf(id)) {
    try {
      const { protocol, origin } = new URL(win.webContents.getURL())
      if (protocol === 'http:' || protocol === 'https:') return origin
    } catch {
      // Nothing loaded in this one yet.
    }
  }
  return null
}

/** The session an open window of this remote is using, or null when it has none. */
export async function remoteSessionToken(id: string, origin: string): Promise<string | null> {
  try {
    const [cookie] = await session.fromPartition(remotePartition(id)).cookies.get({ url: `${origin}/`, name: AUTH_COOKIE })
    return cookie?.value ?? null
  } catch {
    return null
  }
}

/** Put a fresh session into this remote's open windows. Each reloads, since a page already on its login form stays there. */
export async function signBackIn(id: string, origin: string, token: string, expiresIn: number): Promise<void> {
  await setSessionCookie(session.fromPartition(remotePartition(id)), origin, token, expiresIn, Date.now)
  for (const win of windowsOf(id)) win.webContents.reload()
}

export function closeRemoteWindows(id: string): void {
  for (const win of windowsOf(id)) win.close()
}

/** Forget a remote here: close its windows and wipe its partition (cookie, storage, cache). */
export async function forgetRemoteWindow(id: string): Promise<void> {
  const partition = remotePartition(id)
  // Not close(): unsaved text in the page could hold that off, and the page must not outlive its sign-in.
  for (const win of windowsOf(id)) win.destroy()
  remoteWindows.delete(id)
  lastExternalAt.delete(id)
  pinnedHosts.delete(id)
  try {
    const ses = session.fromPartition(partition)
    // No connection of a forgotten computer outlives it; a computer added again gets a new id, so a new partition.
    await ses.closeAllConnections()
    await ses.clearStorageData()
  } catch {
    // nothing stored, or already gone
  }
}
