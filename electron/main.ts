process.env.ELECTRON = '1'

import { app, BrowserWindow, shell, Menu, ipcMain, screen, dialog, safeStorage, powerSaveBlocker } from 'electron'
import path from 'path'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { setupTray } from './tray.js'
import { registerSetupHandlers } from './ipc/setupHandlers.js'
import { registerAppHandlers } from './ipc/appHandlers.js'
import { registerSoundHandlers } from './ipc/soundHandlers.js'
import { registerRemoteHandlers } from './ipc/remoteHandlers.js'
import { createPeerAccess } from './remote/peerAccess.js'
import { computersWindowKey } from './remote/windowKey.js'
import { closeRemoteRelays, registerRemoteRelayHandlers } from './ipc/remoteRelayHandlers.js'
import { TREAT_AS_SECURE_SWITCH, pairedSecureOriginsValue } from './remote/remoteWindow.js'
import { registerNotifyHandlers } from './ipc/notifyHandlers.js'
import { initCrashLogger, logMainError } from './crashLogger.js'
import { isInternalAppUrl, navigationTarget } from './internalUrl.js'
import { desktopAppName, readDesktopEdition } from './edition.js'
import { chooseLitePort, portMovedMessage, resolveServerPort } from './portPreflight.js'
import { claimSingleInstance, revealRunningWindow } from './singleInstance.js'
import { startAutoUpdate, updateMenuItems } from './autoUpdate.js'
import {
  POPOUT_DEFAULT_SIZES, parsePopoutBoundsFile, mergePopoutBounds,
} from './popoutBounds.js'
import type { PopoutKind, WindowBounds } from './popoutBounds.js'

// Allow Web Audio to play without requiring a user gesture for each sound.
// Session events arrive via WebSocket (not user clicks), so without this flag
// Chromium's autoplay policy silently blocks AudioContext.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// A paired computer's window may call one of its sessions (Dec 2 2026), which needs a secure page; see remoteWindow.ts.
const pairedSecureOrigins = pairedSecureOriginsValue(path.join(app.getPath('userData'), 'remote-computers.json'))
if (pairedSecureOrigins) app.commandLine.appendSwitch(TREAT_AS_SECURE_SWITCH, pairedSecureOrigins)

const isDev = !app.isPackaged
const edition = readDesktopEdition(app.getAppPath())
// The embedded server reads it: Lite keeps central sessions off by default (server/mcp/runtime.ts).
process.env.AASC_DESKTOP_EDITION = edition

// Packaged only: `electron:dev` keeps working beside the installed app, as it always has.
// app.exit before `ready` only takes effect once the message loop starts, so whenReady checks this too.
const isSecondInstance = !isDev && !claimSingleInstance(app, showRunningWindow)
if (isSecondInstance) app.exit(0)

// Register as early as possible so startup crashes are covered too -- see
// crashLogger.ts for why this exists (nothing previously observed a renderer/GPU
// crash or wrote any log to disk once the loading screen was dismissed).
initCrashLogger()

// Reference to server shutdown function (set after server starts in production)
let serverShutdown: (() => Promise<void>) | null = null
const SETUP_FLAG = path.join(app.getPath('userData'), 'setup.json')
// __dirname resolves to dist/electron/ after CJS compilation
const PROJECT_ROOT = path.resolve(__dirname, '..', '..')
// cjsRename.mjs emits preload.cjs; any other name silently loads no preload (test/electronPreloadPath.test.ts).
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs')

function isFirstRun(): boolean {
  return !existsSync(SETUP_FLAG)
}

