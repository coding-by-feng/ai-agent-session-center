/**
 * The session the in-window relay (remoteRelay.ts) holds with each paired computer (Dec 3 2026).
 *
 * A computer keeps only its newest four sessions per paired computer, so every extra sign-in pushes an older one
 * out. The relay's socket lives on one session; if the devices list's 30-second check signed in again each round,
 * the relay's session would be pushed out within two minutes. So, like an open dashboard window, a held session is
 * what `check` asks with, and what a window opened later is given.
 *
 * Pure and Electron-free: the Client editions load remoteHandlers.ts, which reads this, without the relay.
 */

export interface HeldSession {
  origin: string
  token: string
  /** Seconds the session was issued for, or null when it came from an open window (unknown here). */
  expiresIn: number | null
  /** When it was issued (ms), with `expiresIn`. */
  issuedAt: number
}

/** A window may be given a held session with at least this long left; otherwise it signs in itself. */
export const HELD_MIN_LEFT_S = 300

/** Seconds a held session has left, or null when that isn't known. */
export function heldSecondsLeft(s: HeldSession, now: number): number | null {
  if (s.expiresIn === null) return null
  return Math.floor(s.expiresIn - (now - s.issuedAt) / 1000)
}

const held = new Map<string, HeldSession>()

export function holdSession(id: string, session: HeldSession): void {
  held.set(id, { ...session })
}

export function heldSession(id: string): HeldSession | null {
  const s = held.get(id)
  return s ? { ...s } : null
}

export function releaseSession(id: string): void {
  held.delete(id)
}

const forgetListeners = new Set<(id: string) => void>()

/** Run `fn` when a computer is removed here (the relay closes its socket). Returns how to stop. */
export function whenForgotten(fn: (id: string) => void): () => void {
  forgetListeners.add(fn)
  return () => forgetListeners.delete(fn)
}

/** The computer was removed here: drop its session and tell whoever holds a connection to it. */
export function forgetComputer(id: string): void {
  held.delete(id)
  for (const fn of forgetListeners) fn(id)
}

/** Tests only. */
export function releaseAllSessions(): void {
  held.clear()
  forgetListeners.clear()
}
