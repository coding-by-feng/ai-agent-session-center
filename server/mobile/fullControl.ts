// fullControl.ts — "Full control" of this Mac for one phone (Dec 24 2026, by request).
//
// Off for every phone until the owner turns it on at the Mac, one phone at a time. Even then the phone may do the
// protected things (phoneFullRoutes.ts) only while it is unlocked, for UNLOCK_MS after its owner passed Face ID, a
// fingerprint or the phone's passcode, and only over an encrypted connection.
//
// How this Mac knows the person was asked: the phone's page can't reach Face ID, and what a page says proves
// nothing. This Mac hands out a nonce; the app's native half asks the person, and only then answers it with the
// phone's own device key (FULL_CONTROL_PREFIX, deviceProofs.ts), which no page can read. So a stolen session
// cookie, or a script put into the page, can't unlock anything.
//
// Unlocks live in memory: a restart locks every phone. The switches and the list of what each phone did are kept
// in one small file (0600), written atomically. The list never holds file contents or keystrokes.

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { databaseDirectory } from '../dbPaths.js';
import log from '../logger.js';
import { sameHash } from './deviceProofs.js';

/** How long one Face ID lasts. Not extended by use: the phone asks again after this long. */
export const UNLOCK_MS = 10 * 60_000;
export const NONCE_TTL_MS = 60_000;
/** What is kept of what phones did: the newest entries, over all phones. */
export const MAX_ENTRIES = 500;
const MAX_DETAIL = 200;

export type FullControlState = 'off' | 'locked' | 'open';

export interface FullControlEntry {
  at: number;
  deviceId: string;
  /** In plain words: "Deleted a file". */
  action: string;
  /** What it was about (a path, a session, a command line), one line, cut short; '' when nothing says more. */
  detail: string;
}

interface Saved {
  enabled: Record<string, number>;
  entries: FullControlEntry[];
}

export interface FullControlDeps {
  /** The proof this phone's own app makes for `nonce`; null unless it is an approved phone (deviceAuth.ts). */
  proofFor(deviceId: string, nonce: string): string | null;
  /** The phone was locked again (its ten minutes ended, or it was switched off): ends what it still has open. */
  onLocked?(deviceId: string): void;
  file?: string;
  now?: () => number;
}

function defaultFile(): string {
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'phone-full-control.json')
    : join(databaseDirectory(), 'phone-full-control.json');
}

