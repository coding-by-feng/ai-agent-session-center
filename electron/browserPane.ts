// browserPane.ts — applies browserPanePolicy.ts (Dec 8 2026): every <webview> any AASC window attaches is stripped
// of preload and Node, sandboxed and put in its own partition; its pages can open a popup (to the system browser) or
// start a download only right after a real click or key press, and never load anything but http(s): the partition
// cancels other schemes on every request and serves no file: at all, because the host page's own loadURL never
// passes `will-navigate` (security review, Dec 8 2026). The partition refuses device permissions. Also the BROWSER
// tab's pop-out (`window:open-browser`): a plain window with no preload in the same partition, titled by its address.
//
// Only the main window and the session pop-out turn `webviewTag` on (main.ts); the gate here covers any window.
import { app, BrowserWindow, ipcMain, session, shell, type WebContents } from 'electron'
import {
  BROWSER_PARTITION, browserPermissionAllowed, createGestureGate, hardenWebview, isAllowedRequestUrl, isBrowsableUrl,
} from './browserPanePolicy.js'

/** Each page's click/key gate, for popups and downloads. */
const gates = new WeakMap<WebContents, ReturnType<typeof createGestureGate>>()

const GESTURES: ReadonlySet<string> = new Set(['mouseDown', 'keyDown', 'rawKeyDown'])

/** A page's popups go to the system browser after a real gesture only; its navigation stays on http(s). */
function guardPage(contents: WebContents): void {
  const gate = createGestureGate()
  gates.set(contents, gate)
  contents.on('input-event', (_event, input) => {
    if (GESTURES.has(input.type)) gate.noteInput()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (isBrowsableUrl(url) && gate.take()) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (!isBrowsableUrl(url)) event.preventDefault()
  })
  // The host page's loadURL / src skips will-navigate: stop a main-frame load that isn't http(s) as it starts.
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !isBrowsableUrl(details.url)) contents.stop()
  })
}

function openBrowserWindow(url: unknown): { ok: boolean } {
  if (typeof url !== 'string' || !isBrowsableUrl(url)) return { ok: false }
  const w = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 480,
    minHeight: 320,
    title: url,
    webPreferences: {
      partition: BROWSER_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  guardPage(w.webContents)
  // No address bar: the title is the address, never the page's own <title> (it could pose as another site).
  w.on('page-title-updated', (event) => event.preventDefault())
  w.webContents.on('did-navigate', (_event, address) => { if (!w.isDestroyed()) w.setTitle(address) })
  w.webContents.on('did-navigate-in-page', (_event, address, isMainFrame) => { if (isMainFrame && !w.isDestroyed()) w.setTitle(address) })
  void w.loadURL(url)
  return { ok: true }
}

/** Call once, after app ready and before the first window. */
export function installBrowserPane(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event, prefs, params) => {
      if (!hardenWebview(prefs as unknown as Record<string, unknown>, params as unknown as Record<string, string | undefined>)) {
        event.preventDefault()
      }
    })
    if (contents.getType() === 'webview') guardPage(contents)
  })
  hardenBrowserSession(session.fromPartition(BROWSER_PARTITION))
  ipcMain.handle('window:open-browser', (_e, opts: { url?: unknown } | undefined) => openBrowserWindow(opts?.url))
}

/**
 * The rules every browser partition gets: the shared BROWSER one, and each session's own (browserInstances.ts, Dec 14
 * 2026): no device permissions, http(s) requests only, no file:, and a download only right after a real click or key.
 */
export function hardenBrowserSession(ses: Electron.Session): void {
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(browserPermissionAllowed(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => browserPermissionAllowed(permission))
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedRequestUrl(details.url) }))
  ses.protocol.handle('file', () => new Response('Not available in the AASC browser.', { status: 403 }))
  // A download needs a click or key press just before it, like a popup; then Electron asks where to save it.
  ses.on('will-download', (event, _item, contents) => {
    if (!contents || !gates.get(contents)?.take()) event.preventDefault()
  })
}

/** A session browser's page joins the download rule above with its own gesture gate. */
export function registerGestureGate(contents: WebContents, gate: ReturnType<typeof createGestureGate>): void {
  gates.set(contents, gate)
}
