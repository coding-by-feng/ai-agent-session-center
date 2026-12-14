// browserInstances.ts — each session's own browser in the desktop app (Dec 14 2026, docs/feature/frontend/browser-tab.md).
//
// One tab set per session (browserTabsModel.ts records), each tab a WebContentsView in that session's own cookie
// partition (`persist:aasc-browser-<hash>`), hardened like the BROWSER tab's webview (browserPane.ts
// hardenBrowserSession: no preload, no Node, sandbox, http(s) only, no device permissions). The tab sets are kept in
// <userData>/browser-tabs.json and come back lazily: a tab's page is only created when it is first shown or driven.
//
// Two drivers share one browser:
//  - the person, through the BROWSER tab (IPC `browserTabs:*`): the renderer reports where the tab's stage sits and
//    the active tab's view is laid over it (`attach` / `bounds` / `detach`; the renderer detaches while a dialog or
//    menu is open, since a native view paints over every DOM overlay);
//  - the session's agent, through the server's browser_* tools (the BrowserControl `createBrowserControl` returns),
//    over the Chrome DevTools Protocol (webContents.debugger) and an isolated world (browserPageScripts.ts).
//
// Agent input never counts as a person's gesture: a page can't use an agent's click to open the system browser or
// start a download. A link that opens a new window opens a new tab in this browser instead (bounded by MAX_TABS).
import { app, BrowserWindow, clipboard, ipcMain, nativeImage, session, WebContentsView, type WebContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createGestureGate, isSessionBrowsableUrl } from './browserPanePolicy.js'

/** http(s) and never AASC's own dashboard (its port is set once the server is up). Dec 14 2026 review. */
const sessionBrowsable = (url: string): boolean => isSessionBrowsableUrl(url, process.env.SERVER_PORT ?? '3333')
import { hardenBrowserSession, registerGestureGate } from './browserPane.js'
import { parseKeys, pressAllowedInPassword } from './browserKeys.js'
import {
  FOCUSED_IS_PASSWORD_SCRIPT, PAGE_WORLD, SELECTION_SCRIPT, SNAPSHOT_SCRIPT, focusFieldScript, locateScript, textScript,
} from './browserPageScripts.js'
import {
  MAX_TABS, closeTab, createInstance, openTab, pageChanged, parseStore, rekeyInstances, renameTab, serializeStore,
  setAiNaming, switchTab, type BrowserInstanceRecord, type BrowserTabRecord, type TabNamer,
} from './browserTabsModel.js'

// The shapes the server sees (server/browserControl.ts); repeated here because electron/ compiles apart from server/.
export interface BrowserTabView {
  back?: boolean
  forward?: boolean
  id: string
  url: string
  title: string
  name: string | null
  nameBy: TabNamer | null
  aiNaming: boolean
  active: boolean
  loading: boolean
  naming: boolean
}
export interface BrowserPageEvent {
  key: string
  tabId: string
  url: string
  title: string
  nameBy: TabNamer | null
  aiNaming: boolean
  closed?: boolean
}
type ErrorCode = 'NOT_FOUND' | 'INVALID' | 'REFUSED' | 'LIMIT' | 'FAILED'
/** Matches server/browserControl.ts BrowserError by name and code (the server re-wraps it). */
class BrowserError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message)
    this.name = 'BrowserError'
  }
}

interface Live {
  view: WebContentsView
  loading: boolean
  naming: boolean
}

interface Attachment {
  win: BrowserWindow
  bounds: Electron.Rectangle
  shown: WebContentsView | null
}

const KEY_RE = /^[A-Za-z0-9._:-]{1,200}$/
const NAV_TIMEOUT_MS = 15_000
const SETTLE_MS = 400

let records = new Map<string, BrowserInstanceRecord>()
const live = new Map<string, Map<string, Live>>()
const attached = new Map<string, Attachment>()
const hardened = new Set<string>()
const listeners = new Set<(e: BrowserPageEvent) => void>()
/** Pages an agent is driving right now: their input events are not a person's gesture. */
const agentDriving = new WeakMap<WebContents, number>()
/** Pages an agent just clicked in: a window.open there may become a tab of this browser. */
const agentClickUntil = new WeakMap<WebContents, number>()
let storePath = ''
let saveTimer: ReturnType<typeof setTimeout> | null = null

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function validKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY_RE.test(key)) throw new BrowserError('INVALID', 'Not a session id.')
  return key
}

