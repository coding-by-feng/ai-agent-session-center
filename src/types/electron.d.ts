// src/types/electron.d.ts
import type { TransferProgress, TransferStartArgs, TransferStartResult } from './projectTransfer.js'
// Shared IPC contract between Electron main process and React renderer.
// Both electron-main (IPC handlers) and frontend (wizard UI) implement against this.

export interface DepCheckResult {
  ok: boolean
  version?: string
  hint?: string
}

export interface SetupConfig {
  port: number
  enabledClis: ('claude' | 'codex')[]
  hookDensity: 'high' | 'medium' | 'low'
  debug: boolean
  sessionHistoryHours: number
  /** Keep this computer awake (Nov 27 2026): asked at setup, saved as server-config.json `keepAwake`. */
  keepAwake?: 'off' | 'busy' | 'always'
  passwordHash?: string
  /**
   * Plaintext, write-only, and never persisted: `setup:save-config` hashes it
   * in the main process (scrypt is Node-crypto-only, so the renderer cannot
   * produce a hash `verifyPassword` would accept) and stores the result as
   * `passwordHash`. Present on the payload sent TO the IPC, never on the
   * config read back out.
   */
  password?: string
}

export interface InstallResult {
  ok: boolean
  error?: string
}

/** Mirrors `UpdateState` in electron/autoUpdateRules.ts. */
export interface AppUpdateState {
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'error'
  version?: string
  percent?: number
  error?: string
  autoCheck: boolean
}

export interface AppUpdatesAPI {
  getState(): Promise<AppUpdateState>
  /** Check now and show the result in a dialog (like the app menu's Check for Updates…). */
  check(): Promise<void>
  /** Ask to restart and install a downloaded update; Later leaves it for the next quit. */
  install(): Promise<void>
  onState(cb: (state: AppUpdateState) => void): () => void
}

export interface ElectronAPI {
  platform: 'darwin' | 'win32'

  // Setup wizard IPC
  isSetup():          Promise<boolean>
  checkDeps():        Promise<Record<string, DepCheckResult>>
  saveConfig(cfg: SetupConfig): Promise<{ ok: boolean }>
  installHooks(cfg: Pick<SetupConfig, 'hookDensity' | 'enabledClis'>): Promise<InstallResult>
  completeSetup():    Promise<{ ok: boolean; port: number }>
  onInstallLog(cb: (line: string) => void): () => void

  // Dashboard IPC
  getPort():          Promise<number>
  openInBrowser():    void
  rerunSetup():       void

  // Lifecycle IPC
  onBeforeClose(cb: () => Promise<void>): () => void
  closeReady():       void
  quitApp():          void

  // Pop a floating terminal out into its own native window (draggable to another
  // monitor). Optional — only present under Electron.
  openTerminalWindow?(opts: { terminalId: string; originSessionId?: string; label?: string }): Promise<{ ok: boolean }>
  // Open the PROJECT tab in its own native window (draggable to another monitor)
  // on the standalone /project-browser route. Electron-only; de-duped by path.
  openProjectWindow?(opts: { path: string; file?: string; label?: string }): Promise<{ ok: boolean }>
  /** Fires (in the main window) when a popped-out terminal window is closed, so
   *  the in-app float can re-dock. Returns an unsubscribe fn. */
  onPopoutClosed?(cb: (terminalId: string) => void): () => void

  /** Pop one session's QUEUE panel out into its own native window, draggable to
   *  another monitor, on the standalone `?popout=queue` view. The docked panel is
   *  left alone (both stay live). De-duped by sessionId. Electron-only. */
  openQueueWindow?(opts: { sessionId: string; label?: string }): Promise<{ ok: boolean }>

  /** Pop a whole session (all DetailTabs — Project/Terminal/Commands/Conversation/
   *  AI Popups/Notes/Queue) out into its own native window, draggable to another
   *  monitor. De-duped by sessionId. Electron-only. */
  openSessionWindow?(opts: { sessionId: string; label?: string }): Promise<{ ok: boolean }>
  /** Called FROM a popped-out session window: focuses the main window, tells it
   *  to return to the session list (deselects the session), then closes the
   *  calling popout. Electron-only. */
  returnToMain?(): Promise<{ ok: boolean }>
  /** Fires (in the main window) when a popped-out session's `returnToMain` runs,
   *  so the main window can deselect back to the session list. Returns an
   *  unsubscribe fn. Electron-only. */
  onReturnToList?(cb: () => void): () => void

  /** Show a system notification for one session (Nov 8 2026: a "proceed" owed). Clicking it brings the
   *  main window forward and fires `onOpenSession` there. Main window only; Electron-only. */
  notify?(notice: { sessionId: string; title: string; body: string }): Promise<{ ok: boolean }>
  /** Fires (in the main window) when one of its notifications is clicked. Returns an unsubscribe fn. */
  onOpenSession?(cb: (sessionId: string) => void): () => void

