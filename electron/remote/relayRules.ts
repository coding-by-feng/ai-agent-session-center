/**
 * What may cross the in-window relay to a paired computer (Dec 3 2026), in both directions. Pure: no Electron, no
 * socket, so the rules are tested on their own (test/remoteRelayRules.test.ts).
 *
 *   this window's page ──send──▶ relayOutbound ──▶ the computer's /ws    only the four terminal messages: watch, type,
 *                                                                        resize, stop watching. Never kill, share,
 *                                                                        queue, clear or anything else its socket takes.
 *   this window's page ◀──────── readInbound ◀── the computer's /ws      its shared sessions, slimmed to what the
 *                                                                        panel shows; terminal frames only for the
 *                                                                        terminals this relay watches.
 *
 * The page is this app's own, but the rule keeps a bug in it (or a script that got into it) from driving another
 * computer beyond its terminals.
 */

import type { RemoteRelaySession } from '../../src/types/electron.js'

export const RELAY_TERMINAL_ID = /^[A-Za-z0-9_-]{1,128}$/
/** The computer's own cap on one terminal_input (wsManager.ts). */
export const RELAY_MAX_INPUT = 262_144
const RELAY_MAX_OUTBOUND = RELAY_MAX_INPUT + 1024
const MAX_TERMINAL_SIDE = 1000
/** Retry gaps after a drop or a failed sign-in; the last one repeats. */
export const RELAY_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const
/** A relay nobody shows is closed after this long: switching back soon reuses it. */
export const RELAY_IDLE_CLOSE_MS = 60_000
const MAX_TITLE = 200

export type RelayOutboundType = 'terminal_subscribe' | 'terminal_disconnect' | 'terminal_input' | 'terminal_resize'

export interface RelayOutbound {
  type: RelayOutboundType
  terminalId: string
  /** The checked message, re-written with only its own fields. */
  json: string
}

const isSide = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_TERMINAL_SIDE

/** The page's message as the relay sends it on, or null when it isn't one of the four allowed. */
export function relayOutbound(raw: unknown): RelayOutbound | null {
  if (typeof raw !== 'string' || raw.length > RELAY_MAX_OUTBOUND) return null
  let msg: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    msg = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const { type, terminalId } = msg
  if (typeof terminalId !== 'string' || !RELAY_TERMINAL_ID.test(terminalId)) return null
  switch (type) {
    case 'terminal_subscribe':
    case 'terminal_disconnect':
      return { type, terminalId, json: JSON.stringify({ type, terminalId }) }
    case 'terminal_input':
      if (typeof msg.data !== 'string' || msg.data.length === 0 || msg.data.length > RELAY_MAX_INPUT) return null
      return { type, terminalId, json: JSON.stringify({ type, terminalId, data: msg.data }) }
    case 'terminal_resize':
      if (!isSide(msg.cols) || !isSide(msg.rows)) return null
      return { type, terminalId, json: JSON.stringify({ type, terminalId, cols: msg.cols, rows: msg.rows }) }
    default:
      return null
  }
}

/** Another computer's shared session, as the in-window panel shows it (the page's type, src/types/electron.d.ts). */
export type RelaySession = RemoteRelaySession

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\x00-\x1F\x7F]/g, ' ').slice(0, max) : '')

export function slimSession(raw: unknown): RelaySession | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (typeof s.sessionId !== 'string' || !RELAY_TERMINAL_ID.test(s.sessionId)) return null
  const terminalId = typeof s.terminalId === 'string' && RELAY_TERMINAL_ID.test(s.terminalId) ? s.terminalId : null
  return {
    sessionId: s.sessionId,
    title: text(s.title, MAX_TITLE),
    projectName: text(s.projectName, MAX_TITLE),
    status: typeof s.status === 'string' && /^[a-z_]{1,20}$/.test(s.status) ? s.status : 'unknown',
    terminalId,
    cliSource: typeof s.cliSource === 'string' && /^[a-z0-9_-]{1,20}$/.test(s.cliSource) ? s.cliSource : null,
    lastActivityAt: typeof s.lastActivityAt === 'number' && Number.isFinite(s.lastActivityAt) ? s.lastActivityAt : null,
  }
}

export const RELAY_TERMINAL_FRAMES = new Set([
  'terminal_output', 'terminal_ready', 'terminal_closed', 'terminal_geometry', 'terminal_cleared', 'terminal_error',
])

export type RelayInbound =
  | { kind: 'snapshot'; sessions: RelaySession[] }
  | { kind: 'session'; session: RelaySession }
  | { kind: 'removed'; sessionId: string }
  /** A frame for one terminal, passed on as the computer sent it. */
  | { kind: 'terminal'; terminalId: string; raw: string }
  /** Another device holds that session there: this computer's keys were dropped. Re-written with its own fields. */
  | { kind: 'denied'; json: string }

/** The computer's message as the relay hands it to the page, or null for everything else it broadcasts. */
export function readInbound(raw: string): RelayInbound | null {
  let msg: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    msg = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const type = msg.type
  if (typeof type !== 'string') return null
  if (RELAY_TERMINAL_FRAMES.has(type)) {
    return typeof msg.terminalId === 'string' && RELAY_TERMINAL_ID.test(msg.terminalId)
      ? { kind: 'terminal', terminalId: msg.terminalId, raw }
      : null
  }
  switch (type) {
    case 'snapshot': {
      const all = msg.sessions && typeof msg.sessions === 'object' ? Object.values(msg.sessions as Record<string, unknown>) : []
      return { kind: 'snapshot', sessions: all.map(slimSession).filter((s): s is RelaySession => s !== null) }
    }
    case 'session_update': {
      const session = slimSession(msg.session)
      return session ? { kind: 'session', session } : null
    }
    case 'session_removed':
      return typeof msg.sessionId === 'string' && RELAY_TERMINAL_ID.test(msg.sessionId) ? { kind: 'removed', sessionId: msg.sessionId } : null
    case 'control_denied':
      return {
        kind: 'denied',
        json: JSON.stringify({
          type: 'control_denied',
          sessionId: typeof msg.sessionId === 'string' ? msg.sessionId.slice(0, 128) : null,
          terminalId: typeof msg.terminalId === 'string' ? msg.terminalId.slice(0, 128) : null,
          by: text(msg.by, 80) || null,
        }),
      }
    default:
      return null
  }
}

/** The computer's socket address for this origin: `/ws`, with this computer's presence id and name, as its own page sends them. */
export function relaySocketUrl(origin: string, clientId: string, label: string): string {
  const url = new URL('/ws', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('clientId', clientId)
  url.searchParams.set('label', label)
  return url.toString()
}

export function relayBackoff(attempt: number): number {
  return RELAY_BACKOFF_MS[Math.min(Math.max(attempt, 0), RELAY_BACKOFF_MS.length - 1)]
}
