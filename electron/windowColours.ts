/**
 * windowColours.ts — what the desktop app paints before a page exists: a new window's background and the start-up
 * screen. The page reports its theme's colours (`window:colours`); they are kept in <userData>/window-colours.json so
 * the next launch opens in them. Without a file: Windows XP, the default theme (settingsStore `themeName`).
 *
 * The values reach BrowserWindow and a file:// page, so only plain CSS colours are taken.
 */
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'fs'
import path from 'path'
import { DEFAULT_WINDOW_COLOURS, parseWindowColours, type WindowColours } from './windowColourRules.js'

let current: WindowColours | null = null

const file = () => path.join(app.getPath('userData'), 'window-colours.json')

export function windowColours(): WindowColours {
  if (current) return current
  try {
    current = parseWindowColours(JSON.parse(readFileSync(file(), 'utf8')))
  } catch {
    // No file yet, or an unreadable one: the default theme's.
  }
  current ??= DEFAULT_WINDOW_COLOURS
  return current
}

/** Takes the colours from one of this app's own windows (`isOwnPage`), repaints the open ones and keeps them. */
export function registerWindowColours(isOwnPage: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle('window:colours', (event, value: unknown) => {
    const next = isOwnPage(event) ? parseWindowColours(value) : null
    if (!next) return { ok: false }
    const known = windowColours()
    if (next.background === known.background && next.text === known.text && next.accent === known.accent) return { ok: true }
    current = next
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.setBackgroundColor(next.background)
    try {
      const temp = `${file()}.tmp`
      writeFileSync(temp, JSON.stringify(next))
      renameSync(temp, file())
    } catch {
      // The next launch opens in the last colours that could be saved.
    }
    return { ok: true }
  })
}
