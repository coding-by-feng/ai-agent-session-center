// browserKeys.ts — a key combination ("Meta+A", "Enter", "PageDown") as the CDP Input.dispatchKeyEvent fields
// browserInstances.ts sends (Dec 14 2026). Pure, tested in test/electronBrowserKeys.test.ts.

export interface KeyStroke {
  key: string
  code: string
  keyCode: number
  /** CDP bit mask: Alt 1, Control 2, Meta 4, Shift 8. */
  modifiers: number
  /** The character it types, when it types one (no Control/Meta/Alt held). */
  text: string | null
}

const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 }

const NAMED: Record<string, [string, string, number, string | null]> = {
  enter: ['Enter', 'Enter', 13, '\r'],
  return: ['Enter', 'Enter', 13, '\r'],
  escape: ['Escape', 'Escape', 27, null],
  esc: ['Escape', 'Escape', 27, null],
  tab: ['Tab', 'Tab', 9, null],
  backspace: ['Backspace', 'Backspace', 8, null],
  delete: ['Delete', 'Delete', 46, null],
  space: [' ', 'Space', 32, ' '],
  arrowup: ['ArrowUp', 'ArrowUp', 38, null],
  arrowdown: ['ArrowDown', 'ArrowDown', 40, null],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37, null],
  arrowright: ['ArrowRight', 'ArrowRight', 39, null],
  up: ['ArrowUp', 'ArrowUp', 38, null],
  down: ['ArrowDown', 'ArrowDown', 40, null],
  left: ['ArrowLeft', 'ArrowLeft', 37, null],
  right: ['ArrowRight', 'ArrowRight', 39, null],
  pageup: ['PageUp', 'PageUp', 33, null],
  pagedown: ['PageDown', 'PageDown', 34, null],
  home: ['Home', 'Home', 36, null],
  end: ['End', 'End', 35, null],
}

/** null when the combination names no key we send, or holds more than one key. */
export function parseKeys(raw: string): KeyStroke | null {
  const parts = raw.split('+').map((p) => p.trim()).filter((p) => p !== '')
  if (parts.length === 0 || parts.length > 4) return null
  let modifiers = 0
  let main: string | null = null
  for (const part of parts) {
    const mod = MODIFIERS[part.toLowerCase()]
    if (mod !== undefined) {
      modifiers |= mod
    } else if (main === null) {
      main = part
    } else {
      return null
    }
  }
  if (main === null) return null
  const typing = (modifiers & 7) === 0
  const named = NAMED[main.toLowerCase()]
  if (named) {
    const [key, code, keyCode, text] = named
    return { key, code, keyCode, modifiers, text: typing ? text : null }
  }
  if (/^F([1-9]|1[0-2])$/i.test(main)) {
    const n = Number(main.slice(1))
    return { key: `F${n}`, code: `F${n}`, keyCode: 111 + n, modifiers, text: null }
  }
  if (/^[a-z]$/i.test(main)) {
    const upper = main.toUpperCase()
    const shifted = (modifiers & 8) !== 0
    const key = shifted ? upper : main.toLowerCase()
    return { key, code: `Key${upper}`, keyCode: upper.charCodeAt(0), modifiers, text: typing ? key : null }
  }
  if (/^[0-9]$/.test(main)) {
    return { key: main, code: `Digit${main}`, keyCode: main.charCodeAt(0), modifiers, text: typing ? main : null }
  }
  return null
}

/** The keys browser_press may send while a password field has focus: those that leave or submit it (Dec 14 2026). */
const PASSWORD_SAFE_KEYS: ReadonlySet<string> = new Set(['Tab', 'Escape', 'Enter'])

/**
 * May this stroke go to a focused password field? Only Tab (Shift too), Escape and Enter: a character, a paste
 * (Meta/Control+V), a deletion or a select-all would type into, or change, a field AASC never types into.
 */
export function pressAllowedInPassword(k: KeyStroke): boolean {
  const SHIFT = 8
  return PASSWORD_SAFE_KEYS.has(k.key) && (k.modifiers & ~SHIFT) === 0
}