  /** Open the native OS folder picker and resolve to the chosen absolute
   *  directory path, or null if the user cancelled. Electron-only — the browser
   *  sandbox can't return an absolute path, so this is undefined there. */
  selectDirectory?(opts?: { defaultPath?: string }): Promise<string | null>

  /** Tells the app the theme's colours, painted before a page loads. Hex only. Missing on an older preload. */
  setWindowColours?(colours: { background: string; text: string; accent: string }): void

  /**
   * This Mac's own sound (Dec 29 2026): is it muted or at zero, and turn it on. Null where it can't be told (Windows,
   * Linux, an output with no volume of its own). Absent from an older preload and in the Client editions.
   */
  sound?: { isOff(): Promise<boolean | null>; turnOn(): Promise<boolean | null> }
  /** Remote computers: other AASC desktops this app is paired with (Oct 28 2026). Electron-only. */
  remotes?: RemoteComputersAPI

  /** Mac auto-update (electron/autoUpdate.ts). Present in every desktop window; only a packaged Mac app
   *  ever leaves `idle`. */
  updates?: AppUpdatesAPI
  /** A Client's home page only: the app brought this window back on screen. Returns how to stop listening. */
  onHomeShown?: (listener: () => void) => () => void
}

/** One paired remote AASC, as the local UI sees it. Never its device token. */
export interface RemoteComputer {
  id: string
  /** The remote's name from its pairing link (its hostname). */
  name: string
  /** Private home-network address from the link, or null. */
  lan: string | null
  /** Tailscale address: from the link, or later from the remote's signed /paths answer. */
  tailnet: string | null
  /** A public IPv4 from the link's `pub=` (Oct 28 2026), reached over plain HTTP; absent when none. */
  publicAddress?: string
  httpsOrigin?: string
  port: number
  /**
   * The remote's TLS certificate pin (SHA-256 of its DER, 64 lowercase hex; Dec 24 2026). With it the home-network and
   * public addresses are reached over HTTPS by this pin; without it they are not used at all. Not a secret.
   */
  tlsFingerprint?: string
  /** pending: waiting for Allow on the remote; active: allowed; revoked: the remote removed it. */
  status: 'pending' | 'active' | 'revoked'
  /** While pending: the 6-digit code the remote shows beside its Allow button. */
  confirmCode: string | null
  addedAt: number
  /** Last time a sign-in succeeded (ms), or null. */
  lastSeenAt: number | null
  /**
   * How the pairing was made (plan 18): by a pairing link, or through the AASC Cloud account. The main process always
   * sets it; a record from before plan 18 reads as `link`.
   */
  origin?: 'link' | 'account' | 'team'
  /** With `origin: 'account'` or `'team'`: the machine's device id on its account (`AccountMachine.deviceId`). */
  backendDeviceId?: string
  /**
   * With `origin: 'team'` (Dec 19 2026, plan Part E): the team this computer reaches that machine through. Such a
   * device reaches only Peer Control's session routes there: its sessions are listed and acted on, never opened.
   */
  teamId?: string
}

/** A remote's live state from `check`. */
export interface RemoteComputerCheck {
  /** online: signed in; pending: reachable, not allowed yet; revoked; offline: no address answered. */
  state: 'online' | 'pending' | 'revoked' | 'offline'
  /** The address that answered: 'lan', 'tailnet' or 'public' (unencrypted, over the Internet). */
  via: 'lan' | 'tailnet' | 'public' | 'https' | null
  /** Sessions the remote shares (GET /api/sessions), when online. */
  sharedSessions: number | null
  /**
   * How many of those sessions wait on the person (status `approval` or `input`), from the same list. Null whenever
   * `sharedSessions` is null; 0 is a real answer. The main process always sets it.
   */
  needsYou?: number | null
  /**
   * The shared sessions the session strip lists (Nov 29 2026), from the same read as the counts: not ended, not an AI
   * popup's, newest first, at most 50. Null whenever `sharedSessions` is null; absent from an older main process.
   */
  sessions?: RemoteSessionSummary[] | null
  /** A short reason when offline or refused. */
  message: string | null
  /**
   * Only an unencrypted connection was left (Dec 24 2026): the remote's addresses need a TLS pin this computer doesn't
   * hold and it has no Tailscale address, or it refused plain HTTP. Set with `state: 'offline'`; the row says
   * "Pair again to connect securely" (`message`).
   */
  pairAgain?: true
  /**
   * The machine did not prove itself: Connect enrolls again. Set only for an active record made through the account
   * when something answered at an address and no proof verified ("What answered at <name>’s address doesn’t recognise this computer.").
   * Never for a record waiting for Allow, one paired by link, plain offline (nothing answered) or online / revoked.
   */
  unproved?: true
  /**
   * Set by the window's own code when the check itself was refused or failed (`ok: false`): too many attempts, no
   * password there, a fault. With `state: 'offline'`, and it never means that nothing answered.
   */
  refused?: true
}

