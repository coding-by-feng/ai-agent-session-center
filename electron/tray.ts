import { Tray, Menu, app, BrowserWindow, nativeImage, shell, autoUpdater } from 'electron'
import { getCrashLogPath } from './crashLogger.js'
import { MENU_BAR_ICON, TRAY_ICON } from './trayIcon.js'

function trayImage(): Electron.NativeImage {
  const mac = process.platform === 'darwin'
  const icon = mac ? MENU_BAR_ICON : TRAY_ICON
  const image = nativeImage.createFromDataURL(icon.x1)
  image.addRepresentation({ scaleFactor: 2, dataURL: icon.x2 })
  if (mac) image.setTemplateImage(true)
  return image
}

export function setupTray(win: BrowserWindow, appName: string) {
  const tray = new Tray(trayImage())

  // Track whether a real quit is in progress (Cmd+Q, tray Quit, etc.)
  let isQuitting = false
  app.on('before-quit', () => { isQuitting = true })
  // "Restart to Install" closes every window BEFORE before-quit fires; a window that only hid would
  // stall the install. Squirrel.Mac exists only on the Mac.
  if (process.platform === 'darwin') autoUpdater.on('before-quit-for-update', () => { isQuitting = true })

  const rebuild = () => {
    tray.setContextMenu(Menu.buildFromTemplate([
      {
        label: appName,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: win.isVisible() ? 'Hide Window' : 'Show Window',
        click: () => {
          if (win.isVisible()) {
            win.hide()
          } else {
            win.show()
          }
          rebuild()
        },
      },
      {
        label: 'Open in Browser',
        click: () => {
          const port = process.env.SERVER_PORT ?? '3333'
          shell.openExternal(`http://localhost:${port}`)
        },
      },
      {
        label: 'Open Logs Folder',
        click: () => shell.showItemInFolder(getCrashLogPath()),
      },
      { type: 'separator' },
      {
        label: 'Re-run Setup Wizard',
        click: () => win.webContents.send('app:trigger-rerun-setup'),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]))
  }

  rebuild()
  tray.setToolTip(appName)
  tray.on('double-click', () => {
    win.show()
    rebuild()
  })

  // Minimize to tray instead of closing — but allow real quit (Cmd+Q, tray Quit) to proceed
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      win.hide()
      rebuild()
    }
  })
}