// Installs used while the preload never loaded have no setup.json, yet are fully configured.
function adoptExistingInstall(): void {
  if (existsSync(SETUP_FLAG)) return
  const userData = app.getPath('userData')
  const serverHasRun = existsSync(path.join(userData, 'data', 'sessions.db'))
    || existsSync(path.join(userData, 'server-config.json'))
  if (!serverHasRun) return
  try {
    writeFileSync(SETUP_FLAG, JSON.stringify({ completedAt: new Date().toISOString(), adopted: true }))
  } catch (err) {
    logMainError(`Could not mark the existing install as set up: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function createWindow(): Promise<BrowserWindow> {
  const firstRun = isFirstRun()

  const win = new BrowserWindow({
    width:     firstRun ? 640  : 1400,
    height:    firstRun ? 520  : 900,
    minWidth:  firstRun ? 640  : 900,
    minHeight: firstRun ? 520  : 600,
    resizable: true,
    // Painted before any web content loads, so it must match the default
    // theme (`defaultSettings.themeName` / the data-theme on index.html's
    // <body>) or every window open flashes dark before the UI settles.
    backgroundColor: '#ece9d8',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Block Cmd+R / Ctrl+R / F5 to prevent page reload (loses terminal state)
  win.webContents.on('before-input-event', (_event, input) => {
    if (
      (input.key === 'r' && (input.meta || input.control)) ||
      input.key === 'F5'
    ) {
      _event.preventDefault()
    }
  })

  // Our own routes open as native windows; external http/https links go to the
  // system browser; everything else (ms-msdt:, file:, …) is dropped.
  attachWindowOpenPolicy(win)

  if (isDev) {
    // Dev: server already running, connect directly
    const port = process.env.SERVER_PORT ?? '3332'
    await win.loadURL(`http://localhost:${port}`)
  } else {
    // Production: show loading screen immediately while server starts
    const loadingPath = path.join(__dirname, 'loading.html')
    await win.loadFile(loadingPath)
  }

  return win
}

// ── Pop-out floating terminal windows (draggable to another monitor) ──
let mainWindowRef: BrowserWindow | null = null

/** Another launch (of either edition) found this app running: bring its window forward. */
function showRunningWindow(): void {
  if (!mainWindowRef || mainWindowRef.isDestroyed()) return
  revealRunningWindow(mainWindowRef, process.platform, () => { app.dock?.bounce('informational') })
}
const popoutWindows = new Map<string, BrowserWindow>()

// Last-used popout window bounds, persisted per KIND (see popoutBounds.ts) so
// the window re-opens where the user last placed it — e.g. dragged onto a
// second monitor — without one kind's placement leaking into another's.
const POPOUT_BOUNDS_FILE = path.join(app.getPath('userData'), 'popout-bounds.json')

function readPopoutBoundsFileRaw(): string | null {
  try { return readFileSync(POPOUT_BOUNDS_FILE, 'utf8') } catch { return null }
}

function loadPopoutBounds(kind: PopoutKind): WindowBounds | null {
  return parsePopoutBoundsFile(readPopoutBoundsFileRaw())[kind] ?? null
}

function savePopoutBounds(kind: PopoutKind, bounds: WindowBounds): void {
  try {
    const existing = parsePopoutBoundsFile(readPopoutBoundsFileRaw())
    writeFileSync(POPOUT_BOUNDS_FILE, JSON.stringify(mergePopoutBounds(existing, kind, bounds)))
  } catch { /* ignore */ }
}

/** True when the window's center sits inside some currently-connected display.
 *  Guards against restoring onto a monitor that has since been unplugged. */
function boundsOnSomeDisplay(b: WindowBounds): boolean {
  const cx = b.x + b.width / 2
  const cy = b.y + b.height / 2
  return screen.getAllDisplays().some((d) => {
    const { x, y, width, height } = d.bounds
    return cx >= x && cx <= x + width && cy >= y && cy <= y + height
  })
}

/** Where a fresh popout of the given KIND should open: that kind's own
 *  last-saved bounds when still visible, otherwise centered on a secondary
 *  monitor if one exists, else the display under the cursor (falls back to
 *  primary), sized to that kind's own default. */
function computePopoutBounds(kind: PopoutKind): WindowBounds {
  const saved = loadPopoutBounds(kind)
  if (saved && boundsOnSomeDisplay(saved)) return saved

  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  const target =
    displays.find((d) => d.id !== primary.id) ??
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { x, y, width, height } = target.workArea
  const { width: w, height: h } = POPOUT_DEFAULT_SIZES[kind]
  return {
    x: Math.round(x + (width - w) / 2),
    y: Math.round(y + (height - h) / 2),
    width: w,
    height: h,
  }
}

// ── window.open policy ──────────────────────────────────────────────────────
// Native windows opened for our OWN routes via window.open, keyed by URL so a
// second open focuses the existing one instead of stacking duplicates.
const internalUrlWindows = new Map<string, BrowserWindow>()

/** The port `win`'s content is served from — our definition of "our own
 *  origin". Read off the live URL so dev and production agree without a second
 *  source of truth; falls back to the env/default while the window is still on
 *  the file:// loading screen. */
function originPort(win: BrowserWindow): string {
  try {
    const p = new URL(win.webContents.getURL()).port
    if (p) return p
  } catch {
    // not a parseable http(s) URL yet — fall through
  }
  return process.env.SERVER_PORT ?? (isDev ? '3332' : '3333')
}

/** Open one of our own routes in a native window — the same chrome-less shell
 *  as the terminal/project popouts, de-duped by URL. */
function openInternalWindow(url: string): void {
  const existing = internalUrlWindows.get(url)
  if (existing && !existing.isDestroyed()) { existing.focus(); return }

  const bounds = computePopoutBounds('internal')
  const w = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    minWidth: 480, minHeight: 320,
    // Must match the default theme — see the main window above.
    backgroundColor: '#ece9d8',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // Remember where the user leaves it (incl. which monitor) for next time.
  const persistBounds = () => { if (!w.isDestroyed()) savePopoutBounds('internal', w.getBounds()) }
  w.on('moved', persistBounds)
  w.on('resized', persistBounds)
  attachWindowOpenPolicy(w)
  internalUrlWindows.set(url, w)
  w.on('closed', () => { internalUrlWindows.delete(url) })
  void w.loadURL(url)
}

/** Decide what `window.open(url)` does when called from `win`.
 *
 *  Our own origin → a native BrowserWindow. Anything else → the system browser
 *  (http/https only; ms-msdt:, file:, javascript: are dropped). The calling
 *  window is never navigated away.
 *
 *  The first branch is the point of this helper: `shell.openExternal` cannot
 *  tell one of our in-app routes from a real website, so every renderer call
 *  site that reached for `window.open('/project-browser?…')` used to escape the
 *  app and pop the user's default browser open on `http://localhost:<port>/…`. */
function attachWindowOpenPolicy(win: BrowserWindow): void {
  // Dec 24 2026: a preload window never shows another page (it would get electronAPI and the window key that signs
  // the window in). Same-port navigations stay; other web addresses open in the system browser; the rest is dropped.
  const guardNavigation = (event: { preventDefault: () => void }, url: string): void => {
    const target = navigationTarget(url, originPort(win))
    if (target === 'stay') return
    event.preventDefault()
    if (target === 'external') void shell.openExternal(url)
  }
  win.webContents.on('will-navigate', guardNavigation)
  win.webContents.on('will-redirect', guardNavigation)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalAppUrl(url, originPort(win))) {
      openInternalWindow(url)
      return { action: 'deny' }
    }
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url)
      }
    } catch {
      // malformed URL — ignore
    }
    return { action: 'deny' }
  })
}