/** What the session strip draws of another computer's shared session: never a path, a prompt or a command. */
export interface RemoteSessionSummary {
  id: string
  /** The session's display title (title, else project name, else "Untitled session"), at most 120 characters. */
  title: string
  /** The remote's status word, or `unknown`. */
  status: string
  /** `claude`, `codex`, `opencode`, `antigravity`, or null. */
  agent: string | null
  lastActivityAt: number | null
}

export type RemoteResult<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * One computer on this computer's AASC Cloud account (plan 18, "one account, all devices"), as the account's directory
 * lists it. Never a ticket, a key or a token.
 */
export interface AccountMachine {
  /** The machine's device id on the account. `RemoteComputer.backendDeviceId` names the same machine. */
  deviceId: string
  name: string
  /** `macos`, `windows`, `linux`, or a word a later backend adds; null when it never said. */
  platform: string | null
  /** `full`, `lite`, `server`, `client`, or a word a later backend adds; null when it never said. */
  edition: string | null
  appVersion: string | null
  /** When the machine last used its account connection (ms), or null. */
  lastUsedAt: number | null
  /** This computer itself. */
  current: boolean
  /** It can take a connection through the account. False: it signed in before plan 18, and must sign in again there. */
  connectable: boolean
  /** `self`: one of the account's own computers. `other`: anything a later release lists (computers shared by a group). */
  relation: 'self' | 'other'
  /**
   * Where it says it can be reached; null when it shows none, or lists an address that is not of its kind. Hints
   * only: nothing is trusted at an address until the machine proves itself there.
   */
  addresses: { lan: string | null; tailnet: string | null; publicAddress: string | null; port: number; tlsFingerprint?: string | null } | null
  /**
   * This computer's record for that machine, made through the account; null until `accountConnect` succeeds. Its
   * addresses follow `addresses` above: every read of the directory replaces them.
   */
  record: RemoteComputer | null
}

/** What `accountMachines` learned. Every state but `ok` is something to show, not a failure. */
export interface AccountDirectory {
  /**
   * ok · signed-out: this computer is in no AASC Cloud account · needs-sign-in: it signed in before plan 18 and must
   * sign in again to list its computers · unsupported: AASC Cloud answered, but its backend has no machines service
   * yet · unreachable: AASC Cloud (or this computer's own server) gave no usable answer.
   */
  state: 'ok' | 'signed-out' | 'needs-sign-in' | 'unsupported' | 'unreachable'
  /** Empty unless `ok`. */
  machines: AccountMachine[]
}

export type XClaudeView =
  | {state:'out';warning?:string}
  | {state:'pending';code:string}
  | {state:'ready';workspaces:{id:string;name:string}[]}
  | {state:'opened'}