/** One line without control characters, at most MAX_DETAIL. */
export function cleanDetail(raw: string): string {
  const line = raw.replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 1)}…` : line;
}

function isEntry(raw: unknown): raw is FullControlEntry {
  const e = raw as Partial<FullControlEntry> | null;
  return !!e && typeof e === 'object' && typeof e.at === 'number' && typeof e.deviceId === 'string'
    && typeof e.action === 'string' && typeof e.detail === 'string';
}

/** The saved file; anything missing or unreadable means off for every phone. */
function load(file: string): Saved {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { enabled?: unknown; entries?: unknown };
    const enabled = raw.enabled && typeof raw.enabled === 'object' && !Array.isArray(raw.enabled)
      ? Object.fromEntries(Object.entries(raw.enabled).filter((pair): pair is [string, number] => typeof pair[1] === 'number'))
      : {};
    return { enabled, entries: Array.isArray(raw.entries) ? raw.entries.filter(isEntry).slice(-MAX_ENTRIES) : [] };
  } catch {
    return { enabled: {}, entries: [] };
  }
}

export function createFullControl(deps: FullControlDeps) {
  const file = deps.file ?? defaultFile();
  const now = deps.now ?? Date.now;
  let saved = load(file);
  const unlockedUntil = new Map<string, number>();
  const nonces = new Map<string, { deviceId: string; expiresAt: number }>();
  const lockTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function save(next: Saved): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    saved = next;
  }

  function lock(deviceId: string): void {
    clearTimeout(lockTimers.get(deviceId));
    lockTimers.delete(deviceId);
    const wasUnlocked = unlockedUntil.delete(deviceId);
    for (const [nonce, entry] of nonces) if (entry.deviceId === deviceId) nonces.delete(nonce);
    if (wasUnlocked) deps.onLocked?.(deviceId);
  }

  const isOn = (deviceId: string): boolean => Object.hasOwn(saved.enabled, deviceId);

  function stateOf(deviceId: string): FullControlState {
    if (!isOn(deviceId)) return 'off';
    return (unlockedUntil.get(deviceId) ?? 0) > now() ? 'open' : 'locked';
  }

  function record(deviceId: string, action: string, detail = ''): void {
    const entry = { at: now(), deviceId, action, detail: cleanDetail(detail) };
    try {
      save({ ...saved, entries: [...saved.entries, entry].slice(-MAX_ENTRIES) });
    } catch (err) {
      saved = { ...saved, entries: [...saved.entries, entry].slice(-MAX_ENTRIES) };
      log.error('mobile', `Saving what a phone did failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    isOn,
    stateOf,
    lock,
    record,
    /** When the phone's unlock ends; null while locked or off. */
    openUntil: (deviceId: string): number | null => (stateOf(deviceId) === 'open' ? unlockedUntil.get(deviceId) ?? null : null),
    /** The Mac's switch for one phone. Off also locks it at once. Throws when it can't be saved. */
    setOn(deviceId: string, on: boolean): void {
      const { [deviceId]: _was, ...others } = saved.enabled;
      if (!on) lock(deviceId);
      save({ ...saved, enabled: on ? { ...others, [deviceId]: now() } : others });
    },
    /** The phone is gone (revoked, unpaired): its switch goes; what it did stays on the list. */
    forget(deviceId: string): void {
      lock(deviceId);
      if (!isOn(deviceId)) return;
      const { [deviceId]: _was, ...others } = saved.enabled;
      // Off in memory first: a full disk must not leave a removed phone switched on.
      saved = { ...saved, enabled: others };
      try {
        save(saved);
      } catch (err) {
        log.error('mobile', `Saving Full control failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    /** A single-use nonce for one unlock; null while the switch is off. */
    challenge(deviceId: string): string | null {
      if (!isOn(deviceId)) return null;
      const t = now();
      // One open question per phone: a new one takes the place of the last.
      for (const [nonce, entry] of nonces) if (entry.expiresAt <= t || entry.deviceId === deviceId) nonces.delete(nonce);
      const nonce = randomBytes(24).toString('base64url');
      nonces.set(nonce, { deviceId, expiresAt: t + NONCE_TTL_MS });
      return nonce;
    },
    /** The app's answer. Returns when the unlock ends, or null when the answer isn't right. */
    unlock(deviceId: string, nonce: string, proof: string): number | null {
      const entry = nonces.get(nonce);
      if (!entry || entry.deviceId !== deviceId) return null;
      nonces.delete(nonce); // single use, right or wrong
      if (entry.expiresAt <= now() || !isOn(deviceId) || !/^[0-9a-f]{64}$/.test(proof)) return null;
      const expected = deps.proofFor(deviceId, nonce);
      if (!expected || !sameHash(expected, proof)) return null;
      const until = now() + UNLOCK_MS;
      unlockedUntil.set(deviceId, until);
      clearTimeout(lockTimers.get(deviceId));
      const timer = setTimeout(() => lock(deviceId), UNLOCK_MS);
      timer.unref?.();
      lockTimers.set(deviceId, timer);
      record(deviceId, 'Unlocked Full control');
      return until;
    },
    /** What one phone did, newest first. */
    entriesOf: (deviceId: string): FullControlEntry[] => saved.entries.filter((e) => e.deviceId === deviceId).reverse(),
  };
}

export type FullControl = ReturnType<typeof createFullControl>;