// ---------------------------------------------------------------------------
// Records, persistence, broadcast
// ---------------------------------------------------------------------------

function load(): void {
  try {
    records = parseStore(fs.readFileSync(storePath, 'utf8'))
  } catch {
    records = new Map()
  }
}

function saveSoon(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    const tmp = `${storePath}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, serializeStore(records), { mode: 0o600 })
      fs.renameSync(tmp, storePath)
    } catch {
      // Disk full or read-only: the tabs live on in memory.
    }
  }, 800)
}

function instance(key: string): BrowserInstanceRecord {
  let inst = records.get(key)
  if (!inst) {
    inst = createInstance(key)
    records = new Map(records).set(key, inst)
  }
  return inst
}

function put(inst: BrowserInstanceRecord): void {
  records = new Map(records).set(inst.key, inst)
  saveSoon()
  broadcast(inst.key)
  layout(inst.key)
}

function viewOf(key: string, t: BrowserTabRecord, activeId: string | null): BrowserTabView {
  const l = live.get(key)?.get(t.id)
  const wc = l && !l.view.webContents.isDestroyed() ? l.view.webContents : null
  return {
    ...t,
    active: t.id === activeId,
    loading: l?.loading ?? false,
    naming: l?.naming ?? false,
    back: wc ? wc.navigationHistory.canGoBack() : false,
    forward: wc ? wc.navigationHistory.canGoForward() : false,
  }
}

function state(key: string): { key: string; tabs: BrowserTabView[]; activeId: string | null; max: number } {
  const inst = records.get(key)
  return { key, tabs: inst ? inst.tabs.map((t) => viewOf(key, t, inst.activeId)) : [], activeId: inst?.activeId ?? null, max: MAX_TABS }
}

function broadcast(key: string): void {
  const s = state(key)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('browserTabs:changed', s)
  }
}

function emitPage(key: string, t: BrowserTabRecord, closed = false): void {
  const e: BrowserPageEvent = { key, tabId: t.id, url: t.url, title: t.title, nameBy: t.nameBy, aiNaming: t.aiNaming, ...(closed ? { closed } : {}) }
  for (const l of listeners) {
    try { l(e) } catch { /* a listener's failure is its own */ }
  }
}

function findTab(key: string, tabId: string | null): BrowserTabRecord {
  const inst = records.get(key)
  const id = tabId ?? inst?.activeId ?? null
  const tab = id ? inst?.tabs.find((t) => t.id === id) : undefined
  if (!tab) throw new BrowserError('NOT_FOUND', tabId ? `This browser has no tab ${tabId}.` : 'This browser has no tab open.')
  return tab
}

// ---------------------------------------------------------------------------
// Live pages
// ---------------------------------------------------------------------------

function partitionSession(partition: string): Electron.Session {
  const ses = session.fromPartition(partition)
  if (!hardened.has(partition)) {
    hardenBrowserSession(ses)
    hardened.add(partition)
  }
  return ses
}

function liveTab(key: string, tabId: string): Live {
  const inst = records.get(key)
  const rec = inst?.tabs.find((t) => t.id === tabId)
  if (!inst || !rec) throw new BrowserError('NOT_FOUND', `This browser has no tab ${tabId}.`)
  let tabs = live.get(key)
  if (!tabs) {
    tabs = new Map()
    live.set(key, tabs)
  }
  const have = tabs.get(tabId)
  if (have && !have.view.webContents.isDestroyed()) return have
  const view = new WebContentsView({
    webPreferences: {
      session: partitionSession(inst.partition),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
  const entry: Live = { view, loading: false, naming: false }
  tabs.set(tabId, entry)
  wirePage(key, tabId, entry)
  if (sessionBrowsable(rec.url)) void view.webContents.loadURL(rec.url).catch(() => { /* did-fail-load reports it */ })
  return entry
}

/** The key a tab belongs to now (its session may have been re-keyed since the page was made). */
function keyOfView(view: WebContentsView, fallback: string): string {
  for (const [key, tabs] of live) {
    for (const l of tabs.values()) if (l.view === view) return key
  }
  return fallback
}

function wirePage(firstKey: string, tabId: string, entry: Live): void {
  const wc = entry.view.webContents
  const gate = createGestureGate()
  registerGestureGate(wc, gate)
  const keyNow = (): string => keyOfView(entry.view, firstKey)

  wc.on('input-event', (_e, input) => {
    if ((agentDriving.get(wc) ?? 0) > 0) return
    if (input.type === 'mouseDown' || input.type === 'keyDown' || input.type === 'rawKeyDown') gate.noteInput()
  })
  // A new window becomes a tab here, after a person's click or an agent's click (never on its own).
  wc.setWindowOpenHandler(({ url }) => {
    const agentClick = (agentClickUntil.get(wc) ?? 0) > Date.now()
    if (sessionBrowsable(url) && (gate.take() || agentClick)) {
      const key = keyNow()
      const r = openTab(instance(key), url, { activate: true })
      if (r.ok) {
        put(r.instance)
        liveTab(key, r.tab.id)
        emitPage(key, r.tab)
      }
    }
    return { action: 'deny' }
  })
  wc.on('will-navigate', (event, url) => {
    if (!sessionBrowsable(url)) event.preventDefault()
  })
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !sessionBrowsable(details.url)) wc.stop()
  })
  const changed = (page: { url?: string; title?: string }): void => {
    const key = keyNow()
    const inst = records.get(key)
    if (!inst) return
    const next = pageChanged(inst, tabId, page)
    if (next === inst) return
    put(next)
    const t = next.tabs.find((x) => x.id === tabId)
    if (t) emitPage(key, t)
  }
  wc.on('did-navigate', (_e, url) => changed({ url, title: wc.getTitle() }))
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) changed({ url }) })
  wc.on('page-title-updated', (_e, title) => changed({ title }))
  wc.on('did-start-loading', () => { entry.loading = true; broadcast(keyNow()) })
  wc.on('did-stop-loading', () => { entry.loading = false; broadcast(keyNow()) })
  // The person's keys while the page has focus: ⌘T new tab (the BROWSER tab's address bar), ⌘W close, ⌘⇧C copy address.
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.meta || input.control)) return
    const k = input.key.toLowerCase()
    const key = keyNow()
    if (k === 't' && !input.shift) {
      event.preventDefault()
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('browserTabs:command', { key, command: 'new-tab' })
    } else if (k === 'w' && !input.shift) {
      event.preventDefault()
      closeTabNow(key, tabId)
    } else if (k === 'c' && input.shift) {
      event.preventDefault()
      const t = records.get(key)?.tabs.find((x) => x.id === tabId)
      if (t) clipboard.writeText(t.url)
    }
  })
}

function destroyLive(key: string, tabId: string): void {
  const l = live.get(key)?.get(tabId)
  if (!l) return
  const a = attached.get(key)
  if (a && a.shown === l.view) {
    if (!a.win.isDestroyed()) a.win.contentView.removeChildView(l.view)
    a.shown = null
  }
  live.get(key)?.delete(tabId)
  if (!l.view.webContents.isDestroyed()) l.view.webContents.close()
}

function closeTabNow(key: string, tabId: string): void {
  const inst = records.get(key)
  const rec = inst?.tabs.find((t) => t.id === tabId)
  if (!inst || !rec) throw new BrowserError('NOT_FOUND', `This browser has no tab ${tabId}.`)
  destroyLive(key, tabId)
  put(closeTab(inst, tabId))
  emitPage(key, rec, true)
}

// ---------------------------------------------------------------------------
// Showing the active tab over the BROWSER tab's stage
// ---------------------------------------------------------------------------

function layout(key: string): void {
  const a = attached.get(key)
  if (!a || a.win.isDestroyed()) return
  const inst = records.get(key)
  const want = inst?.activeId ? liveTab(key, inst.activeId).view : null
  if (a.shown && a.shown !== want) {
    a.win.contentView.removeChildView(a.shown)
    a.shown = null
  }
  if (want) {
    if (a.shown !== want) {
      a.win.contentView.addChildView(want)
      a.shown = want
    }
    want.setBounds(a.bounds)
  }
}

function scaledBounds(win: BrowserWindow, raw: unknown): Electron.Rectangle {
  const b = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const zoom = win.webContents.getZoomFactor() || 1
  return {
    x: Math.max(0, Math.round(num(b.x) * zoom)),
    y: Math.max(0, Math.round(num(b.y) * zoom)),
    width: Math.max(0, Math.round(num(b.width) * zoom)),
    height: Math.max(0, Math.round(num(b.height) * zoom)),
  }
}

function attach(win: BrowserWindow, key: string, bounds: Electron.Rectangle): void {
  const old = attached.get(key)
  if (old && old.win !== win && old.shown && !old.win.isDestroyed()) old.win.contentView.removeChildView(old.shown)
  attached.set(key, { win, bounds, shown: old && old.win === win ? old.shown : null })
  instance(key)
  layout(key)
}

function detach(key: string, win: BrowserWindow | null): void {
  const a = attached.get(key)
  if (!a || (win && a.win !== win)) return
  if (a.shown && !a.win.isDestroyed()) a.win.contentView.removeChildView(a.shown)
  attached.delete(key)
}

// ---------------------------------------------------------------------------
// Driving a page (CDP + isolated world)
// ---------------------------------------------------------------------------

async function cdp(wc: WebContents, method: string, params?: Record<string, unknown>): Promise<any> {
  if (!wc.debugger.isAttached()) {
    try {
      wc.debugger.attach('1.3')
    } catch {
      throw new BrowserError('FAILED', 'AASC could not take control of this page (its developer tools may be open).')
    }
  }
  return wc.debugger.sendCommand(method, params)
}

async function asAgent<T>(wc: WebContents, fn: () => Promise<T>): Promise<T> {
  agentDriving.set(wc, (agentDriving.get(wc) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    agentDriving.set(wc, Math.max(0, (agentDriving.get(wc) ?? 1) - 1))
  }
}

async function inPage<T>(wc: WebContents, code: string): Promise<T> {
  try {
    return (await wc.executeJavaScriptInIsolatedWorld(PAGE_WORLD, [{ code }])) as T
  } catch {
    throw new BrowserError('FAILED', 'The page did not answer (it may still be loading).')
  }
}

async function settle(wc: WebContents): Promise<void> {
  await sleep(SETTLE_MS)
  const until = Date.now() + 10_000
  while (wc.isLoading() && Date.now() < until) await sleep(150)
}

const pageOf = (key: string, tabId: string | null): { tab: BrowserTabRecord; wc: WebContents } => {
  const tab = findTab(key, tabId)
  return { tab, wc: liveTab(key, tab.id).view.webContents }
}

const tabView = (key: string, tabId: string): BrowserTabView => {
  const inst = records.get(key)
  const t = inst?.tabs.find((x) => x.id === tabId)
  if (!inst || !t) throw new BrowserError('NOT_FOUND', `This browser has no tab ${tabId}.`)
  return viewOf(key, t, inst.activeId)
}

async function loadPage(wc: WebContents, url: string): Promise<void> {
  if (!sessionBrowsable(url)) throw new BrowserError('INVALID', 'Only http(s) addresses open in the AASC browser, and never AASC itself.')
  await Promise.race([wc.loadURL(url).catch(() => undefined), sleep(NAV_TIMEOUT_MS)])
}

async function sendKey(wc: WebContents, combo: string): Promise<void> {
  const k = parseKeys(combo)
  if (!k) throw new BrowserError('INVALID', `AASC doesn't know the key ${JSON.stringify(combo)}.`)
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: k.modifiers }
  await cdp(wc, 'Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) })
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

// ---------------------------------------------------------------------------
// The server's surface (server/browserControl.ts BrowserControl)
// ---------------------------------------------------------------------------

export function createBrowserControl() {
  return {
    tabs: (key: string): BrowserTabView[] => state(validKey(key)).tabs,

    async open(key: string, url: string, opts: { activate: boolean; name?: string | null }): Promise<BrowserTabView> {
      validKey(key)
      if (!sessionBrowsable(url)) throw new BrowserError('INVALID', 'Only http(s) addresses open in the AASC browser, and never AASC itself.')
      const r = openTab(instance(key), url, { activate: opts.activate, name: opts.name ?? null, nameBy: 'agent' })
      if ('reason' in r) {
        throw r.reason === 'limit'
          ? new BrowserError('LIMIT', `This browser already has ${MAX_TABS} tabs open.`)
          : new BrowserError('INVALID', 'Only http(s) addresses open in the AASC browser.')
      }
      put(r.instance)
      const wc = liveTab(key, r.tab.id).view.webContents
      emitPage(key, r.tab)
      await settle(wc)
      return tabView(key, r.tab.id)
    },

    switchTo(key: string, tabId: string): BrowserTabView {
      findTab(validKey(key), tabId)
      put(switchTab(records.get(key) as BrowserInstanceRecord, tabId))
      return tabView(key, tabId)
    },

    close(key: string, tabId: string): void {
      closeTabNow(validKey(key), tabId)
    },

    async navigate(key: string, tabId: string | null, url: string): Promise<BrowserTabView> {
      validKey(key)
      if (!records.get(key)?.activeId && tabId === null) return this.open(key, url, { activate: true })
      const { tab, wc } = pageOf(key, tabId)
      await loadPage(wc, url)
      return tabView(key, tab.id)
    },

    async go(key: string, tabId: string | null, where: 'back' | 'forward' | 'reload'): Promise<BrowserTabView> {
      const { tab, wc } = pageOf(validKey(key), tabId)
      const nav = wc.navigationHistory
      if (where === 'back' && nav.canGoBack()) nav.goBack()
      else if (where === 'forward' && nav.canGoForward()) nav.goForward()
      else if (where === 'reload') wc.reload()
      await settle(wc)
      return tabView(key, tab.id)
    },

    async snapshot(key: string, tabId: string | null) {
      const { tab, wc } = pageOf(validKey(key), tabId)
      if (wc.isLoading()) await settle(wc)
      const r = await inPage<{ elements: unknown[]; truncated: boolean; url: string; title: string }>(wc, SNAPSHOT_SCRIPT)
      return { tabId: tab.id, url: r.url, title: r.title, elements: r.elements as never, truncated: r.truncated }
    },

    async text(key: string, tabId: string | null, maxChars: number) {
      const { tab, wc } = pageOf(validKey(key), tabId)
      if (wc.isLoading()) await settle(wc)
      const r = await inPage<{ text: string; truncated: boolean; url: string; title: string }>(wc, textScript(maxChars))
      return { tabId: tab.id, ...r }
    },

    async screenshot(key: string, tabId: string | null) {
      const { tab, wc } = pageOf(validKey(key), tabId)
      if (wc.isLoading()) await settle(wc)
      const shot = await cdp(wc, 'Page.captureScreenshot', { format: 'png' })
      const png = Buffer.from(String(shot?.data ?? ''), 'base64')
      if (png.length === 0) throw new BrowserError('FAILED', 'The page gave no picture (it may not have drawn yet).')
      const size = nativeImage.createFromBuffer(png).getSize()
      return { tabId: tab.id, png, width: size.width, height: size.height }
    },

    async click(key: string, tabId: string | null, ref: string): Promise<BrowserTabView> {
      const { tab, wc } = pageOf(validKey(key), tabId)
      const at = await inPage<{ missing?: boolean; x?: number; y?: number }>(wc, locateScript(ref))
      if (at.missing || typeof at.x !== 'number' || typeof at.y !== 'number') {
        throw new BrowserError('INVALID', `No element ${ref} on this page now (the page changed since the snapshot).`)
      }
      await asAgent(wc, async () => {
        agentClickUntil.set(wc, Date.now() + 1_000)
        const pos = { x: at.x, y: at.y, button: 'left', clickCount: 1 }
        await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
        await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...pos })
        await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...pos })
      })
      await settle(wc)
      return tabView(key, tab.id)
    },

    async type(key: string, tabId: string | null, ref: string, text: string, opts: { submit: boolean; replace: boolean }): Promise<BrowserTabView> {
      const { tab, wc } = pageOf(validKey(key), tabId)
      const f = await inPage<{ missing?: boolean; password?: boolean; notField?: boolean; ok?: boolean }>(wc, focusFieldScript(ref, opts.replace))
      if (f.password) throw new BrowserError('REFUSED', 'That is a password field: AASC never types into one.')
      if (f.missing) throw new BrowserError('INVALID', `No element ${ref} on this page now (the page changed since the snapshot).`)
      if (f.notField) throw new BrowserError('INVALID', `${ref} is not a text field.`)
      await asAgent(wc, async () => {
        if (await inPage<boolean>(wc, FOCUSED_IS_PASSWORD_SCRIPT)) throw new BrowserError('REFUSED', 'The page moved typing into a password field: nothing was typed.')
        if (text !== '') await cdp(wc, 'Input.insertText', { text })
        if (opts.submit) await sendKey(wc, 'Enter')
      })
      if (opts.submit) await settle(wc)
      return tabView(key, tab.id)
    },

    async press(key: string, tabId: string | null, keys: string): Promise<BrowserTabView> {
      const { tab, wc } = pageOf(validKey(key), tabId)
      const stroke = parseKeys(keys)
      await asAgent(wc, async () => {
        // Typing, pasting or deleting in a password field is refused, as browser_type refuses it (Dec 14 2026).
        if (stroke && !pressAllowedInPassword(stroke) && (await inPage<boolean>(wc, FOCUSED_IS_PASSWORD_SCRIPT))) {
          throw new BrowserError('REFUSED', 'A password field has focus: AASC never types into one.')
        }
        await sendKey(wc, keys)
      })
      await sleep(150)
      return tabView(key, tab.id)
    },

    async copy(key: string, tabId: string | null, what: 'url' | 'title' | 'selection'): Promise<string> {
      const tab = findTab(validKey(key), tabId)
      const text = what === 'url' ? tab.url : what === 'title' ? tab.title : await inPage<string>(liveTab(key, tab.id).view.webContents, SELECTION_SCRIPT)
      clipboard.writeText(text)
      return text
    },

    rename(key: string, tabId: string, name: string | null, by: TabNamer, forUrl?: string): BrowserTabView {
      const tab = findTab(validKey(key), tabId)
      if (forUrl !== undefined && tab.url !== forUrl) return tabView(key, tabId)
      const inst = records.get(key) as BrowserInstanceRecord
      const next = renameTab(inst, tabId, name, by)
      if (next !== inst) {
        put(next)
        const t = next.tabs.find((x) => x.id === tabId)
        if (t) emitPage(key, t)
      }
      return tabView(key, tabId)
    },

    setNaming(key: string, tabId: string, on: boolean): void {
      const l = live.get(validKey(key))?.get(tabId)
      if (l && l.naming !== on) {
        l.naming = on
        broadcast(key)
      }
    },

    onPageChanged(listener: (e: BrowserPageEvent) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    rekey(oldKey: string, newKey: string): void {
      if (!KEY_RE.test(oldKey) || !KEY_RE.test(newKey)) return
      const next = rekeyInstances(records, oldKey, newKey)
      if (next === records) return
      records = next
      const tabs = live.get(oldKey)
      live.delete(oldKey)
      if (tabs && !live.has(newKey)) live.set(newKey, tabs)
      else if (tabs) for (const l of tabs.values()) if (!l.view.webContents.isDestroyed()) l.view.webContents.close()
      const a = attached.get(oldKey)
      attached.delete(oldKey)
      if (a && !attached.has(newKey)) attached.set(newKey, a)
      saveSoon()
      broadcast(oldKey)
      broadcast(newKey)
    },
  }
}

