// soundHandlers.ts — is this Mac's sound off (Dec 29 2026)? A voice call kept writing captions while the AirPods were
// muted in macOS, and nothing said why it was silent. `sound:is-off` reads the default output's own mute and volume;
// `sound:turn-on` undoes them, only when the person presses the call panel's button. Neither takes anything from the
// page. Null (nothing to say) on other systems, on an output without a volume of its own, and when the read fails.
import { ipcMain } from 'electron'
import { execFile } from 'child_process'

const TIMEOUT_MS = 3_000
/** What a volume of zero is raised to. */
export const TURN_ON_VOLUME = 30

function appleScript(script: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', script], { timeout: TIMEOUT_MS }, (err, stdout) => resolve(err ? null : stdout))
  })
}

/** From `get volume settings`: "output volume:40, input volume:8, alert volume:100, output muted:true". */
export function parseSoundOff(settings: string): boolean | null {
  const volume = /output volume:(\d+)/.exec(settings)
  const muted = /output muted:(true|false)/.exec(settings)
  if (muted?.[1] === 'true') return true
  if (volume) return Number(volume[1]) === 0
  return null
}

export async function readSoundOff(platform: string = process.platform): Promise<boolean | null> {
  if (platform !== 'darwin') return null
  const settings = await appleScript('get volume settings')
  return settings === null ? null : parseSoundOff(settings)
}

export async function turnSoundOn(platform: string = process.platform): Promise<boolean | null> {
  if (platform !== 'darwin') return null
  const settings = await appleScript('get volume settings')
  if (settings !== null && /output volume:0\b/.test(settings)) await appleScript(`set volume output volume ${TURN_ON_VOLUME}`)
  await appleScript('set volume output muted false')
  return readSoundOff(platform)
}

export function registerSoundHandlers(): void {
  ipcMain.handle('sound:is-off', () => readSoundOff())
  ipcMain.handle('sound:turn-on', () => turnSoundOn())
}
