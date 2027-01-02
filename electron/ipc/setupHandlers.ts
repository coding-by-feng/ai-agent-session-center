import { ipcMain, app, BrowserWindow } from 'electron'
import { execSync } from 'child_process'
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'fs'
import { randomBytes, scryptSync } from 'crypto'
import path, { join } from 'path'

/**
 * MIRROR of `hashPassword` in server/authManager.ts — kept byte-identical in
 * behaviour, not imported, because `tsconfig.electron.json` cannot reach
 * `server/` (the same constraint as ptyRing.ts and internalUrl.ts).
 *
 * The format is load-bearing: `verifyPassword` splits on ':' and re-derives
 * with the same keylen, so a hash produced here with a different keylen or
 * encoding is silently *unverifiable* — the user would set a password during
 * setup and then be unable to log in with it, with nothing logged anywhere.
 * `test/setupPasswordHash.test.ts` pins these two constants against
 * authManager's and fails on drift.
 *
 * Hashing happens HERE rather than in the renderer because scrypt is Node
 * crypto only — the Web Crypto API the renderer has offers PBKDF2, not
 * scrypt, so a renderer-side hash could not match verifyPassword at all.
 */
const SCRYPT_KEYLEN = 64

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex')
  return `${salt}:${hash}`
}

const SETUP_FLAG  = join(app.getPath('userData'), 'setup.json')
// __dirname resolves to dist/electron/ipc/ after CJS compilation
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..')
// Config is written to userData (writable) — not PROJECT_ROOT which is inside the read-only asar
const CONFIG_PATH  = join(app.getPath('userData'), 'server-config.json')
// In packaged app, hooks/ is in extraResources (outside asar). In dev, it's in PROJECT_ROOT.
const getHooksRoot = () => app.isPackaged ? process.resourcesPath : PROJECT_ROOT

// Validation constants — never accept these from renderer input
const VALID_DENSITIES = ['high', 'medium', 'low'] as const
const VALID_CLIS = ['claude', 'codex'] as const
/** Agents the setup screen doesn't ask about: a second setup leaves them as they are. */
const UNASKED_CLIS = ['opencode', 'antigravity']
const MIN_PORT = 1
const MAX_PORT = 65535

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT
}

function isValidDensity(density: unknown): density is typeof VALID_DENSITIES[number] {
  return typeof density === 'string' && (VALID_DENSITIES as readonly string[]).includes(density)
}

function isValidCli(cli: unknown): cli is typeof VALID_CLIS[number] {
  return typeof cli === 'string' && (VALID_CLIS as readonly string[]).includes(cli)
}

/** What this computer saved before, or nothing at a first setup. */
function savedConfig(): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    return typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** The agents chosen on the screen, plus the saved ones it doesn't ask about. */
function withUnasked(chosen: readonly string[], saved: Record<string, unknown>): string[] {
  const on = Array.isArray(saved.enabledClis) ? saved.enabledClis : []
  return [...new Set([...chosen, ...UNASKED_CLIS.filter((cli) => on.includes(cli))])]
}

