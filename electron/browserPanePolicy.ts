// browserPanePolicy.ts — the rules for the session BROWSER tab's <webview> and its pop-out window (Dec 8 2026).
// Pure (no electron import), so test/electronBrowserPane.test.ts checks them without starting Electron;
// browserPane.ts applies them.
//
// A page shown there is any site the person types, so it gets nothing of AASC's: no preload (no electronAPI), no
// Node, a sandbox, and its own cookie jar (BROWSER_PARTITION), never the app's sign-in. It may only ever be an
// http(s) page, and it asks for no device: microphone, camera, location and notifications are refused.

export const BROWSER_PARTITION = 'persist:aasc-browser'

/** The only permissions a page in the BROWSER tab is given: copying to the clipboard, and full screen for video. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write', 'fullscreen'])

export function isBrowsableUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

const LOOPBACK_HOST = /^(?:localhost|[\w.-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i

/**
 * Is this AASC's own dashboard: a loopback name on the app's port (Dec 14 2026 review)? Shown in a session's browser
 * it would be a second dashboard that every server gate takes for the Mac itself, which an agent could then drive
 * past its MCP scope. `port` is the app's port as a string.
 */
export function isOwnAppAddress(raw: string, port: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const urlPort = url.port || (url.protocol === 'https:' ? '443' : '80')
    return urlPort === port && LOOPBACK_HOST.test(url.hostname)
  } catch {
    return false
  }
}

/** A page a session's browser may show: http(s), and never the app itself. */
export function isSessionBrowsableUrl(raw: string, port: string): boolean {
  return isBrowsableUrl(raw) && !isOwnAppAddress(raw, port)
}

/** Schemes a page's requests may use (webRequest gate): no file:, chrome:, devtools: or custom app schemes. */
const REQUEST_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'ws:', 'wss:', 'blob:', 'data:'])

export function isAllowedRequestUrl(raw: string): boolean {
  try {
    return REQUEST_SCHEMES.has(new URL(raw).protocol)
  } catch {
    return false
  }
}

/** How long after a click or key press a page may open one popup or start one download. */
export const GESTURE_WINDOW_MS = 1000

/**
 * One popup (or download) per real click or key press, within GESTURE_WINDOW_MS: Electron has no popup blocker, so
 * without this a page's script could open any number of tabs in the person's signed-in browser.
 */
export function createGestureGate(now: () => number = Date.now): { noteInput(): void; take(): boolean } {
  let last = Number.NEGATIVE_INFINITY
  let spent = true
  return {
    noteInput() {
      last = now()
      spent = false
    },
    take() {
      if (spent || now() - last > GESTURE_WINDOW_MS) return false
      spent = true
      return true
    },
  }
}

export function browserPermissionAllowed(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission)
}

/**
 * Rewrites a <webview>'s preferences in `will-attach-webview` (mutating them is how Electron takes the change) and
 * says whether it may attach at all: only to an http(s) page.
 */
export function hardenWebview(prefs: Record<string, unknown>, params: Record<string, string | undefined>): boolean {
  delete prefs.preload
  delete prefs.preloadURL
  delete params.preload
  prefs.nodeIntegration = false
  prefs.nodeIntegrationInSubFrames = false
  prefs.nodeIntegrationInWorker = false
  prefs.contextIsolation = true
  prefs.sandbox = true
  prefs.webSecurity = true
  prefs.allowRunningInsecureContent = false
  // Settings a page's `webpreferences=` attribute could carry in: Blink flags, a nested <webview>, extra args.
  delete prefs.enableBlinkFeatures
  delete prefs.additionalArguments
  prefs.experimentalFeatures = false
  prefs.webviewTag = false
  prefs.plugins = false
  prefs.partition = BROWSER_PARTITION
  params.partition = BROWSER_PARTITION
  return isBrowsableUrl(params.src ?? '')
}