function registerPopoutHandler() {
  ipcMain.handle('window:open-terminal', (_e, opts: { terminalId?: string; originSessionId?: string; label?: string }) => {
    const terminalId = opts?.terminalId
    if (!terminalId) return { ok: false }
    // Don't duplicate — focus an existing popout for this terminal.
    const existing = popoutWindows.get(terminalId)
    if (existing && !existing.isDestroyed()) { existing.focus(); return { ok: true } }

    const port = process.env.SERVER_PORT ?? '3333'
    const qs = new URLSearchParams({ popout: 'terminal', terminalId })
    if (opts.originSessionId) qs.set('originSessionId', opts.originSessionId)
    if (opts.label) qs.set('label', opts.label)

    const bounds = computePopoutBounds('terminal')
    const w = new BrowserWindow({
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      minWidth: 480, minHeight: 320,
      // Must match the default theme — see the main window above.
      backgroundColor: '#ece9d8',
      title: opts.label || 'Floating terminal',
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    // Remember where the user leaves it (incl. which monitor) for next time.
    const persistBounds = () => { if (!w.isDestroyed()) savePopoutBounds('terminal', w.getBounds()) }
    w.on('moved', persistBounds)
    w.on('resized', persistBounds)
    // Same guards as the main window: no reload (loses terminal), no in-app nav.
    w.webContents.on('before-input-event', (ev, input) => {
      if ((input.key === 'r' && (input.meta || input.control)) || input.key === 'F5') ev.preventDefault()
    })
    attachWindowOpenPolicy(w)
    popoutWindows.set(terminalId, w)
    w.on('closed', () => {
      popoutWindows.delete(terminalId)
      // Tell the main window to re-dock the in-app float.
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send('popout:closed', terminalId)
      }
    })
    void w.loadURL(`http://localhost:${port}/?${qs.toString()}`)
    return { ok: true }
  })
}

/** Register the native OS folder picker used by the "Browse…" button in the
 *  session-creation modals. Returns the chosen absolute directory path, or null
 *  when cancelled. */
function registerDirectoryPickerHandler() {
  ipcMain.handle('dialog:select-directory', async (_e, opts?: { defaultPath?: string }) => {
    const parent = mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : undefined
    const result = await dialog.showOpenDialog(parent as BrowserWindow, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: opts?.defaultPath || app.getPath('home'),
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })
}

// Native PROJECT windows, keyed by projectPath. The PROJECT "float" button opens
// the project browser in its own OS window (draggable to another monitor); a DOM
// panel can't leave the app window. De-duped by path — a second open focuses the
// existing window instead of spawning a duplicate.
const projectPopoutWindows = new Map<string, BrowserWindow>()

/** Register the `window:open-project` IPC: open the standalone /project-browser
 *  route in its own native window, placed on a secondary monitor when one exists
 *  (computePopoutBounds) with bounds persisted across opens. */
function registerProjectWindowHandler() {
  ipcMain.handle('window:open-project', (_e, opts: { path?: string; file?: string; label?: string }) => {
    const projectPath = opts?.path
    if (!projectPath) return { ok: false }
    const existing = projectPopoutWindows.get(projectPath)
    if (existing && !existing.isDestroyed()) { existing.focus(); return { ok: true } }

    const port = process.env.SERVER_PORT ?? '3333'
    const qs = new URLSearchParams({ popout: 'project', path: projectPath })
    if (opts.file) qs.set('file', opts.file)

    const bounds = computePopoutBounds('project')
    const w = new BrowserWindow({
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      minWidth: 480, minHeight: 320,
      // Must match the default theme — see the main window above.
      backgroundColor: '#ece9d8',
      title: opts.label || 'Project',
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    // Remember where the user leaves it (incl. which monitor) for next time.
    const persistBounds = () => { if (!w.isDestroyed()) savePopoutBounds('project', w.getBounds()) }
    w.on('moved', persistBounds)
    w.on('resized', persistBounds)
    // Our routes → a native window; external links → the system browser. Never
    // navigate this window away.
    attachWindowOpenPolicy(w)
    projectPopoutWindows.set(projectPath, w)
    w.on('closed', () => { projectPopoutWindows.delete(projectPath) })
    void w.loadURL(`http://localhost:${port}/?${qs.toString()}`)
    return { ok: true }
  })
}

// Native SESSION windows, keyed by sessionId. Pops the WHOLE session (every
// DetailTabs tab — Project/Terminal/Commands/Conversation/AI Popups/Notes/Queue,
// not just the terminal) into its own OS window, mirroring the PROJECT popout
// above rather than the floating-TERMINAL popout: a session has no "in-app
// float" counterpart to re-dock, so unlike `registerPopoutHandler` this never
// sends `popout:closed` — the popout and the main window's own DetailPanel for
// the same session simply coexist, both live views of the same WS-driven state.
const sessionPopoutWindows = new Map<string, BrowserWindow>()

/** Register the `window:open-session` IPC: open the standalone whole-session
 *  view (`?popout=session&sessionId=…`) in its own native window. */
function registerSessionWindowHandler() {
  ipcMain.handle('window:open-session', (_e, opts: { sessionId?: string; label?: string }) => {
    const sessionId = opts?.sessionId
    if (!sessionId) return { ok: false }
    const existing = sessionPopoutWindows.get(sessionId)
    if (existing && !existing.isDestroyed()) { existing.focus(); return { ok: true } }

    const port = process.env.SERVER_PORT ?? '3333'
    const qs = new URLSearchParams({ popout: 'session', sessionId })

    const bounds = computePopoutBounds('session')
    const w = new BrowserWindow({
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      minWidth: 480, minHeight: 320,
      // Must match the default theme — see the main window above.
      backgroundColor: '#ece9d8',
      title: opts.label || 'Session',
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    // Remember where the user leaves it (incl. which monitor) for next time.
    const persistBounds = () => { if (!w.isDestroyed()) savePopoutBounds('session', w.getBounds()) }
    w.on('moved', persistBounds)
    w.on('resized', persistBounds)
    // Same guard as the main window: no reload (loses terminal state), no in-app nav.
    w.webContents.on('before-input-event', (ev, input) => {
      if ((input.key === 'r' && (input.meta || input.control)) || input.key === 'F5') ev.preventDefault()
    })
    attachWindowOpenPolicy(w)
    sessionPopoutWindows.set(sessionId, w)
    w.on('closed', () => { sessionPopoutWindows.delete(sessionId) })
    void w.loadURL(`http://localhost:${port}/?${qs.toString()}`)
    return { ok: true }
  })

  // Called FROM a popped-out session window's own "back to main" icon. Focuses
  // the main window, tells its renderer to deselect back to the session list,
  // then closes the CALLING popout (found via its webContents — not looked up
  // by sessionId, since this handler doesn't know which session it belongs to
  // and doesn't need to: it only ever closes the window that asked).
  ipcMain.handle('window:return-to-main', (e) => {
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      mainWindowRef.webContents.send('popout:return-to-list')
      mainWindowRef.show()
      mainWindowRef.focus()
    }
    const caller = BrowserWindow.fromWebContents(e.sender)
    if (caller && !caller.isDestroyed()) caller.close()
    return { ok: true }
  })
}

// Native QUEUE windows, keyed by sessionId. The QUEUE panel's "float" button opens
// one session's queue in its own OS window (draggable to another monitor),
// mirroring the PROJECT popout. Once it opens, the renderer folds its docked
// panel to the header (QueueTab.handleFloat); the two stay live views of the
// same shared queue, which the per-window echo guard in queueStore keeps in
// step. De-duped per session — a second open focuses the existing window
// instead of stacking a duplicate.
const queuePopoutWindows = new Map<string, BrowserWindow>()

/** Register the `window:open-queue` IPC: open the standalone queue view
 *  (`?popout=queue&sessionId=…`) in its own native window, placed on a
 *  secondary monitor when one exists with its bounds remembered per kind. */
function registerQueueWindowHandler() {
  ipcMain.handle('window:open-queue', (e, opts: { sessionId?: string; label?: string }) => {
    const sessionId = opts?.sessionId
    if (!sessionId) return { ok: false }
    const existing = queuePopoutWindows.get(sessionId)
    if (existing && !existing.isDestroyed()) { existing.focus(); return { ok: true } }

    // Load from the origin of the window that asked, the same source of truth
    // attachWindowOpenPolicy uses: under electron:dev the main window is served
    // by Vite on 3332 while 3333 serves a possibly stale dist/client, and a float
    // that loaded from there would be a different build from the window that
    // opened it. The env/default is only for a caller that cannot be found.
    const caller = BrowserWindow.fromWebContents(e.sender)
    const port = caller ? originPort(caller) : (process.env.SERVER_PORT ?? '3333')
    const qs = new URLSearchParams({ popout: 'queue', sessionId })

    const bounds = computePopoutBounds('queue')
    const w = new BrowserWindow({
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      minWidth: 480, minHeight: 320,
      // Must match the default theme — see the main window above.
      backgroundColor: '#ece9d8',
      title: opts.label || 'Queue',
      webPreferences: {
        preload: PRELOAD_PATH,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    // Remember where the user leaves it (incl. which monitor) for next time.
    const persistBounds = () => { if (!w.isDestroyed()) savePopoutBounds('queue', w.getBounds()) }
    w.on('moved', persistBounds)
    w.on('resized', persistBounds)
    // Our routes → a native window; external links → the system browser. Never
    // navigate this window away. (No reload guard: a queue holds no PTY state.)
    attachWindowOpenPolicy(w)
    queuePopoutWindows.set(sessionId, w)
    w.on('closed', () => { queuePopoutWindows.delete(sessionId) })
    void w.loadURL(`http://localhost:${port}/?${qs.toString()}`)
    return { ok: true }
  })
}

function js(win: BrowserWindow, expr: string) {
  win.webContents.executeJavaScript(expr).catch(() => {})
}

function sendLoadingUpdate(win: BrowserWindow, progress: number, msg: string) {
  js(win, `window.updateProgress && window.updateProgress(${progress}, ${JSON.stringify(msg)})`)
}

function sendLog(win: BrowserWindow, text: string, isError = false) {
  const lines = text.split('\n')
  for (const line of lines) {
    if (!line.trim()) continue
    js(win, `window.addLog && window.addLog(${JSON.stringify(line)}, ${isError})`)
  }
}

/** Intercept process stdout/stderr and mirror every line to the loading screen. */
function captureLogsToLoadingScreen(win: BrowserWindow): () => void {
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)

  ;(process.stdout as NodeJS.WriteStream & { write: (...a: unknown[]) => boolean }).write =
    (chunk: unknown, ...rest: unknown[]) => {
      sendLog(win, String(chunk), false)
      return (origOut as (...a: unknown[]) => boolean)(chunk, ...rest)
    }
  ;(process.stderr as NodeJS.WriteStream & { write: (...a: unknown[]) => boolean }).write =
    (chunk: unknown, ...rest: unknown[]) => {
      sendLog(win, String(chunk), true)
      return (origErr as (...a: unknown[]) => boolean)(chunk, ...rest)
    }

  return () => {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
}

app.whenReady().then(async () => {
  if (isSecondInstance) return
  adoptExistingInstall()
  // Register IPC handlers first so renderer can call them on load
  registerSetupHandlers()
  registerAppHandlers()
  registerSoundHandlers()
  // The window key signs the window in: only this app's own pages may get it (Vite's renderer port under electron:dev).
  registerRemoteHandlers({ appPorts: () => [process.env.SERVER_PORT ?? '3333', ...(isDev ? ['3332'] : [])] })
  // Another computer's shared session in this window, over one socket per computer (Dec 3 2026). Full only.
  registerRemoteRelayHandlers()
  registerNotifyHandlers(() => mainWindowRef)
  registerPopoutHandler()
  registerDirectoryPickerHandler()
  registerProjectWindowHandler()
  registerSessionWindowHandler()
  registerQueueWindowHandler()

  // Create window immediately — shows loading screen in production
  const win = await createWindow()
  mainWindowRef = win
  setupTray(win, desktopAppName(edition))
  buildAppMenu(win)
  // Packaged Mac only (a no-op elsewhere): downloads in the background, installs on the next quit.
  startAutoUpdate({
    edition,
    appName: desktopAppName(edition),
    shutdown: gracefulShutdown,
    onChange: () => { if (!win.isDestroyed()) buildAppMenu(win) },
    showMainWindow: () => {
      if (win.isDestroyed()) return null
      win.show()
      win.focus()
      return win
    },
  })

  if (!isDev) {
    // Production: start Express server in-process, stream logs to loading UI, then navigate
    // In dev mode the server is already running via `tsx watch server/index.ts`
    sendLoadingUpdate(win, 10, 'Starting server')
    process.env.APP_USER_DATA = app.getPath('userData')

    // Lite only: the port it chose. Undefined leaves the choice to the server, as Full always does.
    let litePort: number | undefined
    if (edition === 'lite') {
      const name = JSON.stringify(desktopAppName(edition))
      js(win, `document.title = ${name}; document.querySelector('.title').textContent = ${name}`)
      process.env.AASC_NO_PORT_KILL = '1'
      const configPath = path.join(app.getPath('userData'), 'server-config.json')
      const wanted = resolveServerPort(
        process.argv.slice(2),
        process.env,
        existsSync(configPath) ? readFileSync(configPath, 'utf8') : null,
      )
      const choice = await chooseLitePort(wanted)
      if ('stop' in choice) {
        js(win, `window.showError && window.showError(${JSON.stringify(choice.stop)})`)
        return
      }
      litePort = choice.port
      if (litePort !== wanted) {
        const moved = portMovedMessage(wanted, litePort)
        sendLog(win, moved)
        logMainError(moved)
      }
    }

    // Mirror all stdout/stderr to the loading screen
    const restoreLogs = captureLogsToLoadingScreen(win)

    try {
      // server-bundle.cjs is a CJS bundle produced by esbuild (npm run build:server)
      const serverPath = path.join(PROJECT_ROOT, 'dist', 'server-bundle.cjs')
      const serverModule = require(serverPath) as {
        startServer: (port?: number, options?: { cloudEncryption: { isAvailable(): boolean; encrypt(value: string): Buffer; decrypt(value: Buffer): string }; appInfo?: { version: string; lite: boolean }; peers?: ReturnType<typeof createPeerAccess>; computersWindowKey?: string }) => Promise<number>
        shutdownServer: () => Promise<void>
        onKeepAwakeChange?: (listener: (awake: boolean) => void) => () => void
      }
      serverShutdown = serverModule.shutdownServer
      // Keep-awake (AASC-16): while the server says an agent is busy and the
      // setting is on, stop the Mac from idling into sleep so a phone can still
      // reach it. Never keeps the display on.
      let powerBlockerId: number | null = null
      serverModule.onKeepAwakeChange?.((awake) => {
        if (awake && powerBlockerId === null) {
          powerBlockerId = powerSaveBlocker.start('prevent-app-suspension')
        } else if (!awake && powerBlockerId !== null) {
          powerSaveBlocker.stop(powerBlockerId)
          powerBlockerId = null
        }
      })
      sendLoadingUpdate(win, 30, 'Starting server')
      // The cloud device token is encrypted with the OS keychain. Linux's
      // 'basic_text' backend is plain obfuscation, so it counts as unavailable.
      const port = await serverModule.startServer(litePort, {
        cloudEncryption: {
          isAvailable: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
          encrypt: (value) => safeStorage.encryptString(value),
          decrypt: (value) => safeStorage.decryptString(value),
        },
        // What this install tells its AASC Cloud account about itself (plan 18).
        appInfo: { version: app.getVersion(), lite: edition === 'lite' },
        // Peer control (Dec 8 2026): the paired computers, without secrets, for a global central's computer_* tools.
        peers: createPeerAccess(),
        // Plan Part A (Dec 19 2026): only this app's window may act on another computer through /api/computers.
        computersWindowKey: computersWindowKey(),
      })
      process.env.SERVER_PORT = String(port)
      sendLoadingUpdate(win, 95, 'Loading app')
      restoreLogs()
      await win.loadURL(`http://localhost:${port}`)
    } catch (err) {
      restoreLogs()
      const msg = err instanceof Error ? err.message : String(err)
      js(win, `window.showError && window.showError(${JSON.stringify(msg)})`)
    }
  }
})

function buildAppMenu(win: BrowserWindow) {
  const isMac = process.platform === 'darwin'

  const template: Electron.MenuItemConstructorOptions[] = [
    // macOS app menu (required for Cmd+Q, about, etc.)
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' as const },
        ...updateMenuItems(),
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const },
      ],
    }] : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'pasteAndMatchStyle' as const },
        { role: 'selectAll' as const },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: isMac ? 'Cmd+R' : 'Ctrl+R',
          click: () => { win.webContents.reload() },
        },
        {
          label: 'Force Reload',
          accelerator: isMac ? 'Cmd+Shift+R' : 'Ctrl+Shift+R',
          click: () => { win.webContents.reloadIgnoringCache() },
        },
        { type: 'separator' },
        {
          label: 'Zoom In',
          accelerator: isMac ? 'Cmd+=' : 'Ctrl+=',
          click: () => { win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5) },
        },
        {
          label: 'Zoom Out',
          accelerator: isMac ? 'Cmd+-' : 'Ctrl+-',
          click: () => { win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5) },
        },
        {
          label: 'Reset Zoom',
          accelerator: isMac ? 'Cmd+0' : 'Ctrl+0',
          click: () => { win.webContents.setZoomLevel(0) },
        },
        { type: 'separator' },
        {
          label: 'Toggle Fullscreen',
          accelerator: isMac ? 'Ctrl+Cmd+F' : 'F11',
          click: () => { win.setFullScreen(!win.isFullScreen()) },
        },
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Graceful shutdown: notify renderer to save workspace, then shut down server.
// This runs BEFORE windows close, so the server is still alive.
let isQuitting = false
let shutdownPromise: Promise<void> | null = null
app.on('before-quit', async (e) => {
  if (isQuitting) return
  e.preventDefault()
  await gracefulShutdown()
  app.quit()
})

/**
 * Save the workspace, kill the terminals and stop the server. Runs once: a normal quit calls it from
 * before-quit; "Restart to Install" calls it before handing the quit to the updater, after which
 * before-quit sees `isQuitting` and lets the quit through.
 */
function gracefulShutdown(): Promise<void> {
  // A second caller waits for the shutdown already running instead of racing past the workspace save.
  shutdownPromise ??= runShutdown()
  return shutdownPromise
}

async function runShutdown(): Promise<void> {
  isQuitting = true
  closeRemoteRelays()

  // Tell renderer to save workspace — wait up to 5s for it to finish
  const windows = BrowserWindow.getAllWindows()
  if (windows.length > 0) {
    const win = windows[0]
    try {
      await Promise.race([
        new Promise<void>((resolve) => {
          ipcMain.once('app:close-ready', () => resolve())
          win.webContents.send('app:before-close')
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ])
    } catch {
      // best effort — don't block quit
    }
  }

  // Shut down server (save SQLite snapshot, close DB)
  if (serverShutdown) {
    const fn = serverShutdown
    serverShutdown = null
    try {
      await fn()
    } catch {
      // best effort
    }
  }
}

app.on('window-all-closed', () => {
  // Do nothing — tray keeps app alive.
  // Actual quit comes from tray "Quit" menu item only.
})

// macOS: clicking the dock icon should bring the window back into focus.
// The window is hidden (not destroyed) when the user clicks X, so we just show it.
app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length > 0) {
    allWindows[0].show()
    allWindows[0].focus()
  }
})