// ---------------------------------------------------------------------------
// The BROWSER tab's IPC
// ---------------------------------------------------------------------------

/** Call once, after app ready (beside installBrowserPane). */
export function installBrowserInstances(): void {
  storePath = path.join(app.getPath('userData'), 'browser-tabs.json')
  load()
  const control = createBrowserControl()
  const winOf = (e: Electron.IpcMainInvokeEvent): BrowserWindow => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) throw new BrowserError('INVALID', 'No window.')
    return w
  }
  const safe = <A extends unknown[], R>(fn: (e: Electron.IpcMainInvokeEvent, ...a: A) => R | Promise<R>) =>
    async (e: Electron.IpcMainInvokeEvent, ...a: A): Promise<{ ok: true; data: R } | { ok: false; code: string; error: string }> => {
      try {
        return { ok: true, data: await fn(e, ...a) }
      } catch (err) {
        return { ok: false, code: err instanceof BrowserError ? err.code : 'FAILED', error: err instanceof Error ? err.message : String(err) }
      }
    }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')

  ipcMain.handle('browserTabs:state', safe((_e, key: unknown) => state(validKey(key))))
  ipcMain.handle('browserTabs:attach', safe((e, key: unknown, bounds: unknown) => {
    const w = winOf(e)
    attach(w, validKey(key), scaledBounds(w, bounds))
    return state(key as string)
  }))
  ipcMain.handle('browserTabs:bounds', safe((e, key: unknown, bounds: unknown) => {
    const a = attached.get(validKey(key))
    const w = winOf(e)
    if (a && a.win === w) {
      a.bounds = scaledBounds(w, bounds)
      layout(key as string)
    }
    return true
  }))
  ipcMain.handle('browserTabs:detach', safe((e, key: unknown) => { detach(validKey(key), winOf(e)); return true }))
  // The person's own actions: a tab they open has no name until they or AASC give it one.
  ipcMain.handle('browserTabs:open', safe((_e, key: unknown, url: unknown) => {
    const k = validKey(key)
    if (!sessionBrowsable(str(url))) throw new BrowserError('INVALID', 'Only http(s) addresses, and never AASC itself.')
    const r = openTab(instance(k), str(url), { activate: true })
    if ('reason' in r) throw new BrowserError(r.reason === 'limit' ? 'LIMIT' : 'INVALID', r.reason === 'limit' ? `At most ${MAX_TABS} tabs.` : 'Only http(s) addresses.')
    put(r.instance)
    liveTab(k, r.tab.id)
    emitPage(k, r.tab)
    return state(k)
  }))
  ipcMain.handle('browserTabs:switch', safe((_e, key: unknown, tabId: unknown) => { control.switchTo(validKey(key), str(tabId)); return state(key as string) }))
  ipcMain.handle('browserTabs:close', safe((_e, key: unknown, tabId: unknown) => { control.close(validKey(key), str(tabId)); return state(key as string) }))
  ipcMain.handle('browserTabs:navigate', safe(async (_e, key: unknown, tabId: unknown, url: unknown) => {
    const k = validKey(key)
    const { wc } = pageOf(k, str(tabId) || null)
    if (!sessionBrowsable(str(url))) throw new BrowserError('INVALID', 'Only http(s) addresses, and never AASC itself.')
    void wc.loadURL(str(url)).catch(() => undefined)
    return state(k)
  }))
  ipcMain.handle('browserTabs:go', safe((_e, key: unknown, tabId: unknown, where: unknown) => {
    const k = validKey(key)
    const { wc } = pageOf(k, str(tabId) || null)
    const nav = wc.navigationHistory
    if (where === 'back' && nav.canGoBack()) nav.goBack()
    else if (where === 'forward' && nav.canGoForward()) nav.goForward()
    else if (where === 'reload') wc.reload()
    else if (where === 'stop') wc.stop()
    return { back: nav.canGoBack(), forward: nav.canGoForward() }
  }))
  ipcMain.handle('browserTabs:rename', safe((_e, key: unknown, tabId: unknown, name: unknown) => {
    control.rename(validKey(key), str(tabId), typeof name === 'string' ? name : null, 'person')
    return state(key as string)
  }))
  ipcMain.handle('browserTabs:aiNaming', safe((_e, key: unknown, tabId: unknown, on: unknown) => {
    const k = validKey(key)
    const inst = records.get(k)
    findTab(k, str(tabId))
    const next = setAiNaming(inst as BrowserInstanceRecord, str(tabId), on === true)
    put(next)
    const t = next.tabs.find((x) => x.id === str(tabId))
    if (t) emitPage(k, t)
    return state(k)
  }))
  ipcMain.handle('browserTabs:copyUrl', safe((_e, key: unknown, tabId: unknown) => {
    const tab = findTab(validKey(key), str(tabId) || null)
    clipboard.writeText(tab.url)
    return tab.url
  }))

  app.on('browser-window-created', (_e, win) => {
    win.on('closed', () => {
      for (const [key, a] of attached) if (a.win === win) attached.delete(key)
    })
  })
  app.on('before-quit', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
      try { fs.writeFileSync(storePath, serializeStore(records), { mode: 0o600 }) } catch { /* nothing more to do */ }
    }
  })
  exported = control
}

let exported: ReturnType<typeof createBrowserControl> | null = null

/** The control installBrowserInstances made, for startServer (main.ts). */
export function browserControlForServer(): ReturnType<typeof createBrowserControl> | null {
  return exported
}