export interface RemoteComputersAPI {
  xclaude?: (action:'status'|'login'|'connect'|'logout',order?:string)=>Promise<RemoteResult<XClaudeView>>
  list(): Promise<RemoteComputer[]>
  /**
   * The key this window sends to its own server's /api/computers (plan Part A, Dec 19 2026); null to any other page.
   * Absent from an older preload.
   */
  windowKey?(): Promise<string | null>
  /** Pair from the link the remote's devices panel shows (https://aasc.work/pair#…); `label` is this computer's name there. */
  add(link: string): Promise<RemoteResult<RemoteComputer>>
  /** Sign in (or ask while pending) and report; updates status, tailnet and lastSeenAt. With its window open and signed in, asks with that window's session and updates nothing. */
  check(id: string): Promise<RemoteResult<RemoteComputerCheck>>
  /**
   * Sign in and open the remote's own UI in its own window; with `sessionId` (a session strip card, Nov 29 2026) a new
   * window starts at that session. A window already open is only focused, never reloaded.
   */
  open(id: string, sessionId?: string): Promise<RemoteResult<null>>
  /** Unpair on the remote when it answers, then forget it here either way. */
  remove(id: string): Promise<RemoteResult<{ unpairedRemotely: boolean }>>
  rename(id: string, name: string): Promise<RemoteResult<RemoteComputer>>
  /**
   * The computers on this computer's AASC Cloud account (plan 18), each with this computer's record for it. Asked of
   * this computer's own server. Absent in the Client editions, which have no server and no account connection.
   */
  accountMachines?(): Promise<RemoteResult<AccountDirectory>>
  /**
   * Connect to one of them without a pairing link: a ticket from the account, redeemed by that machine at an address
   * this computer dials itself. The record it answers is `pending` (the machine's owner presses Allow: `confirmCode`
   * is the code shown there) or `active`. Then `check` / `open` / `remove` / `rename` work on `record.id` as for a
   * computer paired by link, with two differences for such a record, which asks the machine to prove itself before
   * every sign-in:
   *   · while it waits for Allow, `check` answers `pending` with `via: null`;
   *   · once the machine's owner removes this computer there, `check` answers `offline` and `unproved` with "What answered
   *     at <name>’s address doesn’t recognise this computer." (it cannot tell that from a box in the machine's place, and sends no sign-in to find out).
   * With a pending or active record already here for that machine nothing is enrolled: the record is checked, and
   * answered as it stands (or, when nothing answers at any address or the machine refuses, the reason comes back as
   * the error and the record is left alone). One case enrolls again, into the same row: an active record for which
   * something answers and nothing proves itself, which is what a removal on the machine looks like.
   * Absent in the Client editions.
   */
  accountConnect?(machineId: string): Promise<RemoteResult<RemoteComputer>>
  /**
   * Plan Part E (Dec 19 2026): connect to a computer another member shared with a team this account is in. The record
   * (`origin: 'team'`) reaches only that computer's Peer Control session routes, as far as its owner's grants allow.
   * Absent in the Client editions.
   */
  teamConnect?(teamId: string, machineId: string): Promise<RemoteResult<RemoteComputer>>
  /**
   * Copy or Move a project to this paired computer (Nov 27 2026, docs/plans/project-transfer.md). The plan comes
   * from this computer's own server (`POST /api/project-transfer/plan`); main signs in to the computer, waits for its
   * owner's Allow the first time, sends the files, and asks it to commit. Refused unless the computer answers over
   * Tailscale or HTTPS. Resolves when the transfer ends; progress arrives through `onProjectTransferProgress`.
   * A failure carries the transfer id, so `transferId` in a second call resumes it. Absent in the Client editions.
   */
  projectTransferStart?(args: TransferStartArgs): Promise<TransferStartResult>
  /** Stop a running transfer; `discard` also asks the computer to delete what it staged. */
  projectTransferCancel?(transferId: string, discard: boolean): Promise<RemoteResult<null>>
  /** Progress of every running transfer. Returns how to stop listening. */
  onProjectTransferProgress?(listener: (progress: TransferProgress) => void): () => void
  /**
   * Another computer's shared session in this window (Dec 3 2026), over one socket per computer that main holds
   * (electron/remote/remoteRelay.ts). Absent in the Client editions.
   */
  relay?: RemoteRelayAPI
}

export interface RemoteRelayAPI {
  /** Show that computer: connect, or join the connection. Its state and sessions follow as events. */
  open(id: string): Promise<boolean>
  /** Stop showing it; the socket closes a minute after the last one. */
  close(id: string): Promise<boolean>
  /** One terminal message (subscribe, disconnect, input, resize); anything else is dropped in main. */
  send(id: string, data: string): void
  /**
   * That computer's skills and commands for one of its shared sessions (the terminal `/` list, Dec 14 2026), or null
   * when it can't say (offline, not shared, an agent without a list). Optional: an older preload has no such call.
   */
  commands?(id: string, sessionId: string, cli: 'claude' | 'codex'): Promise<RemoteCommandCatalog | null>
  onEvent(listener: (event: RemoteRelayEvent) => void): () => void
}

/** Another computer's `/` list, checked in main: never a file path. */
export interface RemoteCommandCatalog {
  entries: Array<{
    name: string
    description: string
    cli: 'claude' | 'codex'
    kind: 'command' | 'skill'
    source: 'project' | 'global' | 'plugin' | 'builtin'
    pluginName?: string
  }>
  usage: Record<string, number>
}

export type RemoteRelayState = 'connecting' | 'open' | 'offline' | 'pending' | 'revoked' | 'error'

/** Another computer's shared session as the in-window panel shows it: never a path, prompt or command. */
export interface RemoteRelaySession {
  sessionId: string
  title: string
  projectName: string
  status: string
  terminalId: string | null
  /** `claude`, `codex`, … as that computer reports it, or null. */
  cliSource: string | null
  lastActivityAt: number | null
}

export type RemoteRelayEvent =
  | { id: string; kind: 'state'; state: RemoteRelayState; message: string | null }
  | { id: string; kind: 'sessions'; sessions: RemoteRelaySession[] }
  | { id: string; kind: 'session'; session: RemoteRelaySession }
  | { id: string; kind: 'removed'; sessionId: string }
  /** One terminal frame (or a control_denied), as JSON: what a WebSocket message event would carry. */
  | { id: string; kind: 'frame'; data: string }

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}
