/**
 * replacedPairings.ts — which paired phones and tablets a newer pairing has taken over (Dec 20 2026).
 *
 * A phone that pairs again can't retire its old row on this Mac: a reinstall loses its key, and a phone that
 * moved to account sign-in never goes back to its QR pairing. The Allow prompt offers only same-name twins
 * (phoneReplaceCandidates.ts), and an account enroll has no prompt at all, so the device panel listed six
 * phone rows for three devices ("iPhone 13", "iPhone17", "iPhone", "iPhone", "iPhone 17", "iPad").
 *
 * A row is replaced when it is an active phone or tablet, offline, unused for REPLACED_IDLE_MS, and a newer
 * row of the same kind (platform, and phone vs tablet) was paired after it went quiet and has signed in. The
 * panel folds those rows into one line, and the owner removes them with one click: POST
 * /devices/replaced/remove checks every id against this rule again, so a phone that came back meanwhile stays.
 * Computers are never replaced here: an account computer replaces its own rows (deviceAuth.enrollComputer).
 *
 * The tablet test mirrors src/lib/deviceKind.ts (the server can't import it); test/replacedPairings.test.ts
 * pins that the two agree. Pure.
 */

/** A row must be this quiet before a newer pairing can count as its replacement. */
export const REPLACED_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

/** Same words as src/lib/deviceKind.ts TABLET_IN_NAME. */
export const TABLET_IN_NAME = /\bipad\b|\btablet\b/i;

export interface ReplaceablePairing {
  id: string;
  label: string;
  platform: 'ios' | 'android' | 'desktop';
  status: 'pending' | 'active' | 'revoked';
  createdAt: number;
  approvedAt: number | null;
  lastSeenAt: number | null;
  online?: boolean;
}

/** `ios:phone`, `android:tablet`; null for a computer. */
function kindKey(p: ReplaceablePairing): string | null {
  if (p.platform === 'desktop') return null;
  return `${p.platform}:${TABLET_IN_NAME.test(p.label) ? 'tablet' : 'phone'}`;
}

/** When the row was last used: its last sign-in, else when it was allowed, else when it paired. */
export function lastUsedAt(p: ReplaceablePairing): number {
  return p.lastSeenAt ?? p.approvedAt ?? p.createdAt;
}

/** The ids of the rows a newer pairing has replaced, oldest first. */
export function findReplacedPairings(devices: readonly ReplaceablePairing[], now: number): string[] {
  const live = devices.filter((d) => d.status === 'active' && kindKey(d) !== null);
  return live
    .filter((old) => {
      if (old.online) return false;
      const quietSince = lastUsedAt(old);
      if (now - quietSince < REPLACED_IDLE_MS) return false;
      const kind = kindKey(old);
      return live.some((newer) => newer.id !== old.id && kindKey(newer) === kind
        && newer.createdAt > quietSince && newer.lastSeenAt !== null);
    })
    .sort((a, b) => lastUsedAt(a) - lastUsedAt(b))
    .map((d) => d.id);
}
