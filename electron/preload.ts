import { contextBridge, ipcRenderer } from 'electron'
import type { ElectronAPI } from '../src/types/electron.js'

const api: ElectronAPI = {
  platform: process.platform as 'darwin' | 'win32',

  // Setup wizard IPC
  isSetup:       ()    => ipcRenderer.invoke('setup:is-complete'),
  checkDeps:     ()    => ipcRenderer.invoke('setup:check-deps'),
  saveConfig:    (cfg) => ipcRenderer.invoke('setup:save-config', cfg),
  installHooks:  (cfg) => ipcRenderer.invoke('setup:install-hooks', cfg),
  completeSetup: ()    => ipcRenderer.invoke('setup:complete'),
  onInstallLog:  (cb)  => {
    const handler = (_: unknown, line: string) => cb(line)
    ipcRenderer.on('setup:install-log', handler)
    return () => { ipcRenderer.removeListener('setup:install-log', handler) }
  },

  // Dashboard IPC
  getPort:       ()    => ipcRenderer.invoke('app:get-port'),
  openInBrowser: ()    => { ipcRenderer.invoke('app:open-browser') },
  rerunSetup:    ()    => { ipcRenderer.invoke('app:rerun-setup') },

  // Native OS folder picker (used by the session-creation modals)
  selectDirectory: (opts) => ipcRenderer.invoke('dialog:select-directory', opts),

  // What a new window and the start-up screen paint before their page (windowColours.ts)
  setWindowColours: (colours) => { void ipcRenderer.invoke('window:colours', colours) },

  // Lifecycle IPC
  onBeforeClose: (cb) => {
    const handler = async () => {
      await cb()
      ipcRenderer.send('app:close-ready')
    }
    ipcRenderer.on('app:before-close', handler)
    return () => { ipcRenderer.removeListener('app:before-close', handler) }
  },
  closeReady: () => { ipcRenderer.send('app:close-ready') },
  quitApp:    () => { ipcRenderer.invoke('app:quit') },

  // ── Pop-out floating terminal window ──
  openTerminalWindow: (opts) => ipcRenderer.invoke('window:open-terminal', opts),

  // ── Open the PROJECT tab in its own native window (drag to another monitor) ──
  openProjectWindow: (opts) => ipcRenderer.invoke('window:open-project', opts),

  onPopoutClosed: (cb) => {
    const handler = (_: unknown, terminalId: string) => cb(terminalId)
    ipcRenderer.on('popout:closed', handler)
    return () => { ipcRenderer.removeListener('popout:closed', handler) }
  },

  // ── Pop one session's QUEUE panel out into its own native window ──
  openQueueWindow: (opts) => ipcRenderer.invoke('window:open-queue', opts),

  // ── Pop a whole session out into its own native window ──
  openSessionWindow: (opts) => ipcRenderer.invoke('window:open-session', opts),
  returnToMain: () => ipcRenderer.invoke('window:return-to-main'),
  onReturnToList: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('popout:return-to-list', handler)
    return () => { ipcRenderer.removeListener('popout:return-to-list', handler) }
  },

  // ── Mac auto-update (packaged app only; always idle elsewhere) ──
  updates: {
    getState: ()   => ipcRenderer.invoke('update:get-state'),
    check:    ()   => ipcRenderer.invoke('update:check'),
    install:  ()   => ipcRenderer.invoke('update:install'),
    onState:  (cb) => {
      const handler = (_: unknown, state: Parameters<typeof cb>[0]) => cb(state)
      ipcRenderer.on('update:state', handler)
      return () => { ipcRenderer.removeListener('update:state', handler) }
    },
  },

  // ── System notifications (a session owes a "proceed" reply) ──
  notify: (notice) => ipcRenderer.invoke('app:notify', notice),
  onOpenSession: (cb) => {
    const handler = (_: unknown, sessionId: string) => cb(sessionId)
    ipcRenderer.on('app:open-session', handler)
    return () => { ipcRenderer.removeListener('app:open-session', handler) }
  },

  // ── This Mac's sound: muted or at zero while a call is on? ──
  sound: {
    isOff:  () => ipcRenderer.invoke('sound:is-off'),
    turnOn: () => ipcRenderer.invoke('sound:turn-on'),
  },

  // ── Remote computers: other AASC desktops paired like a phone ──
  remotes: {
    xclaude: (action: string, order?: string) => ipcRenderer.invoke('remote:xclaude',action,order),
    list:   ()         => ipcRenderer.invoke('remote:list'),
    windowKey: ()      => ipcRenderer.invoke('remote:windowKey'),
    add:    (link)     => ipcRenderer.invoke('remote:add', link),
    check:  (id)       => ipcRenderer.invoke('remote:check', id),
    open:   (id, sessionId) => ipcRenderer.invoke('remote:open', id, sessionId),
    remove: (id)       => ipcRenderer.invoke('remote:remove', id),
    rename: (id, name) => ipcRenderer.invoke('remote:rename', id, name),
    // Plan 18: the computers on this computer's AASC Cloud account, and connecting to one without a link.
    accountMachines: ()          => ipcRenderer.invoke('remote:accountMachines'),
    accountConnect:  (machineId) => ipcRenderer.invoke('remote:accountConnect', machineId),
    teamConnect:     (teamId, machineId) => ipcRenderer.invoke('remote:teamConnect', teamId, machineId),
    // Copy / Move a project to a paired computer (docs/plans/project-transfer.md).
    projectTransferStart:  (args) => ipcRenderer.invoke('remote:projectTransferStart', args),
    projectTransferCancel: (transferId, discard) => ipcRenderer.invoke('remote:projectTransferCancel', transferId, discard),
    onProjectTransferProgress: (listener) => {
      const handler = (_: unknown, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('remote:projectTransferProgress', handler)
      return () => { ipcRenderer.removeListener('remote:projectTransferProgress', handler) }
    },
    // Another computer's shared session in this window (Dec 3 2026): one socket per computer, held by main.
    relay: {
      open:  (id) => ipcRenderer.invoke('remote:relayOpen', id),
      close: (id) => ipcRenderer.invoke('remote:relayClose', id),
      send:  (id, data) => ipcRenderer.send('remote:relaySend', id, data),
      commands: (id, sessionId, cli) => ipcRenderer.invoke('remote:relayCommands', id, sessionId, cli),
      onEvent: (listener) => {
        const handler = (_: unknown, event: Parameters<typeof listener>[0]) => listener(event)
        ipcRenderer.on('remote:relayEvent', handler)
        return () => { ipcRenderer.removeListener('remote:relayEvent', handler) }
      },
    },
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
