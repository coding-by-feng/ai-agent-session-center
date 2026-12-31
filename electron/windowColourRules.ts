/** The rules behind windowColours.ts, without Electron, so they are tested on their own. */
export interface WindowColours {
  background: string
  text: string
  accent: string
}

/** Windows XP's, the default theme (src/styles/themes/windows-xp.css). */
export const DEFAULT_WINDOW_COLOURS: WindowColours = { background: '#ece9d8', text: '#14161a', accent: '#0a5fd6' }

/** `#rgb` or `#rrggbb`: every theme's `--bg-primary`, `--text-primary` and `--accent-cyan` are written so. */
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

export function parseWindowColours(value: unknown): WindowColours | null {
  if (!value || typeof value !== 'object') return null
  const { background, text, accent } = value as Partial<Record<keyof WindowColours, unknown>>
  const ok = (c: unknown): c is string => typeof c === 'string' && HEX.test(c)
  return ok(background) && ok(text) && ok(accent) ? { background, text, accent } : null
}
