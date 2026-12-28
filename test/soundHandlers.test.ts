// soundHandlers.test.ts — reading and undoing the Mac's mute for a call (Dec 29 2026). osascript is mocked: a test
// must never change the sound of the computer it runs on.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const run = vi.hoisted(() => ({ calls: [] as string[], answer: 'output volume:40, input volume:8, alert volume:100, output muted:true\n', fail: false }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('child_process', () => ({
  execFile: (file: string, args: string[], _o: unknown, done: (e: Error | null, out: string) => void) => {
    run.calls.push(`${file} ${args.join(' ')}`)
    done(run.fail ? new Error('no') : null, run.answer)
  },
}))
import { parseSoundOff, readSoundOff, turnSoundOn } from '../electron/ipc/soundHandlers.js'

beforeEach(() => { run.calls = []; run.fail = false; run.answer = 'output volume:40, input volume:8, alert volume:100, output muted:true\n' })

describe('parseSoundOff', () => {
  it.each([
    ['output volume:40, input volume:8, alert volume:100, output muted:true', true],
    ['output volume:0, input volume:8, alert volume:100, output muted:false', true],
    ['output volume:40, input volume:0, alert volume:0, output muted:false', false],
    ['output volume:missing value, input volume:8, alert volume:100, output muted:missing value', null],
  ])('%s → %s', (settings, off) => expect(parseSoundOff(settings)).toBe(off))
})

describe('the handlers', () => {
  it('can’t tell off a Mac, or when the read fails', async () => {
    expect(await readSoundOff('win32')).toBeNull()
    expect(await turnSoundOn('linux')).toBeNull()
    expect(run.calls).toEqual([])
    run.fail = true
    expect(await readSoundOff('darwin')).toBeNull()
  })

  it('unmutes and leaves the volume alone', async () => {
    await turnSoundOn('darwin')
    expect(run.calls).toContain('/usr/bin/osascript -e set volume output muted false')
    expect(run.calls.some((c) => c.includes('set volume output volume'))).toBe(false)
  })

  it('raises a volume of zero', async () => {
    run.answer = 'output volume:0, input volume:8, alert volume:100, output muted:false\n'
    await turnSoundOn('darwin')
    expect(run.calls).toContain('/usr/bin/osascript -e set volume output volume 30')
  })
})