export function registerSetupHandlers() {

  ipcMain.handle('setup:is-complete', () => existsSync(SETUP_FLAG))

  // ── Dep check ──────────────────────────────────────────────────────────
  ipcMain.handle('setup:check-deps', () => {
    const isWin = process.platform === 'win32'
    const results: Record<string, { ok: boolean; version?: string; hint?: string }> = {}

    if (!isWin) {
      // jq (optional but recommended)
      try {
        const v = execSync('jq --version', { encoding: 'utf8', timeout: 3000 }).trim()
        results.jq = { ok: true, version: v }
      } catch {
        results.jq = {
          ok: false,
          hint: 'Install with: brew install jq   (optional — improves session detection)',
        }
      }
      // curl (required for HTTP fallback)
      try {
        execSync('which curl', { encoding: 'utf8', timeout: 3000 })
        results.curl = { ok: true }
      } catch {
        results.curl = { ok: false, hint: 'curl not found — hooks cannot reach dashboard' }
      }
    } else {
      // PowerShell execution policy
      try {
        const policy = execSync(
          'powershell -NoProfile -Command "Get-ExecutionPolicy"',
          { encoding: 'utf8', timeout: 5000 }
        ).trim()
        const allowed = ['RemoteSigned', 'Unrestricted', 'Bypass']
        results.powershell = {
          ok: allowed.includes(policy),
          version: policy,
          hint: allowed.includes(policy)
            ? undefined
            : 'Run as Admin: Set-ExecutionPolicy RemoteSigned -Scope CurrentUser',
        }
      } catch {
        results.powershell = { ok: false, hint: 'Cannot detect PowerShell execution policy' }
      }
    }

    return results
  })

  // ── Save server config ─────────────────────────────────────────────────
  ipcMain.handle('setup:save-config', (_, cfg: unknown) => {
    // Validate the config object
    if (typeof cfg !== 'object' || cfg === null) {
      return { ok: false, error: 'Invalid config' }
    }

    const c = cfg as Record<string, unknown>

    if (!isValidPort(c.port)) {
      return { ok: false, error: 'Invalid port' }
    }
    if (!isValidDensity(c.hookDensity)) {
      return { ok: false, error: 'Invalid hook density' }
    }
    if (!Array.isArray(c.enabledClis) || !c.enabledClis.every(isValidCli)) {
      return { ok: false, error: 'Invalid CLI list' }
    }

    const saved = savedConfig()
    const config = {
      // Keys this screen doesn't ask about (phone pairing, central sessions, …) are kept.
      ...saved,
      port: c.port,
      enabledClis: withUnasked(c.enabledClis, saved),
      hookDensity: c.hookDensity,
      debug: c.debug === true,
      sessionHistoryHours: typeof c.sessionHistoryHours === 'number'
        && Number.isFinite(c.sessionHistoryHours)
        // 0 = "Keep all" (setup's retention choice).
        && c.sessionHistoryHours >= 0
        && c.sessionHistoryHours <= 8760
        ? c.sessionHistoryHours : 24,
      // Keep this computer awake (Nov 27 2026): one of three, else left out (off).
      ...(c.keepAwake === 'off' || c.keepAwake === 'busy' || c.keepAwake === 'always' ? { keepAwake: c.keepAwake } : {}),
      // A plaintext `password` (setup wizard) is hashed here; a pre-computed
      // `passwordHash` is still accepted so any other caller keeps working.
      // Plaintext never leaves this process — it crosses only the local IPC
      // bridge, is hashed immediately, and is never part of `config`.
      ...(typeof c.password === 'string' && c.password.length > 0
        ? { passwordHash: hashPassword(c.password) }
        : typeof c.passwordHash === 'string' && c.passwordHash.length <= 256
          ? { passwordHash: c.passwordHash }
          : {}),
    }

    const dataDir = app.getPath('userData')
    if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })
    // Atomic write: write to temp file then rename to prevent corruption
    const tmpPath = CONFIG_PATH + '.tmp.' + randomBytes(4).toString('hex')
    try {
      writeFileSync(tmpPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmpPath, CONFIG_PATH)
    } catch (err) {
      try { unlinkSync(tmpPath) } catch { /* best effort cleanup */ }
      throw err
    }
    return { ok: true }
  })

  // ── Install hooks (streams progress lines back to renderer) ────────────
  ipcMain.handle('setup:install-hooks', async (event, cfg: unknown) => {
    if (typeof cfg !== 'object' || cfg === null) {
      return { ok: false, error: 'Invalid config' }
    }

    const c = cfg as Record<string, unknown>

    // Validate density
    const density = isValidDensity(c.hookDensity) ? c.hookDensity : 'medium'

    // Validate enabledClis
    const enabledClis = withUnasked(Array.isArray(c.enabledClis) ? c.enabledClis.filter(isValidCli) : ['claude'], savedConfig())

    const win = BrowserWindow.fromWebContents(event.sender)
    const send = (line: string) => win?.webContents.send('setup:install-log', line)

    try {
      const hooksRoot = getHooksRoot()
      // Use the .cjs version — require() can load it directly from extraResources.
      const apiPath = join(hooksRoot, 'hooks', 'install-hooks-api.cjs')
      const { installHooks } = require(apiPath) as { installHooks: (...a: unknown[]) => Promise<unknown> }
      await installHooks({
        density,
        enabledClis,
        projectRoot: hooksRoot,
        onLog: send,
      })
      send('DONE')
      return { ok: true }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(message)
    }
  })

  // ── Mark setup complete + restart as dashboard ─────────────────────────
  ipcMain.handle('setup:complete', async (event) => {
    const userData = app.getPath('userData')
    if (!existsSync(userData)) mkdirSync(userData, { recursive: true })
    writeFileSync(SETUP_FLAG, JSON.stringify({ completedAt: new Date().toISOString() }))

    // The running dashboard server served this wizard; a reload lets App.tsx re-read the flag.
    const port = Number(new URL(event.sender.getURL()).port)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win) {
      win.setResizable(true)
      win.setSize(1400, 900)
      win.center()
      win.webContents.reload()
    }

    return { ok: true, port }
  })
}
